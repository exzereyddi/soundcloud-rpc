import * as fs from 'fs';
import * as path from 'path';

export interface NativeSnapshotPage {
    url: string;
    text: string;
}
interface Snapshot {
    firstUrl: string;
    updatedAt: number;
    pages: NativeSnapshotPage[];
    complete?: boolean;
    archive?: Snapshot;
}
export interface NativeSnapshotStatus {
    phase: string;
    pages?: number;
    error?: string;
    path?: string;
}
export interface NativePageSnapshotsOptions {
    onStatus?: (status: NativeSnapshotStatus) => void;
    filePath: string;
    key?: (url: string) => string;
    identityUserId?: number;
    fetchPage(url: string, signal?: AbortSignal): Promise<unknown>;
    commit?: (pages: NativeSnapshotPage[]) => Promise<void>;
    refreshMs?: number;
}

/** Identity-bound API data snapshots. Never renders, changes native models, or stores auth headers. */
export class NativePageSnapshots {
    private snapshots = new Map<string, Snapshot>();
    private pending = new Map<string, string>();
    private observations = new Map<string, NativeSnapshotPage>();
    private attempted = new Map<string, number>();
    private task: Promise<void> | null = null;
    private epoch = 0;
    private stopped = false;
    private abort: AbortController | null = null;
    private readonly maxBytes = 256 * 1024 * 1024;
    private readonly key: (url: string) => string;

    constructor(private options: NativePageSnapshotsOptions) {
        const baseKey =
            options.key ??
            ((raw: string) => {
                const url = new URL(raw);
                for (const name of [
                    'client_id',
                    'app_version',
                    'app_version_immutable',
                    'request_uuid',
                    'session_uuid',
                    'amplitude_session_id',
                    'consent_state',
                    'timestamp',
                ])
                    url.searchParams.delete(name);
                url.searchParams.sort();
                return url.pathname + '?' + url.searchParams.toString();
            });
        this.key = (raw) => {
            const url = new URL(raw);
            if (this.feed(raw)) {
                // Native SSR and subsequent pages use different transport metadata and page sizes.
                // None of these changes the identity-scoped activity stream or its opaque cursor.
                for (const name of ['limit', 'linked_partitioning', 'sc_a_id', 'consent_string', 'tcf_version'])
                    url.searchParams.delete(name);
                if (url.searchParams.has('app_locale')) url.searchParams.delete('device_locale');
                if (
                    Number.isSafeInteger(options.identityUserId) &&
                    options.identityUserId! > 0 &&
                    url.searchParams.get('user_urn') === `soundcloud:users:${options.identityUserId}`
                )
                    url.searchParams.delete('user_urn');
            }
            return baseKey(url.href);
        };
        try {
            const stat = fs.statSync(options.filePath);
            if (stat.size > this.maxBytes) return;
            const data = JSON.parse(fs.readFileSync(options.filePath, 'utf8'));
            if (![1, 2].includes(data.version) || !Array.isArray(data.snapshots) || data.snapshots.length > 500) return;
            let totalPages = 0;
            for (const item of data.snapshots as Snapshot[]) {
                if (
                    !item ||
                    !this.valid(item.firstUrl) ||
                    !this.first(item.firstUrl) ||
                    !Array.isArray(item.pages) ||
                    !item.pages.length ||
                    (totalPages += item.pages.length) > 500 ||
                    !Number.isFinite(item.updatedAt) ||
                    item.updatedAt <= 0 ||
                    item.updatedAt > Date.now() + 300000
                ) {
                    this.snapshots.clear();
                    return;
                }
                if (
                    item.archive &&
                    (!this.validArchive(item.archive, item) || (totalPages += item.archive.pages.length) > 500)
                ) {
                    this.snapshots.clear();
                    return;
                }
                if (
                    item.pages.every(
                        (page) =>
                            page &&
                            typeof page.text === 'string' &&
                            this.valid(page.url, item.firstUrl) &&
                            this.decode(page.text) !== undefined,
                    )
                ) {
                    const seen = new Set<string>();
                    let expected = item.firstUrl;
                    for (const page of item.pages) {
                        if (!expected || seen.has(this.key(page.url)) || this.key(expected) !== this.key(page.url)) {
                            this.snapshots.clear();
                            return;
                        }
                        seen.add(this.key(page.url));
                        const next = this.decode(page.text)!.next_href;
                        if (next != null && typeof next !== 'string') {
                            this.snapshots.clear();
                            return;
                        }
                        expected = next || '';
                        if (expected) {
                            if (!this.valid(expected, item.firstUrl)) {
                                this.snapshots.clear();
                                return;
                            }
                            const parsed = new URL(expected);
                            const first = new URL(item.firstUrl);
                            if (!parsed.searchParams.has('app_locale') && first.searchParams.has('app_locale'))
                                parsed.searchParams.set('app_locale', first.searchParams.get('app_locale')!);
                            expected = parsed.href;
                        }
                    }
                    const rolling = data.version === 2 && item.complete === false && this.rollingPrefix(item.firstUrl);
                    if (expected ? !rolling : item.complete === false) {
                        this.snapshots.clear();
                        return;
                    }
                    if (data.version === 2 && typeof item.complete !== 'boolean') {
                        this.snapshots.clear();
                        return;
                    }
                    if (rolling && seen.has(this.key(expected))) {
                        this.snapshots.clear();
                        return;
                    }
                    item.complete = !expected;
                    const prior = this.snapshots.get(this.family(item.firstUrl));
                    if (prior) {
                        if (!this.feed(item.firstUrl)) {
                            this.snapshots.clear();
                            return;
                        }
                        const head = prior.updatedAt >= item.updatedAt ? prior : item;
                        const older = head === prior ? item : prior;
                        const retained = head.complete === false ? this.feedTail(head.pages, older) : null;
                        this.snapshots.set(
                            this.family(item.firstUrl),
                            retained
                                ? { ...head, pages: retained, complete: older.complete !== false }
                                : {
                                      ...head,
                                      ...(head.complete === false && !head.archive
                                          ? { archive: this.preserveArchive(older) }
                                          : {}),
                                  },
                        );
                        continue;
                    }
                    this.snapshots.set(this.family(item.firstUrl), item);
                } else {
                    this.snapshots.clear();
                    return;
                }
            }
        } catch {
            this.snapshots.clear(); /* Invalid snapshots never affect native page loading. */
        }
    }

