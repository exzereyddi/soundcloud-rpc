import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NativePageSnapshots } from './nativePageSnapshots';

describe('authoritative native API chain snapshots', () => {
    const first = 'https://api-v2.soundcloud.com/users/42/track_likes?limit=24&offset=0&app_locale=en';
    const second = 'https://api-v2.soundcloud.com/users/42/track_likes?limit=24&offset=24&app_locale=en';
    const page = (ids: number[], next: string | null = null) => ({
        collection: ids.map((id) => ({ id })),
        next_href: next,
    });
    let root: string;
    let file: string;
    let fetcher: ReturnType<typeof vi.fn>;
    let service: NativePageSnapshots;
    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'sc-native-snapshot-'));
        file = join(root, 'identity-42.json');
        fetcher = vi.fn();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
    });
    afterEach(async () => {
        service.stop();
        await service.flush();
        vi.restoreAllMocks();
        rmSync(root, { recursive: true, force: true });
    });
    function trigger() {
        service.observe(first, JSON.stringify(page([99], second)));
    }
    function later() {
        vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 301000);
    }
    it('reloads a 5000-row saved list larger than the previous 20MiB limit', async () => {
        const rows = Array.from({ length: 5000 }, (_, i) => ({ id: i + 1, description: 'x'.repeat(4500) }));
        const data = { collection: rows, next_href: null };
        fetcher.mockResolvedValue(data);
        trigger();
        await service.flush();
        expect(readFileSync(file).length).toBeGreaterThan(20 * 1024 * 1024);
        const reloaded = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        expect(JSON.parse(reloaded.getPage(first)!).collection).toHaveLength(5000);
        reloaded.stop();
    });
    it('keeps 5000 saved Feed records when closing during partial hydration', async () => {
        const feed = 'https://api-v2.soundcloud.com/stream?limit=24&offset=0&app_locale=en';
        const next = 'https://api-v2.soundcloud.com/stream?limit=24&offset=5000&app_locale=en';
        const rows = Array.from({ length: 5000 }, (_, i) => ({ uuid: 'row-' + i }));
        await service.checkpoint([{ url: feed, text: JSON.stringify({ collection: rows, next_href: next }) }]);
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        await service.checkpoint([
            {
                url: feed,
                text: JSON.stringify({ collection: rows.slice(0, 24), next_href: next.replace('5000', '24') }),
            },
        ]);
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        const saved = JSON.parse(service.getNativePage(feed)!);
        expect(saved.collection).toHaveLength(5000);
        expect(saved.collection.at(-1)).toEqual({ uuid: 'row-4999' });
        expect(saved.next_href).toBe(next);
        expect(fetcher).not.toHaveBeenCalled();
    });
    it('commits only a complete EOF chain, preserves exact page JSON and reloads it', async () => {
        fetcher.mockResolvedValueOnce(page([1], second.replace('&app_locale=en', ''))).mockResolvedValueOnce(page([2]));
        trigger();
        expect(service.getPage(first)).toBeNull();
        await service.flush();
        expect(fetcher.mock.calls.map(([url]) => url)).toEqual([first, second]);
        expect(JSON.parse(service.getPage(second)!)).toEqual(page([2]));
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        expect(JSON.parse(service.getPage(first)!)).toEqual(page([1], second.replace('&app_locale=en', '')));
    });
    it('replaces the full chain on deletions and drops obsolete pagination offsets', async () => {
        fetcher.mockResolvedValueOnce(page([1], second)).mockResolvedValueOnce(page([2]));
        trigger();
        await service.flush();
        later();
        fetcher.mockResolvedValueOnce(page([1]));
        trigger();
        await service.flush();
        expect(service.getPage(second)).toBeNull();
        expect(JSON.parse(service.getPage(first)!)).toEqual(page([1]));
    });
    it.each(['failure', 'cycle', 'foreign-user', 'auth-endpoint'])(
        'retains the old complete snapshot on %s',
        async (failure) => {
            fetcher.mockResolvedValueOnce(page([1]));
            trigger();
            await service.flush();
            const old = readFileSync(file, 'utf8');
            later();
            if (failure === 'failure') fetcher.mockRejectedValueOnce(new Error('offline'));
            else
                fetcher.mockResolvedValueOnce(
                    page(
                        [2],
                        failure === 'cycle'
                            ? first
                            : failure === 'foreign-user'
                              ? second.replace('/42/', '/43/')
                              : 'https://api-v2.soundcloud.com/oauth/token',
                    ),
                );
            trigger();
            await service.flush();
            expect(readFileSync(file, 'utf8')).toBe(old);
            expect(JSON.parse(service.getPage(first)!)).toEqual(page([1]));
        },
    );
    it('cancels work on invalidation without resurrecting a previous identity snapshot', async () => {
        fetcher.mockImplementation(
            (_url, signal) =>
                new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
        );
        trigger();
        await Promise.resolve();
        service.invalidate();
        await service.flush();
        expect(service.getPage(first)).toBeNull();
    });
    it('refreshes disk hits after five minutes and refuses snapshots older than a day', async () => {
        fetcher.mockResolvedValueOnce(page([1]));
        trigger();
        await service.flush();
        service.stop();
        vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 25 * 60 * 60 * 1000);
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        fetcher.mockResolvedValueOnce(page([2]));
        expect(service.getPage(first)).toBeNull();
        await service.flush();
        expect(JSON.parse(service.getPage(first)!)).toEqual(page([2]));
    });
    it('bounds pagination to 500 pages and does not commit a partial list', async () => {
        fetcher.mockImplementation(async (raw: string) => {
            const url = new URL(raw);
            url.searchParams.set('offset', String(Number(url.searchParams.get('offset')) + 24));
            return page([1], url.href);
        });
        trigger();
        await service.flush();
        expect(fetcher).toHaveBeenCalledTimes(500);
        expect(service.getPage(first)).toBeNull();
    });
    it('rejects oversized refreshes without committing partial data', async () => {
        Object.defineProperty(service, 'maxBytes', { value: 20 * 1024 });
        fetcher.mockResolvedValueOnce({ collection: [{ text: 'x'.repeat(21 * 1024) }], next_href: null });
        trigger();
        await service.flush();
        expect(service.getPage(first)).toBeNull();
    });
    it('does not start redundant full-list work from the likes sidebar', async () => {
        service.observe(first.replace('limit=24', 'limit=10'), JSON.stringify(page([1], second)));
        await service.flush();
        expect(fetcher).not.toHaveBeenCalled();
    });
    it('reports bounded progress without response bodies and safely contains diagnostic callback failures', async () => {
        service.stop();
        const statuses: unknown[] = [];
        service = new NativePageSnapshots({
            filePath: file,
            fetchPage: fetcher,
            onStatus: (status) => {
                statuses.push(status);
                if (status.phase === 'page') throw new Error('diagnostics');
            },
        });
        fetcher.mockResolvedValueOnce(page([1], second)).mockResolvedValueOnce(page([2]));
        trigger();
        await service.flush();
        expect(statuses).toEqual([
            { phase: 'queued' },
            { phase: 'start', pages: 0 },
            { phase: 'page', pages: 1 },
            { phase: 'page', pages: 2 },
            { phase: 'complete', pages: 2, path: '/users/42/track_likes' },
        ]);
    });
    it('reports HTTP failure codes without leaking URLs, authorization or response text', async () => {
        service.stop();
        const statuses: { phase: string; error?: string }[] = [];
        service = new NativePageSnapshots({
            filePath: file,
            fetchPage: fetcher,
            onStatus: (status) => statuses.push(status),
        });
        fetcher.mockRejectedValueOnce(
            new Error(
                'HTTP 401 https://api-v2.soundcloud.com/users/42/track_likes?token=private Authorization: secret RESPONSE private-body',
            ),
        );
        trigger();
        await service.flush();
        expect(statuses.at(-1)).toEqual({ phase: 'error', pages: 0, error: 'HTTP 401' });
        expect(JSON.stringify(statuses)).not.toContain('private');
    });
    function nativeFixture(marker = '001') {
        const rows = Array.from({ length: 50 }, (_, index) => ({
            created_at: new Date(Date.UTC(2025, 0, 1, 0, 0, index)).toISOString().replace('.000Z', 'Z'),
            kind: 'like',
            track: { id: 1000 + index, urn: `soundcloud:tracks:${1000 + index}`, title: 'fixture' },
        }));
        const cursorUrl = (index: number, milliseconds = '769', owner = '42', prefix = marker) => {
            const parsed = new URL(first);
            parsed.searchParams.set(
                'offset',
                rows[index].created_at.replace('Z', `.${milliseconds}Z`) +
                    `,user-track-likes,${prefix}-${owner.padStart(20, '0')}-${String(1000 + index).padStart(20, '0')}`,
            );
            parsed.searchParams.delete('linked_partitioning');
            return parsed.href;
        };
        const next = cursorUrl(22, '366');
        const template = { collection: rows.slice(0, 23), next_href: next, metadata: { untouched: true } };
        writeFileSync(
            file,
            JSON.stringify({
                version: 1,
                snapshots: [
                    {
                        firstUrl: first,
                        updatedAt: Date.now(),
                        pages: [
                            { url: first, text: JSON.stringify(template) },
                            { url: next, text: JSON.stringify({ collection: rows.slice(23), next_href: null }) },
                        ],
                    },
                ],
            }),
        );
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        return { rows, cursorUrl, template };
    }
    it('adapts a proven SSR native cursor exclusively to the remaining complete suffix', () => {
        const { rows, cursorUrl, template } = nativeFixture();
        const result = JSON.parse(service.getNativePage(cursorUrl(9))!);
        expect(result.collection).toEqual(rows.slice(10));
        // Known native page after this cursor consists of positions 10..32.
        expect(result.collection.slice(0, 23)).toEqual(rows.slice(10, 33));
        expect(result.next_href).toBeNull();
        expect(result.metadata).toEqual(template.metadata);
        expect(new Set(result.collection.map((item: any) => item.track.id)).size).toBe(40);
        expect(fetcher).not.toHaveBeenCalled();
    });
    it('expands a known native page cursor into the complete remaining suffix without changing stored pages', () => {
        const { rows, cursorUrl } = nativeFixture();
        // Add another real page after the exact cursor, rather than only testing
        // the SSR boundary that was absent from the saved chain.
        const data = JSON.parse(readFileSync(file, 'utf8'));
        const body = JSON.parse(data.snapshots[0].pages[1].text);
        body.collection = rows.slice(23, 35);
        body.next_href = cursorUrl(34);
        data.snapshots[0].pages[1].text = JSON.stringify(body);
        data.snapshots[0].pages.push({
            url: cursorUrl(34),
            text: JSON.stringify({ collection: rows.slice(35), next_href: null }),
        });
        writeFileSync(file, JSON.stringify(data));
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        expect(JSON.parse(service.getNativePage(cursorUrl(22, '366'))!).collection).toEqual(rows.slice(23));
        expect(JSON.parse(service.getPage(cursorUrl(22, '366'))!).collection).toEqual(rows.slice(23, 35));
        expect(fetcher).not.toHaveBeenCalled();
    });
    it('prepares the complete first native collection while rejecting unproven cursor variants', () => {
        const { rows, cursorUrl, template } = nativeFixture();
        expect(JSON.parse(service.getNativePage(first)!)).toEqual({ ...template, collection: rows, next_href: null });
        expect(JSON.parse(service.getPage(first)!)).toEqual(template); // Stored original API pages remain exact.
        expect(service.getNativePage(cursorUrl(9, '769', '43'))).toBeNull();
        expect(service.getNativePage(cursorUrl(9, '769', '42', '999'))).toBeNull();
        const unknown = new URL(cursorUrl(9));
        unknown.searchParams.set('offset', 'unknown');
        expect(service.getNativePage(unknown.href)).toBeNull();
        const sidebar = new URL(cursorUrl(9));
        sidebar.searchParams.set('limit', '10');
        expect(service.getNativePage(sidebar.href)).toBeNull();
    });
    it('serves a responsive 18-card Likes SSR continuation from its complete native snapshot', () => {
        const { rows, cursorUrl } = nativeFixture();
        const data = JSON.parse(readFileSync(file, 'utf8'));
        const resize = (raw: string) => {
            const url = new URL(raw);
            url.searchParams.set('limit', '18');
            return url.href;
        };
        data.snapshots[0].firstUrl = resize(data.snapshots[0].firstUrl);
        for (const page of data.snapshots[0].pages) {
            page.url = resize(page.url);
            const body = JSON.parse(page.text);
            if (body.next_href) body.next_href = resize(body.next_href);
            page.text = JSON.stringify(body);
        }
        writeFileSync(file, JSON.stringify(data));
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        const response = service.getNativePage(resize(cursorUrl(9)));
        expect(response).not.toBeNull();
        expect(JSON.parse(response!).collection).toEqual(rows.slice(10));
        expect(JSON.parse(response!).next_href).toBeNull();
        expect(fetcher).not.toHaveBeenCalled();
    });
    it('uses matching native cursor evidence across viewport sizes when the requested cache is a merged single page', () => {
        const { rows, cursorUrl, template } = nativeFixture('000');
        const data = JSON.parse(readFileSync(file, 'utf8'));
        const evidence = JSON.parse(JSON.stringify(data.snapshots[0]));
        const resize = (raw: string) => {
            const url = new URL(raw);
            url.searchParams.set('limit', '18');
            return url.href;
        };
        evidence.firstUrl = resize(evidence.firstUrl);
        for (const page of evidence.pages) {
            page.url = resize(page.url);
            const body = JSON.parse(page.text);
            if (body.next_href) body.next_href = resize(body.next_href);
            page.text = JSON.stringify(body);
        }
        data.snapshots[0].pages = [
            { url: first, text: JSON.stringify({ ...template, collection: rows, next_href: null }) },
        ];
        data.snapshots.push(evidence);
        writeFileSync(file, JSON.stringify(data));
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        expect(JSON.parse(service.getNativePage(cursorUrl(9))!).collection).toEqual(rows.slice(10));
        // Guard the final-EOF invariant even if a future runtime producer adds
        // partial finite collections (the persisted format currently rejects them).
        const snapshots = (service as unknown as { snapshots: Map<string, { firstUrl: string; complete?: boolean }> })
            .snapshots;
        const target = [...snapshots.values()].find((snapshot) => snapshot.firstUrl === first)!;
        target.complete = false;
        expect(service.getNativePage(cursorUrl(9))).toBeNull();
        const foreign = JSON.parse(JSON.stringify(data));
        foreign.snapshots[1].firstUrl = foreign.snapshots[1].firstUrl.replace('app_locale=en', 'app_locale=ru');
        for (const page of foreign.snapshots[1].pages) {
            page.url = page.url.replace('app_locale=en', 'app_locale=ru');
            const body = JSON.parse(page.text);
            if (body.next_href) body.next_href = body.next_href.replace('app_locale=en', 'app_locale=ru');
            page.text = JSON.stringify(body);
        }
        writeFileSync(file, JSON.stringify(foreign));
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        expect(service.getNativePage(cursorUrl(9))).toBeNull();
        expect(fetcher).not.toHaveBeenCalled();
    });
    it.each([
        'https://api-v2.soundcloud.com/users/42/tracks?limit=24&offset=0',
        'https://api-v2.soundcloud.com/users/42/track_likes?limit=10&offset=0',
    ])('leaves other endpoints and sidebar payloads unchanged: %s', (url) => {
        const payload = { collection: [{ id: 1 }], next_href: null, metadata: { keep: 'exact' } };
        writeFileSync(
            file,
            JSON.stringify({
                version: 1,
                snapshots: [{ firstUrl: url, updatedAt: Date.now(), pages: [{ url, text: JSON.stringify(payload) }] }],
            }),
        );
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        expect(service.getNativePage(url)).toBe(JSON.stringify(payload));
    });
    it('also prepares an exact first request with an absent offset', () => {
        const { rows, template } = nativeFixture();
        const data = JSON.parse(readFileSync(file, 'utf8'));
        const parsed = new URL(first);
        parsed.searchParams.delete('offset');
        data.snapshots[0].firstUrl = parsed.href;
        data.snapshots[0].pages[0].url = parsed.href;
        writeFileSync(file, JSON.stringify(data));
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        expect(JSON.parse(service.getNativePage(parsed.href)!)).toEqual({
            ...template,
            collection: rows,
            next_href: null,
        });
    });
    it.each([
        '/users/42/tracks',
        '/users/42/playlists',
        '/users/42/albums',
        '/users/42/followings',
        '/users/42/likes',
        '/stream',
        '/tracks/123/related',
    ])('bootstraps a first native collection completely without changing server pagination: %s', async (endpoint) => {
        const firstUrl = 'https://api-v2.soundcloud.com' + endpoint + '?limit=24&offset=0';
        const nextUrl = 'https://api-v2.soundcloud.com' + endpoint + '?limit=24&offset=24';
        fetcher
            .mockResolvedValueOnce({ collection: [{ id: 1 }], next_href: nextUrl, metadata: { native: true } })
            .mockResolvedValueOnce({ collection: [{ id: 2 }], next_href: null });
        const result = await service.preparePage(firstUrl);
        expect(JSON.parse(result!)).toEqual({
            collection: [{ id: 1 }, { id: 2 }],
            next_href: null,
            metadata: { native: true },
        });
        expect(fetcher.mock.calls.map(([url]) => url)).toEqual([firstUrl, nextUrl]);
        expect(JSON.parse(service.getPage(firstUrl)!).collection).toEqual([{ id: 1 }]);
    });
    it('does not bootstrap arbitrary continuation cursors, authorization URLs or likes sidebars', async () => {
        for (const url of [
            second,
            first.replace('offset=0', 'offset=opaque'),
            'https://api-v2.soundcloud.com/oauth/token',
            first.replace('limit=24', 'limit=10'),
        ]) {
            expect(await service.preparePage(url)).toBeNull();
        }
        expect(fetcher).not.toHaveBeenCalled();
    });
    it('retains the original complete sidebar pages without merging them', () => {
        const sidebar = first.replace('limit=24', 'limit=10');
        const next = second.replace('limit=24', 'limit=10');
        const initial = page([1], next);
        writeFileSync(
            file,
            JSON.stringify({
                version: 1,
                snapshots: [
                    {
                        firstUrl: sidebar,
                        updatedAt: Date.now(),
                        pages: [
                            { url: sidebar, text: JSON.stringify(initial) },
                            { url: next, text: JSON.stringify(page([2])) },
                        ],
                    },
                ],
            }),
        );
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        expect(JSON.parse(service.getNativePage(sidebar)!)).toEqual(initial);
    });
    it('canonicalizes observed SSR continuation requests without changing representation parameters', async () => {
        const url = new URL(
            'https://api-v2.soundcloud.com/users/42/tracks?offset=opaque&cursor=other&before=old&after=new&page=3&limit=24&app_locale=en&linked_partitioning=1&representation=full',
        );
        fetcher.mockResolvedValueOnce(page([1]));
        expect(service.hasCompleteForPath('/users/42/tracks')).toBe(false);
        service.queuePage(url.href);
        await service.flush();
        const actual = new URL(fetcher.mock.calls[0][0]);
        expect(actual.searchParams.get('offset')).toBe('0');
        for (const name of ['cursor', 'before', 'after', 'page']) expect(actual.searchParams.has(name)).toBe(false);
        for (const name of ['limit', 'app_locale', 'linked_partitioning', 'representation'])
            expect(actual.searchParams.get(name)).toBe(url.searchParams.get(name));
        expect(service.hasCompleteForPath('/users/42/tracks')).toBe(true);
        expect(service.hasCompleteForPath('/users/43/tracks')).toBe(false);
        expect(service.hasCompleteForPath('https://evil.example/users/42/tracks')).toBe(false);
    });
    it('does not queue unauthorized endpoints or likes sidebar requests', async () => {
        service.queuePage(first.replace('limit=24', 'limit=10'));
        service.queuePage('https://api-v2.soundcloud.com/oauth/token?offset=123');
        service.queuePage('https://evil.example/users/42/tracks?offset=123');
        await service.flush();
        expect(fetcher).not.toHaveBeenCalled();
    });
    it('persists a bounded rolling feed prefix with its real continuation and no false EOF', async () => {
        const feed = 'https://api-v2.soundcloud.com/stream?limit=24&offset=0';
        fetcher.mockImplementation(async (raw: string) => {
            const parsed = new URL(raw);
            const offset = Number(parsed.searchParams.get('offset'));
            parsed.searchParams.set('offset', String(offset + 24));
            return page(
                Array.from({ length: 24 }, (_, i) => offset + i),
                parsed.href,
            );
        });
        const result = JSON.parse((await service.preparePage(feed))!);
        expect(fetcher).toHaveBeenCalledTimes(8);
        expect(result.collection).toHaveLength(192);
        expect(new URL(result.next_href).searchParams.get('offset')).toBe('192');
        expect(service.hasCompleteForPath('/stream')).toBe(false);
        expect(service.hasPreparedForPath('/stream')).toBe(true);
        expect(service.getPage(result.next_href)).toBeNull(); // Beyond the prefix remains a normal native request.
        const persisted = JSON.parse(readFileSync(file, 'utf8'));
        expect(persisted.version).toBe(2);
        expect(persisted.snapshots[0].complete).toBe(false);
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        expect(JSON.parse(service.getNativePage(feed)!)).toEqual(result);
    });
    it('retains native feed continuations beyond the initial prefix, including after restart', async () => {
        const feed = 'https://api-v2.soundcloud.com/stream?limit=24&offset=0&app_locale=en';
        const payload = (offset: number) => {
            const next = new URL(feed);
            next.searchParams.set('offset', String(offset + 24));
            return {
                collection: Array.from({ length: 24 }, (_, i) => ({ uuid: `row-${offset + i}` })),
                next_href: next.href,
            };
        };
        fetcher.mockImplementation(async (raw: string) => payload(Number(new URL(raw).searchParams.get('offset'))));
        await service.preparePage(feed);
        for (let offset = 192; offset < 480; offset += 24) {
            const url = new URL(feed);
            url.searchParams.set('offset', String(offset));
            service.observe(url.href, JSON.stringify(payload(offset)));
        }
        await service.flush();
        expect(fetcher).toHaveBeenCalledTimes(8); // Observed pages require no duplicate downloads.
        const extended = JSON.parse(service.getNativePage(feed)!);
        expect(extended.collection).toHaveLength(480);
        expect(new URL(extended.next_href).searchParams.get('offset')).toBe('480');
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        expect(JSON.parse(service.getNativePage(feed)!)).toEqual(extended);
        expect(service.hasCompleteForPath('/stream')).toBe(false);
    });
    function nativeFeedTransportFixture() {
        const head =
            'https://api-v2.soundcloud.com/stream?activityTypes=TrackPost%2CTrackRepost%2CPlaylistPost&sc_a_id=initial-device&device_locale=ru&consent_string=fixture-consent&tcf_version=2&user_urn=soundcloud%3Ausers%3A42&promoted_playlist=true&client_id=fixture-client&limit=10&offset=0&linked_partitioning=1&app_version=fixture&app_locale=en';
        const next =
            'https://api-v2.soundcloud.com/stream?activityTypes=TrackPost%2CTrackRepost%2CPlaylistPost&offset=opaque-server-boundary&sc_a_id=initial-device&limit=10&promoted_playlist=true';
        const native = new URL(next);
        native.searchParams.set('limit', '20');
        native.searchParams.set('sc_a_id', 'later-device');
        native.searchParams.set('client_id', 'later-client');
        native.searchParams.set('app_version', 'later-build');
        native.searchParams.set('app_locale', 'en');
        const rows = Array.from({ length: 224 }, (_, i) => ({ uuid: `transport-row-${i}` }));
        const tailNext = next.replace('opaque-server-boundary', 'opaque-next-boundary');
        return { head, next, native, rows, tailNext };
    }
    it('retains the real native continuation when SSR metadata disappears and page size changes from 10 to 20', async () => {
        const { head, next, native, rows, tailNext } = nativeFeedTransportFixture();
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher, identityUserId: 42 });
        fetcher.mockResolvedValueOnce({ collection: rows.slice(0, 204), next_href: next });
        await service.preparePage(head);
        service.observe(native.href, JSON.stringify({ collection: rows.slice(204), next_href: tailNext }));
        await service.flush();
        expect(fetcher).toHaveBeenCalledTimes(1);
        const result = JSON.parse(service.getNativePage(head)!);
        expect(result.collection).toEqual(rows);
        expect(result.next_href).toBe(tailNext);
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher, identityUserId: 42 });
        expect(JSON.parse(service.getNativePage(head)!)).toEqual(result);
        expect(JSON.parse(service.getFeedPageAfter(native.href, [rows[203].uuid])!).collection).toEqual(
            rows.slice(204),
        );
    });
    it('does not merge other feed filters or a foreign explicit user into the personal stream', async () => {
        const { head, next, native, rows, tailNext } = nativeFeedTransportFixture();
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher, identityUserId: 42 });
        fetcher.mockResolvedValueOnce({ collection: rows.slice(0, 204), next_href: next });
        await service.preparePage(head);
        for (const [key, value] of [
            ['activityTypes', 'TrackRepost'],
            ['promoted_playlist', 'false'],
            ['app_locale', 'ru'],
            ['user_urn', 'soundcloud:users:99'],
            ['unknown_filter', 'other'],
        ]) {
            const foreign = new URL(native);
            foreign.searchParams.set(key, value);
            service.observe(foreign.href, JSON.stringify({ collection: rows.slice(204), next_href: tailNext }));
        }
        await service.flush();
        expect(JSON.parse(service.getNativePage(head)!).collection).toHaveLength(204);
    });
    it('consolidates old feed snapshot variants without truncating their verified deep suffix', () => {
        const { head, next, native, rows, tailNext } = nativeFeedTransportFixture();
        const firstBody = JSON.stringify({ collection: rows.slice(0, 204), next_href: next });
        const tailBody = JSON.stringify({ collection: rows.slice(204), next_href: tailNext });
        const simplified = new URL(native);
        simplified.searchParams.set('offset', '0');
        writeFileSync(
            file,
            JSON.stringify({
                version: 2,
                snapshots: [
                    {
                        firstUrl: simplified.href,
                        updatedAt: Date.now() - 1000,
                        complete: false,
                        pages: [
                            { url: simplified.href, text: firstBody },
                            { url: native.href, text: tailBody },
                        ],
                    },
                    { firstUrl: head, updatedAt: Date.now(), complete: false, pages: [{ url: head, text: firstBody }] },
                ],
            }),
        );
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher, identityUserId: 42 });
        expect(JSON.parse(service.getNativePage(head)!).collection).toEqual(rows);
        expect(JSON.parse(service.getNativePage(simplified.href)!).next_href).toBe(tailNext);
    });
    it('preserves verified deep feed rows when a refreshed head changes query context and adds new rows', async () => {
        const feed = 'https://api-v2.soundcloud.com/stream?limit=24&offset=0&query_urn=old';
        const payload = (offset: number, context = 'old') => {
            const next = new URL(feed);
            next.searchParams.set('offset', String(offset + 24));
            next.searchParams.set('query_urn', context);
            return {
                collection: Array.from({ length: 24 }, (_, i) => ({ uuid: `row-${offset + i}` })),
                next_href: next.href,
            };
        };
        fetcher.mockImplementation(async (raw: string) => payload(Number(new URL(raw).searchParams.get('offset'))));
        await service.preparePage(feed);
        const continuation = new URL(feed);
        continuation.searchParams.set('offset', '192');
        service.observe(continuation.href, JSON.stringify(payload(192)));
        await service.flush();
        const now = Date.now();
        vi.spyOn(Date, 'now').mockReturnValue(now + 61000);
        fetcher.mockImplementation(async (raw: string) => {
            const offset = Number(new URL(raw).searchParams.get('offset'));
            const result = payload(offset, 'new');
            if (!offset) result.collection.unshift({ uuid: 'new-row' });
            return result;
        });
        service.refreshPreparedFeeds();
        await service.flush();
        const result = JSON.parse(service.getNativePage(feed)!);
        expect(result.collection).toHaveLength(217);
        expect(result.collection[0]).toEqual({ uuid: 'new-row' });
        expect(result.collection.at(-1)).toEqual({ uuid: 'row-215' });
        expect(new URL(result.next_href).searchParams.get('offset')).toBe('216');
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        expect(JSON.parse(service.getNativePage(feed)!)).toEqual(result);
    });
    it('does not attach unrelated or ambiguous old tails to a changed feed head', async () => {
        const feed = 'https://api-v2.soundcloud.com/stream?limit=24&offset=0';
        const payload = (offset: number, prefix = 'old') => {
            const next = new URL(feed);
            next.searchParams.set('offset', String(offset + 24));
            return {
                collection: Array.from({ length: 24 }, (_, i) => ({ uuid: `${prefix}-${offset + i}` })),
                next_href: next.href,
            };
        };
        fetcher.mockImplementation(async (raw: string) => payload(Number(new URL(raw).searchParams.get('offset'))));
        await service.preparePage(feed);
        const continuation = new URL(feed);
        continuation.searchParams.set('offset', '192');
        service.observe(continuation.href, JSON.stringify(payload(192)));
        await service.flush();
        const now = Date.now();
        vi.spyOn(Date, 'now').mockReturnValue(now + 61000);
        fetcher.mockImplementation(async (raw: string) =>
            payload(Number(new URL(raw).searchParams.get('offset')), 'different'),
        );
        service.refreshPreparedFeeds();
        await service.flush();
        const result = JSON.parse(service.getNativePage(feed)!);
        expect(result.collection).toHaveLength(192);
        expect(result.collection.every((row: { uuid: string }) => row.uuid.startsWith('different-'))).toBe(true);
        const oldBoundary = new URL(feed);
        oldBoundary.searchParams.set('offset', 'old-SSR-boundary');
        expect(JSON.parse(service.getFeedPageAfter(oldBoundary.href, ['old-200'])!).collection.at(-1)).toEqual({
            uuid: 'old-215',
        });
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        expect(JSON.parse(service.getNativePage(feed)!).collection[0]).toEqual({ uuid: 'different-0' });
        expect(JSON.parse(service.getFeedPageAfter(oldBoundary.href, ['old-200'])!).collection).toHaveLength(15);
    });
    it('keeps deep history when the last three refreshed rows are new but an earlier ordered boundary still matches', async () => {
        const feed = 'https://api-v2.soundcloud.com/stream?limit=24&offset=0';
        const payload = (offset: number) => {
            const next = new URL(feed);
            next.searchParams.set('offset', String(offset + 24));
            return {
                collection: Array.from({ length: 24 }, (_, i) => ({ uuid: `row-${offset + i}` })),
                next_href: next.href,
            };
        };
        fetcher.mockImplementation(async (raw: string) => payload(Number(new URL(raw).searchParams.get('offset'))));
        await service.preparePage(feed);
        service.observe(feed.replace('offset=0', 'offset=192'), JSON.stringify(payload(192)));
        await service.flush();
        const now = Date.now();
        vi.spyOn(Date, 'now').mockReturnValue(now + 61000);
        fetcher.mockImplementation(async (raw: string) => {
            const offset = Number(new URL(raw).searchParams.get('offset'));
            const body = payload(offset);
            if (offset === 168)
                body.collection.splice(
                    -3,
                    3,
                    { uuid: 'new-terminal-a' },
                    { uuid: 'new-terminal-b' },
                    { uuid: 'new-terminal-c' },
                );
            return body;
        });
        service.refreshPreparedFeeds();
        await service.flush();
        const result = JSON.parse(service.getNativePage(feed)!);
        expect(result.collection).toHaveLength(219);
        expect(result.collection.at(-1)).toEqual({ uuid: 'row-215' });
        expect(result.collection.some((row: { uuid: string }) => row.uuid === 'new-terminal-c')).toBe(true);
        expect(new Set(result.collection.map((row: { uuid: string }) => row.uuid)).size).toBe(219);
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        expect(JSON.parse(service.getNativePage(feed)!)).toEqual(result);
    });
    it('rejects a persisted archived feed with a cyclic cursor instead of exposing it to anchor lookups', async () => {
        const feed = 'https://api-v2.soundcloud.com/stream?limit=24&offset=0';
        const rows = Array.from({ length: 3 }, (_, i) => ({ uuid: `archive-${i}` }));
        writeFileSync(
            file,
            JSON.stringify({
                version: 2,
                snapshots: [
                    {
                        firstUrl: feed,
                        updatedAt: Date.now(),
                        complete: true,
                        pages: [
                            { url: feed, text: JSON.stringify({ collection: [{ uuid: 'current' }], next_href: null }) },
                        ],
                        archive: {
                            firstUrl: feed,
                            updatedAt: Date.now(),
                            complete: false,
                            pages: [{ url: feed, text: JSON.stringify({ collection: rows, next_href: feed }) }],
                        },
                    },
                ],
            }),
        );
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        expect(service.getNativePage(feed)).toBeNull();
        expect(service.getFeedPageAfter(feed.replace('offset=0', 'offset=unknown'), ['archive-0'])).toBeNull();
    });
    it('ignores feed gaps, foreign endpoints and cyclic observed next links', async () => {
        const feed = 'https://api-v2.soundcloud.com/stream?limit=24&offset=0';
        const nextUrl = (offset: number) => {
            const url = new URL(feed);
            url.searchParams.set('offset', String(offset));
            return url.href;
        };
        fetcher.mockImplementation(async (raw: string) =>
            page(
                [Number(new URL(raw).searchParams.get('offset'))],
                nextUrl(Number(new URL(raw).searchParams.get('offset')) + 24),
            ),
        );
        await service.preparePage(feed);
        service.observe(nextUrl(216), JSON.stringify(page([216], nextUrl(240))));
        service.observe(nextUrl(192), JSON.stringify(page([192], feed)));
        service.observe(nextUrl(192), JSON.stringify([]));
        service.observe(nextUrl(192).replace('/stream', '/stream/users/99'), JSON.stringify(page([192], null)));
        await service.flush();
        expect(JSON.parse(service.getNativePage(feed)!).collection).toHaveLength(8);
        // A genuine EOF on the exact next page may complete the saved feed.
        service.observe(nextUrl(192), JSON.stringify(page([192])));
        await service.flush();
        expect(JSON.parse(service.getNativePage(feed)!).collection).toHaveLength(9);
        expect(service.hasCompleteForPath('/stream')).toBe(true);
    });
    it('stops after two complete 100-record feed pages without truncating records or continuation', async () => {
        const feed = 'https://api-v2.soundcloud.com/stream/users/42?limit=100&offset=0';
        fetcher.mockImplementation(async (raw: string) => {
            const parsed = new URL(raw);
            const offset = Number(parsed.searchParams.get('offset'));
            parsed.searchParams.set('offset', String(offset + 100));
            return page(
                Array.from({ length: 100 }, (_, i) => offset + i),
                parsed.href,
            );
        });
        const result = JSON.parse((await service.preparePage(feed))!);
        expect(result.collection).toHaveLength(200);
        expect(fetcher).toHaveBeenCalledTimes(2);
        expect(new URL(result.next_href).searchParams.get('offset')).toBe('200');
    });
    it('refreshes feeds after sixty seconds and retains the old prefix on a partial fetch failure', async () => {
        const feed = 'https://api-v2.soundcloud.com/stream?limit=24&offset=0';
        fetcher.mockImplementation(async (raw: string) => {
            const parsed = new URL(raw);
            const offset = Number(parsed.searchParams.get('offset'));
            parsed.searchParams.set('offset', String(offset + 24));
            return page([offset], parsed.href);
        });
        await service.preparePage(feed);
        const old = readFileSync(file, 'utf8');
        const originalTime = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(originalTime + 59000);
        service.getNativePage(feed);
        await service.flush();
        expect(fetcher).toHaveBeenCalledTimes(8);
        clock.mockReturnValue(originalTime + 61000);
        fetcher
            .mockReset()
            .mockResolvedValueOnce(page([999], feed.replace('offset=0', 'offset=24')))
            .mockRejectedValueOnce(new Error('offline'));
        service.getNativePage(feed);
        await service.flush();
        expect(fetcher).toHaveBeenCalledTimes(2);
        expect(readFileSync(file, 'utf8')).toBe(old);
        expect(JSON.parse(service.getNativePage(feed)!).collection[0]).toEqual({ id: 0 });
        expect(service.hasCompleteForPath('/stream')).toBe(false);
    });
    it('still publishes actual feed EOF and supports follower collections', async () => {
        const feed = 'https://api-v2.soundcloud.com/stream?limit=24&offset=0';
        fetcher.mockResolvedValueOnce(page([1]));
        expect(JSON.parse((await service.preparePage(feed))!).next_href).toBeNull();
        expect(service.hasCompleteForPath('/stream')).toBe(true);
        fetcher.mockResolvedValueOnce(page([2]));
        expect(
            JSON.parse(
                (await service.preparePage('https://api-v2.soundcloud.com/users/42/followers?limit=24&offset=0'))!,
            ).collection,
        ).toEqual([{ id: 2 }]);
    });
    it('publishes a bounded followers prefix instead of exhausting 500 requests, and reloads v2 safely', async () => {
        const followers = 'https://api-v2.soundcloud.com/users/42/followers?limit=24&offset=0&app_locale=en';
        const statuses: { phase: string; pages?: number; path?: string }[] = [];
        service.stop();
        service = new NativePageSnapshots({
            filePath: file,
            fetchPage: fetcher,
            onStatus: (status) => statuses.push(status),
        });
        fetcher.mockImplementation(async (raw: string) => {
            const parsed = new URL(raw);
            const offset = Number(parsed.searchParams.get('offset'));
            parsed.searchParams.set('offset', String(offset + 24));
            return page(
                Array.from({ length: 24 }, (_, i) => offset + i),
                parsed.href,
            );
        });
        const result = JSON.parse((await service.preparePage(followers))!);
        expect(fetcher).toHaveBeenCalledTimes(8);
        expect(result.collection).toHaveLength(192);
        expect(new URL(result.next_href).searchParams.get('offset')).toBe('192');
        expect(service.hasCompleteForPath('/users/42/followers')).toBe(false);
        expect(service.hasPreparedForPath('/users/42/followers')).toBe(true);
        expect(statuses.at(-1)).toEqual({ phase: 'complete', pages: 8, path: '/users/42/followers' });
        expect(statuses.slice(0, -1).every((status) => status.path === undefined)).toBe(true);
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        expect(JSON.parse(service.getNativePage(followers)!)).toEqual(result);
        const originalTime = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(originalTime + 61000);
        service.getNativePage(followers);
        await service.flush();
        expect(fetcher).toHaveBeenCalledTimes(8);
        clock.mockReturnValue(originalTime + 301000);
        service.getNativePage(followers);
        await service.flush();
        expect(fetcher).toHaveBeenCalledTimes(16);
    });
    it('refreshes only prepared feeds on a sixty-second tick and obeys throttle and stop', async () => {
        const feed = 'https://api-v2.soundcloud.com/stream?limit=24&offset=0';
        const followers = 'https://api-v2.soundcloud.com/users/42/followers?limit=24&offset=0';
        fetcher.mockImplementation(async (raw: string) => {
            const parsed = new URL(raw);
            if (parsed.pathname.endsWith('/followers')) return page([1]);
            const offset = Number(parsed.searchParams.get('offset'));
            parsed.searchParams.set('offset', String(offset + 24));
            return page([offset], parsed.href);
        });
        await service.preparePage(feed);
        await service.preparePage(followers);
        expect(fetcher).toHaveBeenCalledTimes(9);
        const originalTime = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(originalTime + 61000);
        service.refreshPreparedFeeds();
        await service.flush();
        expect(fetcher).toHaveBeenCalledTimes(17);
        expect(fetcher.mock.calls.slice(9).every(([raw]) => new URL(raw).pathname === '/stream')).toBe(true);
        clock.mockReturnValue(originalTime + 91000);
        service.refreshPreparedFeeds();
        await service.flush();
        expect(fetcher).toHaveBeenCalledTimes(17);
        clock.mockReturnValue(originalTime + 152000);
        service.stop();
        service.refreshPreparedFeeds();
        await service.flush();
        expect(fetcher).toHaveBeenCalledTimes(17);
    });
    function feedAnchorsFixture(duplicate = false) {
        const feed = 'https://api-v2.soundcloud.com/stream?limit=24&offset=0&app_locale=en&query_urn=old';
        const rows = Array.from({ length: 80 }, (_, i) => ({ uuid: `fixture-${i}`, kind: 'fixture', value: i }));
        if (duplicate) rows[20].uuid = rows[9].uuid;
        const pages = Array.from({ length: 8 }, (_, i) => {
            const url = new URL(feed);
            url.searchParams.set('offset', String(i * 24));
            const next = new URL(feed);
            next.searchParams.set('offset', String((i + 1) * 24));
            return {
                url: url.href,
                text: JSON.stringify({
                    collection: rows.slice(i * 10, i * 10 + 10),
                    next_href: next.href,
                    metadata: { original: true },
                }),
            };
        });
        writeFileSync(
            file,
            JSON.stringify({
                version: 2,
                snapshots: [{ firstUrl: feed, updatedAt: Date.now(), pages, complete: false }],
            }),
        );
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        const native = new URL(feed);
        native.searchParams.set('offset', 'arbitrary-SSR-boundary');
        native.searchParams.set('query_urn', 'new');
        return { feed, native, rows, pages };
    }
    it('uses the last exact native UUID anchor to serve a saved feed suffix with the real continuation', () => {
        const { native, rows, pages } = feedAnchorsFixture();
        const result = JSON.parse(
            service.getFeedPageAfter(
                native.href,
                rows.slice(0, 10).map((row) => row.uuid),
            )!,
        );
        expect(result.collection).toEqual(rows.slice(10));
        expect(result.next_href).toBe(JSON.parse(pages[7].text).next_href);
        expect(result.metadata).toEqual({ original: true });
        expect(fetcher).not.toHaveBeenCalled();
        const first = new URL(native);
        first.searchParams.set('offset', '0');
        expect(JSON.parse(service.getNativePage(first.href)!).collection).toEqual(rows);
    });
    it('refuses unknown, duplicate, exhausted and over-bound feed anchors or other representations', () => {
        const { native, rows } = feedAnchorsFixture();
        expect(service.getFeedPageAfter(native.href, ['unknown'])).toBeNull();
        expect(service.getFeedPageAfter(native.href, [rows[79].uuid])).toBeNull();
        expect(service.getFeedPageAfter(native.href, Array(20001).fill('fixture-9'))).toBeNull();
        expect(service.getFeedPageAfter(native.href, ['x'.repeat(257)])).toBeNull();
        native.searchParams.set('app_locale', 'ru');
        expect(service.getFeedPageAfter(native.href, ['fixture-9'])).toBeNull();
        const duplicate = feedAnchorsFixture(true);
        expect(service.getFeedPageAfter(duplicate.native.href, ['fixture-9'])).toBeNull();
        service.stop();
        expect(service.getFeedPageAfter(duplicate.native.href, ['fixture-8'])).toBeNull();
    });
    it('drops query_urn only when queueing a new feed context', async () => {
        fetcher.mockResolvedValue(page([1]));
        service.queuePage('https://api-v2.soundcloud.com/stream?limit=24&offset=SSR&query_urn=old&app_locale=en');
        await service.flush();
        const actual = new URL(fetcher.mock.calls[0][0]);
        expect(actual.searchParams.has('query_urn')).toBe(false);
        expect(actual.searchParams.get('offset')).toBe('0');
        service.queuePage('https://api-v2.soundcloud.com/users/42/tracks?limit=24&offset=SSR&query_urn=preserve');
        await service.flush();
        expect(new URL(fetcher.mock.calls[1][0]).searchParams.get('query_urn')).toBe('preserve');
    });
    it('rejects malformed or partial persisted files', () => {
        writeFileSync(
            file,
            JSON.stringify({
                version: 1,
                snapshots: [
                    {
                        firstUrl: first,
                        updatedAt: Date.now(),
                        pages: [{ url: first, text: JSON.stringify(page([1], second)) }],
                    },
                ],
            }),
        );
        service.stop();
        service = new NativePageSnapshots({ filePath: file, fetchPage: fetcher });
        expect(service.getPage(first)).toBeNull();
    });
});