    private validArchive(archive: Snapshot, head: Snapshot): boolean {
        if (
            !this.feed(head.firstUrl) ||
            !archive ||
            archive.archive ||
            !this.valid(archive.firstUrl) ||
            !this.first(archive.firstUrl) ||
            this.family(archive.firstUrl) !== this.family(head.firstUrl) ||
            !Array.isArray(archive.pages) ||
            !archive.pages.length ||
            !Number.isFinite(archive.updatedAt) ||
            archive.updatedAt <= 0 ||
            archive.updatedAt > Date.now() + 300000 ||
            typeof archive.complete !== 'boolean'
        )
            return false;
        let expected = archive.firstUrl;
        const seen = new Set<string>();
        for (const page of archive.pages) {
            if (
                !page ||
                typeof page.text !== 'string' ||
                !this.valid(page.url, archive.firstUrl) ||
                !expected ||
                this.key(expected) !== this.key(page.url) ||
                seen.has(this.key(page.url))
            )
                return false;
            const body = this.decode(page.text);
            if (!body || !Array.isArray(body.collection)) return false;
            seen.add(this.key(page.url));
            const next = body.next_href;
            if (next != null && typeof next !== 'string') return false;
            expected = next || '';
            if (expected) {
                if (!this.valid(expected, archive.firstUrl)) return false;
                const parsed = new URL(expected);
                const first = new URL(archive.firstUrl);
                if (!parsed.searchParams.has('app_locale') && first.searchParams.has('app_locale'))
                    parsed.searchParams.set('app_locale', first.searchParams.get('app_locale')!);
                expected = parsed.href;
            }
        }
        return archive.complete === !expected && (!expected || !seen.has(this.key(expected)));
    }
    private preserveArchive(prior: Snapshot): Snapshot | undefined {
        const candidates = [prior, prior.archive].filter(
            (item): item is Snapshot => !!item && Date.now() - item.updatedAt <= 86400000,
        );
        candidates.sort(
            (a, b) =>
                b.pages.reduce((sum, page) => sum + (this.decode(page.text)?.collection?.length ?? 0), 0) -
                a.pages.reduce((sum, page) => sum + (this.decode(page.text)?.collection?.length ?? 0), 0),
        );
        const selected = candidates[0];
        return selected
            ? {
                  firstUrl: selected.firstUrl,
                  updatedAt: selected.updatedAt,
                  pages: selected.pages,
                  complete: selected.complete,
              }
            : undefined;
    }
    private pageCount(snapshot: Snapshot): number {
        return snapshot.pages.length + (snapshot.archive?.pages.length ?? 0);
    }

    private status(phase: string, pages?: number, failure?: unknown, completedPath?: string): void {
        let error: string | undefined;
        if (failure !== undefined) {
            // Never forward arbitrary fetch errors: they may embed URLs, tokens or response bodies.
            const message = failure instanceof Error ? failure.message : '';
            const internal = [
                'invalid snapshot chain',
                'cancelled',
                'invalid collection',
                'snapshot too large',
                'invalid next_href',
                'invalid next origin',
                'snapshot manifest too large',
            ];
            const http = message.match(/\bHTTP\s*[:=]?\s*([1-5]\d{2})\b/i);
            const code =
                (failure as { code?: unknown; cause?: { code?: unknown } } | null)?.code ??
                (failure as { cause?: { code?: unknown } } | null)?.cause?.code;
            error = internal.includes(message) ? message : http ? `HTTP ${http[1]}` : 'background operation failed';
            if (typeof code === 'string' && /^[A-Z0-9_]{1,32}$/.test(code)) error += ` (${code})`;
            error = error.slice(0, 200);
        }
        try {
            this.options.onStatus?.({
                phase,
                ...(pages === undefined ? {} : { pages }),
                ...(error === undefined ? {} : { error }),
                ...(phase === 'complete' && completedPath && /^\/[a-zA-Z0-9/_-]+$/.test(completedPath)
                    ? { path: completedPath }
                    : {}),
            });
        } catch {
            /* Diagnostics cannot affect native content or snapshot publication. */
        }
    }

    private valid(raw: string, first?: string): boolean {
        try {
            const url = new URL(raw);
            if (url.origin !== 'https://api-v2.soundcloud.com' || url.username || url.password || raw.length > 16384)
                return false;
            if (
                !/^\/users\/\d+\/(likes|track_likes|tracks|playlists|playlists_without_albums|albums|reposts|track_and_playlist_reposts|popular-tracks|comments|followings|followers)$/.test(
                    url.pathname,
                ) &&
                !/^\/tracks\/\d+\/related$/.test(url.pathname) &&
                !/^\/stream(?:\/users\/\d+(?:\/reposts)?)?$/.test(url.pathname) &&
                !/^\/search(?:\/(tracks|users|playlists|albums))?$/.test(url.pathname) &&
                !['/mixed-selections', '/me/play-history/tracks', '/me/track_likes/ids'].includes(url.pathname)
            )
                return false;
            for (const name of url.searchParams.keys())
                if (/token|authorization|password|secret|oauth/i.test(name)) return false;
            return !first || url.pathname === new URL(first).pathname;
        } catch {
            return false;
        }
    }
    private feed(raw: string): boolean {
        return /^\/stream(?:\/users\/\d+(?:\/reposts)?)?$/.test(new URL(raw).pathname);
    }
    private rollingPrefix(raw: string): boolean {
        const path = new URL(raw).pathname;
        return (
            this.feed(raw) ||
            /^\/users\/\d+\/followers$/.test(path) ||
            /^\/search(?:\/(tracks|users|playlists|albums))?$/.test(path) ||
            path === '/me/play-history/tracks'
        );
    }
    private family(raw: string): string {
        const url = new URL(raw);
        for (const name of ['offset', 'cursor', 'before', 'after', 'last_id', 'next_href'])
            url.searchParams.delete(name);
        if (this.feed(raw)) url.searchParams.delete('query_urn');
        return this.key(url.href);
    }
    private first(raw: string): boolean {
        const url = new URL(raw);
        for (const name of ['cursor', 'before', 'after', 'last_id']) if (url.searchParams.get(name)) return false;
        const offset = url.searchParams.get('offset');
        return !offset || /^0+$/.test(offset);
    }
    private decode(text: string): { next_href?: unknown; collection?: unknown[] } | undefined {
        try {
            const data = JSON.parse(text);
            return Array.isArray(data) || (data && Array.isArray(data.collection)) ? data : undefined;
        } catch {
            return undefined;
        }
    }

    observe(url: string, text: string): void {
        if (
            this.stopped ||
            !this.valid(url) ||
            typeof text !== 'string' ||
            Buffer.byteLength(text) > this.maxBytes ||
            !this.decode(text)
        )
            return;
        if (this.feed(url) && !this.first(url)) {
            if (!Array.isArray(this.decode(text)?.collection)) return;
            // Store only pages reached by the real native continuation, never crawl an old feed.
            if (
                this.observations.size < 32 &&
                [...this.observations.values()].reduce(
                    (bytes, page) => bytes + Buffer.byteLength(page.text),
                    Buffer.byteLength(text),
                ) <= this.maxBytes
            )
                this.observations.set(this.key(url), { url, text });
            this.start();
        } else if (this.first(url)) this.queueRefresh(url);
    }
    private queueRefresh(url: string): void {
        if (this.stopped) return;
        const parsed = new URL(url);
        if (/\/(likes|track_likes)$/.test(parsed.pathname) && parsed.searchParams.get('limit') === '10') return;
        const family = this.family(url);
        const last = Math.max(this.snapshots.get(family)?.updatedAt ?? 0, this.attempted.get(family) ?? 0);
        if (
            Date.now() - last < (this.options.refreshMs ?? (this.feed(url) ? 60000 : 300000)) ||
            this.pending.has(family)
        )
            return;
        if (this.pending.size >= 16) return;
        this.pending.set(family, url);
        this.status('queued');
        this.start();
    }
    getPage(url: string): string | null {
        if (this.stopped || !this.valid(url)) return null;
        const key = this.key(url);
        for (const snapshot of [...this.snapshots.values()].flatMap((item) =>
            item.archive ? [item, item.archive] : [item],
        )) {
            const page = snapshot.pages.find((item) => this.key(item.url) === key);
            if (page) {
                this.queueRefresh(snapshot.firstUrl);
                return Date.now() - snapshot.updatedAt <= 86400000 ? page.text : null;
            }
        }
        return null;
    }
    private firstPageKey(raw: string): string {
        if (!this.feed(raw)) return this.key(raw);
        const url = new URL(raw);
        url.searchParams.delete('query_urn');
        return this.key(url.href);
    }

    /** Exact native UUID anchors bridge SSR feed boundaries without interpreting server cursors. */
    getFeedPageAfter(raw: string, anchors: string[]): string | null {
        if (
            this.stopped ||
            !this.valid(raw) ||
            !this.feed(raw) ||
            !Array.isArray(anchors) ||
            !anchors.length ||
            anchors.length > 20000 ||
            anchors.some((anchor) => typeof anchor !== 'string' || !anchor.length || anchor.length > 256)
        )
            return null;
        const representation = (value: string) => {
            const url = new URL(value);
            for (const name of ['offset', 'cursor', 'query_urn', 'linked_partitioning']) url.searchParams.delete(name);
            return this.key(url.href);
        };
        snapshotLoop: for (const snapshot of [...this.snapshots.values()].flatMap((item) =>
            item.archive ? [item, item.archive] : [item],
        )) {
            if (
                !this.feed(snapshot.firstUrl) ||
                Date.now() - snapshot.updatedAt > 86400000 ||
                representation(snapshot.firstUrl) !== representation(raw)
            )
                continue;
            const bodies = snapshot.pages.map((page) => JSON.parse(page.text));
            if (!bodies.length || !bodies.every((body) => Array.isArray(body.collection))) continue;
            const collection = bodies.flatMap((body) => body.collection) as { uuid?: unknown }[];
            const positions = new Map<string, { index: number; count: number }>();
            for (let row = 0; row < collection.length; row++) {
                const uuid = collection[row]?.uuid;
                if (typeof uuid !== 'string' || uuid.length > 256) continue;
                const prior = positions.get(uuid);
                positions.set(uuid, { index: row, count: (prior?.count ?? 0) + 1 });
            }
            for (let index = anchors.length - 1; index >= 0; index--) {
                const match = positions.get(anchors[index]);
                if (!match) continue;
                if (match.count !== 1) return null;
                if (match.index + 1 >= collection.length) continue snapshotLoop;
                this.queueRefresh(snapshot.firstUrl);
                return JSON.stringify({
                    ...bodies[0],
                    collection: collection.slice(match.index + 1),
                    next_href: bodies[bodies.length - 1].next_href,
                });
            }
        }
        return null;
    }

    /** Prepare validated first collections; adapt only proven track-likes continuation cursors. */
    getNativePage(raw: string): string | null {
        if (!this.stopped && this.valid(raw)) {
            const first = new URL(raw);
            const offset = first.searchParams.get('offset');
            const sidebarLikes =
                /\/(likes|track_likes)$/.test(first.pathname) && first.searchParams.get('limit') === '10';
            if (!sidebarLikes && (offset === null || offset === '0')) {
                for (const snapshot of this.snapshots.values()) {
                    if (
                        Date.now() - snapshot.updatedAt > 86400000 ||
                        this.firstPageKey(snapshot.firstUrl) !== this.firstPageKey(raw)
                    )
                        continue;
                    const bodies = snapshot.pages.map((page) => JSON.parse(page.text));
                    if (!bodies.length || !bodies.every((body) => Array.isArray(body.collection))) continue;
                    this.queueRefresh(snapshot.firstUrl);
                    return JSON.stringify({
                        ...bodies[0],
                        collection: bodies.flatMap((body) => body.collection),
                        next_href: snapshot.complete === false ? bodies[bodies.length - 1].next_href : null,
                    });
                }
            }
        }
        const exact = this.getPage(raw);
        if (this.stopped || !this.valid(raw)) return exact;
        const request = new URL(raw);
        const owner = /^\/users\/(\d+)\/track_likes$/.exec(request.pathname)?.[1];
        // Grid page size follows the viewport (e.g. 18 or 24 cards). The saved
        // representation below must still match exactly; the 10-card sidebar
        // and malformed/unbounded sizes never receive the expanded suffix.
        const pageSize = Number(request.searchParams.get('limit'));
        if (!owner || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 200 || pageSize === 10)
            return exact;
        const cursorPattern =
            /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z),user-track-likes,(\d{3})-(\d{20})-(\d{20})$/;
        const cursor = cursorPattern.exec(request.searchParams.get('offset') ?? '');
        if (!cursor || BigInt(cursor[3]) !== BigInt(owner)) return exact;
        const representation = (url: string) => {
            const parsed = new URL(url);
            for (const name of ['offset', 'cursor', 'next_href', 'linked_partitioning'])
                parsed.searchParams.delete(name);
            return this.key(parsed.href);
        };
        const evidenceRepresentation = (raw: string) => {
            const parsed = new URL(raw);
            parsed.searchParams.delete('limit');
            return representation(parsed.href);
        };
        // A complete cached response may already be a merged single page. Keep
        // requiring a proven native cursor marker, but allow its evidence to
        // come from the same owner/query at another responsive grid page size.
        const evidenceKey = evidenceRepresentation(raw);
        const prefixes = new Set<string>();
        for (const snapshot of this.snapshots.values()) {
            if (
                snapshot.complete === false ||
                Date.now() - snapshot.updatedAt > 86400000 ||
                evidenceRepresentation(snapshot.firstUrl) !== evidenceKey
            )
                continue;
            for (const page of snapshot.pages) {
                const marker = cursorPattern.exec(new URL(page.url).searchParams.get('offset') ?? '')?.[2];
                if (marker) prefixes.add(marker);
            }
        }
        if (!prefixes.has(cursor[2])) return exact;
        for (const snapshot of this.snapshots.values()) {
            if (
                snapshot.complete === false ||
                Date.now() - snapshot.updatedAt > 86400000 ||
                representation(snapshot.firstUrl) !== representation(raw)
            )
                continue;
            const bodies = snapshot.pages.map((page) => JSON.parse(page.text));
            if (!bodies.every((body) => Array.isArray(body.collection))) continue;
            const collection = bodies.flatMap((body) => body.collection) as {
                created_at?: unknown;
                kind?: unknown;
                track?: { id?: unknown; urn?: unknown };
            }[];
            const matched: number[] = [];
            for (let index = 0; index < collection.length; index++) {
                const item = collection[index];
                const id = item.track?.id;
                if (
                    item.kind !== 'like' ||
                    typeof id !== 'number' ||
                    !Number.isSafeInteger(id) ||
                    id < 0 ||
                    item.track?.urn !== `soundcloud:tracks:${id}`
                )
                    continue;
                if (BigInt(cursor[4]) !== BigInt(id) || typeof item.created_at !== 'string') continue;
                const time = Date.parse(item.created_at);
                const boundary = Date.parse(cursor[1]);
                if (
                    Number.isFinite(time) &&
                    Number.isFinite(boundary) &&
                    Math.floor(time / 1000) === Math.floor(boundary / 1000)
                )
                    matched.push(index);
            }
            if (matched.length !== 1) continue;
            this.queueRefresh(snapshot.firstUrl);
            return JSON.stringify({ ...bodies[0], collection: collection.slice(matched[0] + 1), next_href: null });
        }
        return exact;
    }

    /** Schedule a canonical first request after observing a legitimate native continuation. */
    queuePage(raw: string): void {
        if (this.stopped || !this.valid(raw)) return;
        const url = new URL(raw);
        const hadOffset = url.searchParams.has('offset');
        for (const name of ['cursor', 'offset', 'before', 'after', 'page', 'last_id', 'linked_partitioning_cursor'])
            url.searchParams.delete(name);
        if (hadOffset) url.searchParams.set('offset', '0');
        if (this.feed(raw)) url.searchParams.delete('query_urn');
        this.queueRefresh(url.href);
    }

    hasCompleteForPath(raw: string): boolean {
        if (this.stopped) return false;
        try {
            const url = new URL(raw, 'https://api-v2.soundcloud.com');
            if (!this.valid(url.href)) return false;
            return [...this.snapshots.values()].some(
                (snapshot) =>
                    snapshot.complete !== false &&
                    new URL(snapshot.firstUrl).pathname === url.pathname &&
                    Date.now() - snapshot.updatedAt <= 86400000,
            );
        } catch {
            return false;
        }
    }

    /** A bounded feed prefix is prepared data, not proof that the remote feed ended. */
    hasPreparedForPath(raw: string): boolean {
        if (this.stopped) return false;
        try {
            const url = new URL(raw, 'https://api-v2.soundcloud.com');
            return (
                this.valid(url.href) &&
                [...this.snapshots.values()].some(
                    (snapshot) =>
                        new URL(snapshot.firstUrl).pathname === url.pathname &&
                        Date.now() - snapshot.updatedAt <= 86400000,
                )
            );
        } catch {
            return false;
        }
    }

    /** Refresh only already-prepared feeds in this identity namespace; never discover new endpoints. */
    refreshPreparedFeeds(): void {
        if (this.stopped) return;
        for (const snapshot of this.snapshots.values())
            if (this.feed(snapshot.firstUrl)) this.queueRefresh(snapshot.firstUrl);
    }

    /** First-visit bootstrap; unknown continuation cursors are never rewritten into a first request. */
    async preparePage(url: string): Promise<string | null> {
        if (this.stopped || !this.valid(url)) return null;
        const existing = this.getNativePage(url);
        if (existing !== null) return existing;
        if (!this.first(url)) return null;
        await this.waitForRefresh(url);
        return this.getNativePage(url);
    }

    async waitForRefresh(url: string): Promise<void> {
        if (this.stopped || !this.valid(url) || !this.first(url)) return;
        this.queueRefresh(url);
        await this.flush();
    }

    private start(): void {
        if (this.task || this.stopped || (!this.pending.size && !this.observations.size)) return;
        this.task = this.drain().finally(() => {
            this.task = null;
            this.start();
        });
    }
    private async drain(): Promise<void> {
        while ((this.pending.size || this.observations.size) && !this.stopped) {
            if (this.observations.size) {
                await this.retainObserved();
                continue;
            }
            const [family, firstUrl] = this.pending.entries().next().value!;
            this.pending.delete(family);
            this.attempted.set(family, Date.now());
            while (this.attempted.size > 128) this.attempted.delete(this.attempted.keys().next().value!);
            const epoch = this.epoch;
            this.abort = new AbortController();
            const current = () => !this.stopped && epoch === this.epoch;
            const temporary = this.options.filePath + `.pending-${epoch}`;
            let completedPages = 0;
            this.status('start', 0);
            try {
                let pages: NativeSnapshotPage[] = [];
                const seen = new Set<string>();
                let target = firstUrl;
                let bytes = 0;
                let itemCount = 0;
                let complete = true;
                while (target) {
                    if (
                        !current() ||
                        !this.valid(target, firstUrl) ||
                        seen.has(this.key(target)) ||
                        pages.length >= 500
                    )
                        throw new Error('invalid snapshot chain');
                    seen.add(this.key(target));
                    const data = await this.options.fetchPage(target, this.abort.signal);
                    if (!current()) throw new Error('cancelled');
                    const text = JSON.stringify(data);
                    const decoded = typeof text === 'string' ? this.decode(text) : undefined;
                    if (!decoded) throw new Error('invalid collection');
                    bytes += Buffer.byteLength(text) + Buffer.byteLength(target);
                    if (bytes > this.maxBytes) throw new Error('snapshot too large');
                    pages.push({ url: target, text });
                    completedPages = pages.length;
                    this.status('page', completedPages);
                    const next = decoded.next_href;
                    if (next !== undefined && next !== null && next !== '' && typeof next !== 'string')
                        throw new Error('invalid next_href');
                    target = typeof next === 'string' ? next : '';
                    if (target) {
                        if (!this.valid(target, firstUrl)) throw new Error('invalid next origin');
                        const parsed = new URL(target);
                        const first = new URL(firstUrl);
                        if (!parsed.searchParams.has('app_locale') && first.searchParams.has('app_locale'))
                            parsed.searchParams.set('app_locale', first.searchParams.get('app_locale')!);
                        target = parsed.href;
                    }
                    itemCount += Array.isArray(data)
                        ? data.length
                        : (data as { collection: unknown[] }).collection.length;
                    if (target && this.rollingPrefix(firstUrl) && (pages.length >= 8 || itemCount >= 200)) {
                        if (seen.has(this.key(target))) throw new Error('invalid snapshot chain');
                        complete = false;
                        break;
                    }
                }
                if (!current()) continue;
                const prior = this.snapshots.get(family);
                if (!complete && this.feed(firstUrl) && prior && Date.now() - prior.updatedAt <= 86400000) {
                    const retained = this.feedTail(pages, prior);
                    if (retained) {
                        pages = retained;
                        complete = prior.complete !== false;
                    }
                }
                const candidate = new Map(this.snapshots);
                candidate.delete(family);
                candidate.set(family, {
                    firstUrl,
                    updatedAt: Date.now(),
                    pages,
                    complete,
                    ...(!complete && prior ? { archive: this.preserveArchive(prior) } : {}),
                });
                let serialized = JSON.stringify({ version: 2, snapshots: [...candidate.values()] });
                while (
                    (Buffer.byteLength(serialized) > this.maxBytes ||
                        [...candidate.values()].reduce((sum, item) => sum + this.pageCount(item), 0) > 500) &&
                    candidate.size > 1
                ) {
                    candidate.delete(candidate.keys().next().value!);
                    serialized = JSON.stringify({ version: 2, snapshots: [...candidate.values()] });
                }
                if (
                    Buffer.byteLength(serialized) > this.maxBytes ||
                    [...candidate.values()].reduce((sum, item) => sum + this.pageCount(item), 0) > 500
                ) {
                    const stored = candidate.get(family)!;
                    if (stored.archive) {
                        delete stored.archive;
                        serialized = JSON.stringify({ version: 2, snapshots: [...candidate.values()] });
                    }
                }
                if (
                    Buffer.byteLength(serialized) > this.maxBytes ||
                    [...candidate.values()].reduce((sum, item) => sum + this.pageCount(item), 0) > 500
                )
                    throw new Error('snapshot manifest too large');
                await fs.promises.mkdir(path.dirname(this.options.filePath), { recursive: true });
                await fs.promises.writeFile(temporary, serialized);
                if (!current()) continue;
                await this.options.commit?.(pages);
                if (!current()) continue;
                await fs.promises.rename(temporary, this.options.filePath);
                if (current()) {
                    this.snapshots = candidate;
                    this.status('complete', pages.length, undefined, new URL(firstUrl).pathname);
                } else if (this.stopped && this.snapshots.size) {
                    const rollback = this.options.filePath + '.rollback';
                    const rollbackEpoch = this.epoch;
                    await fs.promises.writeFile(
                        rollback,
                        JSON.stringify({ version: 2, snapshots: [...this.snapshots.values()] }),
                    );
                    if (rollbackEpoch === this.epoch && this.snapshots.size) {
                        await fs.promises.rename(rollback, this.options.filePath);
                        if (rollbackEpoch !== this.epoch)
                            await fs.promises.unlink(this.options.filePath).catch(() => undefined);
                    } else await fs.promises.unlink(rollback).catch(() => undefined);
                } else await fs.promises.unlink(this.options.filePath).catch(() => undefined);
            } catch (error) {
                this.status('error', completedPages, error); /* Keep the old complete snapshot. */
            } finally {
                await fs.promises.unlink(temporary).catch(() => undefined);
                this.abort = null;
            }
        }
    }
    /** Retain only a verified suffix after the refreshed head, so new heads cannot truncate deep browsing. */
    private feedTail(pages: NativeSnapshotPage[], prior: Snapshot): NativeSnapshotPage[] | null {
        const last = JSON.parse(pages[pages.length - 1].text);
        if (!Array.isArray(last.collection) || typeof last.next_href !== 'string' || !last.next_href) return null;
        const oldBodies = prior.pages.map((page) => JSON.parse(page.text));
        const oldRows = oldBodies.flatMap((body) => body.collection ?? []);
        const freshRows = pages.flatMap((page) => JSON.parse(page.text).collection);
        const oldPositions = new Map<string, number[]>();
        oldRows.forEach((row: { uuid?: unknown }, index: number) => {
            if (typeof row?.uuid === 'string')
                oldPositions.set(row.uuid, [...(oldPositions.get(row.uuid) ?? []), index]);
        });
        let boundary: unknown[] = [];
        for (let index = freshRows.length - 1; index >= 2; index--) {
            const ids = freshRows.slice(index - 2, index + 1).map((row: { uuid?: unknown }) => row?.uuid);
            const indices = ids.map((id: unknown) =>
                typeof id === 'string' && oldPositions.get(id)?.length === 1 ? oldPositions.get(id)![0] : -1,
            );
            if (
                indices.every((position: number, i: number) => position >= 0 && (!i || position === indices[i - 1] + 1))
            ) {
                boundary = ids;
                break;
            }
        }
        // Multiple consecutive unique IDs prove the boundary. Missing/ambiguous UUIDs fall back to native loading.
        if (boundary.length < 3 || boundary.some((id: unknown) => typeof id !== 'string' || !id || id.length > 256))
            return null;
        const positions = boundary.map((id: unknown) => {
            const hits: number[] = [];
            oldRows.forEach((row: { uuid?: unknown }, index: number) => {
                if (row?.uuid === id) hits.push(index);
            });
            return hits.length === 1 ? hits[0] : -1;
        });
        if (positions.some((index: number, i: number) => index < 0 || (i > 0 && index !== positions[i - 1] + 1)))
            return null;
        const coveredThrough = Math.max(
            positions[positions.length - 1],
            ...freshRows.map((row: { uuid?: unknown }) =>
                typeof row?.uuid === 'string' && oldPositions.get(row.uuid)?.length === 1
                    ? oldPositions.get(row.uuid)![0]
                    : -1,
            ),
        );
        const suffix = oldRows.slice(coveredThrough + 1);
        if (!suffix.length) return null;
        const freshIds = new Set(freshRows.map((row: { uuid?: unknown }) => row?.uuid));
        if (suffix.some((row: { uuid?: unknown }) => typeof row?.uuid !== 'string' || freshIds.has(row.uuid)))
            return null;
        const next = oldBodies[oldBodies.length - 1].next_href;
        if (next != null && next !== '' && (typeof next !== 'string' || !this.valid(next, prior.firstUrl))) return null;
        const target = new URL(last.next_href);
        const first = new URL(pages[0].url);
        if (!target.searchParams.has('app_locale') && first.searchParams.has('app_locale'))
            target.searchParams.set('app_locale', first.searchParams.get('app_locale')!);
        if (
            pages.some((page) => this.key(page.url) === this.key(target.href)) ||
            (next && this.key(next) === this.key(target.href))
        )
            return null;
        const retained = [
            ...pages,
            {
                url: target.href,
                text: JSON.stringify({
                    ...oldBodies[oldBodies.length - 1],
                    collection: suffix,
                    next_href: next ?? null,
                }),
            },
        ];
        return retained.length <= 500 && Buffer.byteLength(JSON.stringify(retained)) < this.maxBytes ? retained : null;
    }

    private async retainObserved(): Promise<void> {
        const observed: (NativeSnapshotPage | undefined)[] = [...this.observations.values()];
        this.observations.clear();
        const candidate = new Map(this.snapshots);
        let changed = false;
        // Responses can finish out of order. Make repeated passes, appending only exact next_href links.
        for (let pass = 0; pass < observed.length; pass++) {
            let progress = false;
            for (let index = 0; index < observed.length; index++) {
                const page = observed[index];
                if (!page) continue;
                const snapshot = candidate.get(this.family(page.url));
                if (
                    !snapshot ||
                    snapshot.complete !== false ||
                    Date.now() - snapshot.updatedAt > 86400000 ||
                    snapshot.pages.length >= 500
                )
                    continue;
                const prior = this.decode(snapshot.pages[snapshot.pages.length - 1].text);
                if (typeof prior?.next_href !== 'string') continue;
                const expected = new URL(prior.next_href);
                const first = new URL(snapshot.firstUrl);
                if (!expected.searchParams.has('app_locale') && first.searchParams.has('app_locale'))
                    expected.searchParams.set('app_locale', first.searchParams.get('app_locale')!);
                if (
                    this.key(expected.href) !== this.key(page.url) ||
                    snapshot.pages.some((item) => this.key(item.url) === this.key(page.url))
                )
                    continue;
                const decoded = this.decode(page.text)!;
                const next = decoded.next_href;
                if (
                    next != null &&
                    next !== '' &&
                    (typeof next !== 'string' ||
                        !this.valid(next, snapshot.firstUrl) ||
                        snapshot.pages.some((item) => this.key(item.url) === this.key(next)) ||
                        this.key(next) === this.key(page.url))
                )
                    continue;
                const replacement = {
                    ...snapshot,
                    pages: [...snapshot.pages, page],
                    complete: !next,
                    ...(!next ? { archive: undefined } : {}),
                };
                const trial = new Map(candidate);
                trial.set(this.family(page.url), replacement);
                if (
                    [...trial.values()].reduce((sum, item) => sum + this.pageCount(item), 0) > 500 ||
                    Buffer.byteLength(JSON.stringify({ version: 2, snapshots: [...trial.values()] })) > this.maxBytes
                )
                    continue;
                candidate.set(this.family(page.url), replacement);
                // Do not renew head freshness from a deep page; normal head refresh remains due.
                observed[index] = undefined;
                changed = true;
                progress = true;
            }
            if (!progress) break;
        }
        if (!changed || this.stopped) return;
        const epoch = this.epoch;
        const temporary = this.options.filePath + `.observed-${epoch}`;
        try {
            await fs.promises.mkdir(path.dirname(this.options.filePath), { recursive: true });
            await fs.promises.writeFile(temporary, JSON.stringify({ version: 2, snapshots: [...candidate.values()] }));
            if (this.stopped || epoch !== this.epoch) return;
            await fs.promises.rename(temporary, this.options.filePath);
            if (!this.stopped && epoch === this.epoch) this.snapshots = candidate;
            else if (this.stopped && this.snapshots.size) {
                const rollback = this.options.filePath + '.rollback';
                const rollbackEpoch = this.epoch;
                await fs.promises.writeFile(
                    rollback,
                    JSON.stringify({ version: 2, snapshots: [...this.snapshots.values()] }),
                );
                if (rollbackEpoch === this.epoch && this.snapshots.size) {
                    await fs.promises.rename(rollback, this.options.filePath);
                    if (rollbackEpoch !== this.epoch)
                        await fs.promises.unlink(this.options.filePath).catch(() => undefined);
                } else await fs.promises.unlink(rollback).catch(() => undefined);
            } else await fs.promises.unlink(this.options.filePath).catch(() => undefined);
        } catch {
            /* Disk errors cannot affect native pagination. */
        } finally {
            await fs.promises.unlink(temporary).catch(() => undefined);
        }
    }

    /** Commit visible native models after stopping background refresh, for restart. */
    async checkpoint(pages: NativeSnapshotPage[]): Promise<void> {
        this.stop();
        while (this.task) await this.task;
        for (const captured of pages) {
            let page = { ...captured };
            const comparable = (raw: string) => {
                const u = new URL(raw);
                u.searchParams.delete('app_locale');
                u.searchParams.delete('device_locale');
                return this.family(u.href);
            };
            // Native collection.url omits the transport locale that was present in
            // the observed response. Reuse its proven first URL without weakening reads.
            if (!new URL(page.url).searchParams.has('app_locale')) {
                const prior = [...this.snapshots.values()].find((s) => comparable(s.firstUrl) === comparable(page.url));
                if (prior) page = { ...page, url: prior.firstUrl };
            }
            if (!this.valid(page.url) || !this.first(page.url) || Buffer.byteLength(page.text) > this.maxBytes / 2)
                continue;
            const data = this.decode(page.text);
            if (!data || !Array.isArray(data.collection) || data.collection.length > 20000) continue;
            if (data.next_href && (typeof data.next_href !== 'string' || !this.valid(data.next_href, page.url)))
                continue;
            const previous = this.snapshots.get(this.family(page.url));
            // A shutdown early in hydration must not erase a verified deeper Feed.
            const retained = this.feed(page.url) && previous ? this.feedTail([page], previous) : null;
            const savedPages = retained ?? [page];
            const next = new Map(this.snapshots);
            next.set(this.family(page.url), {
                firstUrl: page.url,
                updatedAt: Date.now(),
                pages: savedPages,
                complete: !JSON.parse(savedPages[savedPages.length - 1].text).next_href,
            });
            const text = JSON.stringify({ version: 2, snapshots: [...next.values()] });
            if (Buffer.byteLength(text) > this.maxBytes) continue;
            const temp = this.options.filePath + '.checkpoint';
            await fs.promises.mkdir(path.dirname(temp), { recursive: true });
            await fs.promises.writeFile(temp, text);
            await fs.promises.rename(temp, this.options.filePath);
            this.snapshots = next;
        }
    }

    async flush(): Promise<void> {
        this.start();
        while (this.task) await this.task;
    }
    invalidate(): void {
        this.epoch++;
        this.abort?.abort();
        this.pending.clear();
        this.observations.clear();
        this.attempted.clear();
        this.snapshots.clear();
        try {
            fs.rmSync(this.options.filePath, { force: true });
        } catch {}
    }
    stop(): void {
        this.stopped = true;
        this.epoch++;
        this.abort?.abort();
        this.pending.clear();
        this.observations.clear();
    }
}
