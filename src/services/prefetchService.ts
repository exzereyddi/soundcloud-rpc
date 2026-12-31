import type { PrefetchToken } from './cacheService';
import type { TrackInfo } from '../types';

export type TranscodingKind = 'progressive' | 'hls';

/** One track link collected from a list on the SoundCloud page. */
export interface TrackListItem {
    path: string;
    id?: string;
}

/** Narrow slice of CacheService the prefetcher needs — keeps tests free of electron. */
export interface PrefetchCache {
    getClientId(): string;
    getLastMediaKind(): TranscodingKind | null;
    isTrackCached(urn: string): boolean;
    hasCacheRoom(): boolean;
    prefetchAudio(urn: string, kind: TranscodingKind, mediaUrl: string, token?: PrefetchToken): Promise<boolean>;
}

export interface PrefetchServiceDeps {
    store: { get(key: string, defaultValue?: unknown): unknown };
    cache: PrefetchCache;
    fetchJson(url: string): Promise<unknown>;
    evalPage(script: string): Promise<unknown>;
    isValidTrackPath(path: string): boolean;
}

/** Tracks shorter than this never trigger a prefetch — not worth the bandwidth. */
export const MIN_PREFETCH_TRACK_MS = 60_000;
/** Start the prefetch this long after the track starts … */
export const PREFETCH_AFTER_START_MS = 25_000;
/** … or once this share of the track has played — whichever comes first. */
export const PREFETCH_RATIO = 0.7;
/** Cooldown before a retryable prefetch failure is attempted again. */
export const PREFETCH_RETRY_MS = 20_000;
/** Total attempts per track before the prefetcher gives up. */
export const MAX_PREFETCH_ATTEMPTS = 3;

const TICK_INTERVAL_MS = 1000;

interface ActiveJob {
    token: PrefetchToken;
    targetPath: string;
}

/** Parses "MM:SS" / "H:MM:SS" (optionally negative) into milliseconds. */
export function parseTimeToMs(time: string): number {
    if (!time) return 0;
    const isNegative = time.trim().startsWith('-');
    const raw = isNegative ? time.trim().slice(1) : time.trim();
    const parts = raw.split(':').map((p) => Number(p));
    let seconds = 0;
    for (const part of parts) {
        seconds = seconds * 60 + (isNaN(part) ? 0 : part);
    }
    const ms = seconds * 1000;
    return isNegative ? -ms : ms;
}

/**
 * Prefetch trigger: once ≥70% of the track has played OR 25s have passed since
 * the start — whichever comes first — and the track is at least 60s long.
 */
export function shouldPrefetch(elapsedMs: number, durationMs: number): boolean {
    if (!Number.isFinite(durationMs) || durationMs < MIN_PREFETCH_TRACK_MS) return false;
    if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return false;
    const triggerAt = Math.min(durationMs * PREFETCH_RATIO, PREFETCH_AFTER_START_MS);
    return elapsedMs >= triggerAt;
}

/** Next track of the list the current one sits in (first occurrence wins, duplicates dropped). */
export function pickNextTrack(
    items: readonly TrackListItem[] | null | undefined,
    currentPath: string,
    direction: 'up' | 'down' = 'down',
): TrackListItem | null {
    if (!Array.isArray(items) || !currentPath) return null;
    const seen = new Set<string>();
    const unique: TrackListItem[] = [];
    for (const item of items) {
        if (!item || typeof item !== 'object' || typeof item.path !== 'string' || !item.path) continue;
        if (seen.has(item.path)) continue;
        seen.add(item.path);
        unique.push(item);
    }
    const index = unique.findIndex((item) => item.path === currentPath);
    const next = index + (direction === 'up' ? -1 : 1);
    if (index < 0 || next < 0 || next >= unique.length) return null;
    return unique[next];
}

/**
 * Picks the transcoding to prefetch. The player's own protocol (as seen on its
 * media requests) wins when available; otherwise HLS fMP4 first (what the web
 * player uses), then progressive, then any remaining HLS — the ABR/master
 * playlist presets are the last resort because they are not plain media lists.
 */
export function pickTranscoding(
    raw: unknown,
    preferred: TranscodingKind | null = null,
): { url: string; kind: TranscodingKind } | null {
    if (!raw || !Array.isArray(raw)) return null;
    interface Candidate {
        url: string;
        kind: TranscodingKind;
        mime: string;
    }
    const candidates: Candidate[] = [];
    for (const entry of raw as any[]) {
        if (!entry || typeof entry !== 'object') continue;
        const format = entry.format && typeof entry.format === 'object' ? entry.format : null;
        const protocol = String(format?.protocol ?? entry.protocol ?? '').toLowerCase();
        const mime = String(format?.mime_type ?? entry.mimeType ?? '').toLowerCase();
        const url = typeof entry.url === 'string' ? entry.url : '';
        if (protocol !== 'progressive' && protocol !== 'hls') continue;
        if (!url.startsWith('https://')) continue;
        try {
            const parsed = new URL(url);
            if (parsed.hostname !== 'soundcloud.com' && !parsed.hostname.endsWith('.soundcloud.com')) continue;
            if (!parsed.pathname.includes('/media/')) continue;
        } catch {
            continue;
        }
        candidates.push({ url, kind: protocol, mime });
    }
    if (!candidates.length) return null;
    const progressive = candidates.filter((c) => c.kind === 'progressive');
    const hlsMp4 = candidates.filter((c) => c.kind === 'hls' && c.mime.includes('audio/mp4'));
    const hlsOther = candidates.filter((c) => c.kind === 'hls');
    const groups = preferred === 'progressive' ? [progressive, hlsMp4, hlsOther] : [hlsMp4, progressive, hlsOther];
    for (const group of groups) {
        if (group.length) return { url: group[0].url, kind: group[0].kind };
    }
    return null;
}

/** SoundCloud track permalink of an absolute url, or null. */
export function trackPathname(url: string): string | null {
    if (!url) return null;
    try {
        const pathname = new URL(url).pathname.replace(/\/+$/, '');
        return pathname.length > 1 ? pathname : null;
    } catch {
        return null;
    }
}

/** Adds client_id to a media url that does not carry one yet. */
export function withClientId(url: string, clientId: string): string {
    if (!clientId || url.includes('client_id=')) return url;
    return `${url}${url.includes('?') ? '&' : '?'}client_id=${encodeURIComponent(clientId)}`;
}

/**
 * Page-side collector: every track link of the list that contains the current
 * track (scoped to its ol/ul so sidebars do not interleave), as {path, id}.
 * Dumb on purpose — all decisions stay in main where they are testable.
 */
export function buildTrackListScript(currentPath: string): string {
    return `
(function (current) {
    var SEL = 'a.soundTitle__title, a.playableTile__heading, a.audibleTile__heading';
    var all = Array.prototype.slice.call(document.querySelectorAll(SEL));
    var scope = null;
    for (var i = 0; i < all.length; i++) {
        var href = all[i].getAttribute('href') || '';
        try {
            if (new URL(href, location.href).pathname === current) {
                scope = all[i].closest('ol, ul');
                break;
            }
        } catch (e) {}
    }
    var list = scope ? Array.prototype.slice.call(scope.querySelectorAll(SEL)) : all;
    var seen = Object.create(null);
    var out = [];
    for (var j = 0; j < list.length; j++) {
        var rawHref = list[j].getAttribute('href');
        if (!rawHref) continue;
        var path;
        try {
            path = new URL(rawHref, location.href).pathname;
        } catch (e) {
            continue;
        }
        if (!/^\\/[^/?#]+\\/[^/?#]+$/.test(path)) continue;
        if (seen[path]) continue;
        seen[path] = 1;
        var id = '';
        var host = list[j].closest('[data-sound-id]');
        if (host) id = host.getAttribute('data-sound-id') || '';
        out.push({ path: path, id: id });
    }
    return out;
})(${JSON.stringify(currentPath)})`;
}

/** Urn of a track object from api-v2; anything that is not a track is rejected. */
function trackUrn(track: unknown): string | null {
    if (!track || typeof track !== 'object') return null;
    const urn = (track as { urn?: unknown }).urn;
    if (typeof urn === 'string') return /^soundcloud:tracks:\d+$/.test(urn) ? urn : null;
    return null;
}

/**
 * Background prefetch of the next track of the current list into the audio
 * cache. Timing runs on a 1s tick with elapsed interpolated between track
 * updates (the monitor only pushes events on play/pause/seek/track change);
 * at most one download runs at a time and a track switch cancels a stale one.
 */
export class PrefetchService {
    private currentPath: string | null = null;
    private durationMs = 0;
    private anchorElapsedMs = 0;
    private anchorAt = 0;
    private anchorPlaying = false;
    private attempted = false;
    private attempts = 0;
    private cooldownUntil = 0;
    private running = false;
    private job: ActiveJob | null = null;
    private timer: ReturnType<typeof setInterval> | null = null;

    private directionRevision = 0;

    onDirectionChanged(): void {
        this.directionRevision++;
        if (this.job) this.job.token.cancelled = true;
        this.attempted = false;
        this.attempts = 0;
        this.cooldownUntil = 0;
    }

    constructor(private deps: PrefetchServiceDeps) {
        this.timer = setInterval(() => this.tick(), TICK_INTERVAL_MS);
        this.timer.unref?.();
    }

    /** Clears the tick and cancels any download still in flight (app quit). */
    stop(): void {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
        if (this.job) this.job.token.cancelled = true;
    }

    /** Feed every track update here; it re-anchors progress and resets per-track state on a switch. */
    onTrackUpdate(info: TrackInfo): void {
        try {
            const path = trackPathname(info.url);
            if (path !== this.currentPath) {
                this.currentPath = path;
                this.attempted = false;
                this.attempts = 0;
                this.cooldownUntil = 0;
                // an in-flight download only survives when it targets the track we just switched to
                this.cancelStaleJob();
            }
            this.anchorElapsedMs = parseTimeToMs(info.elapsed);
            this.anchorAt = Date.now();
            this.anchorPlaying = !!info.isPlaying && !!path;
            this.durationMs = parseTimeToMs(info.duration);
        } catch {}
    }

    private tick(): void {
        try {
            if (!this.enabled()) {
                this.cancelStaleJob();
                return;
            }
            if (this.running || this.attempted || !this.currentPath) return;
            if (Date.now() < this.cooldownUntil) return;
            if (!this.anchorPlaying) return;
            if (!shouldPrefetch(this.elapsedNow(), this.durationMs)) return;
            void this.run();
        } catch {}
    }

    /** Prefetch settings: the toggle itself plus audio caching (playback reads the same cache). */
    private enabled(): boolean {
        return (
            this.deps.store.get('prefetchNextEnabled', true) !== false &&
            this.deps.store.get('cacheAudioEnabled', true) !== false
        );
    }

    /** Progress between events: the monitor does not push per-second updates, so advance linearly. */
    private elapsedNow(): number {
        const advanced = this.anchorPlaying ? Math.max(0, Date.now() - this.anchorAt) : 0;
        return this.anchorElapsedMs + advanced;
    }

    /** Cancels the running download unless it is caching the track we are on now. */
    private cancelStaleJob(): void {
        if (this.job && this.job.targetPath !== this.currentPath) {
            this.job.token.cancelled = true;
        }
    }

    /** Schedules a retry after a transient failure (no-op once the track changed). */
    private retryLater(runKey: string | null): void {
        if (runKey !== this.currentPath) return;
        if (this.attempts >= MAX_PREFETCH_ATTEMPTS) return;
        this.attempted = false;
        this.cooldownUntil = Date.now() + PREFETCH_RETRY_MS;
    }

    private async run(): Promise<void> {
        const runKey = this.currentPath;
        const revision = this.directionRevision;
        if (!runKey) return;
        this.running = true;
        this.attempted = true;
        this.attempts += 1;
        try {
            if (!this.deps.cache.hasCacheRoom()) {
                return;
            }
            let items: unknown;
            try {
                items = await this.deps.evalPage(buildTrackListScript(runKey));
            } catch {
                this.retryLater(runKey);
                return;
            }
            if (runKey !== this.currentPath || revision !== this.directionRevision) return;
            const next = pickNextTrack(
                Array.isArray(items) ? items : null,
                runKey,
                this.deps.store.get('playbackDirection', 'down') === 'up' ? 'up' : 'down',
            );
            if (!next) {
                return;
            }
            if (!this.deps.isValidTrackPath(next.path)) {
                return;
            }
            const clientId = this.deps.cache.getClientId();
            if (!clientId) {
                this.retryLater(runKey);
                return;
            }
            const urnFromId = next.id && /^\d+$/.test(next.id) ? `soundcloud:tracks:${next.id}` : null;
            if (urnFromId && this.deps.cache.isTrackCached(urnFromId)) {
                return;
            }
            const trackUrl = urnFromId
                ? `https://api-v2.soundcloud.com/tracks/${next.id}?client_id=${encodeURIComponent(clientId)}`
                : `https://api-v2.soundcloud.com/resolve?url=${encodeURIComponent(
                      `https://soundcloud.com${next.path}`,
                  )}&client_id=${encodeURIComponent(clientId)}`;
            let track: any;
            try {
                track = await this.deps.fetchJson(trackUrl);
            } catch {
                this.retryLater(runKey);
                return;
            }
            if (runKey !== this.currentPath || revision !== this.directionRevision) return;
            const urn = trackUrn(track);
            if (!urn) {
                return;
            }
            if (this.deps.cache.isTrackCached(urn)) {
                return;
            }
            const transcoding = pickTranscoding(track?.media?.transcodings, this.deps.cache.getLastMediaKind());
            if (!transcoding) {
                return;
            }
            const token: PrefetchToken = { cancelled: false };
            this.job = { token, targetPath: next.path };
            const stored = await this.deps.cache.prefetchAudio(
                urn,
                transcoding.kind,
                withClientId(transcoding.url, clientId),
                token,
            );
            if (!stored && !token.cancelled) {
                this.retryLater(runKey);
            }
        } catch {
            this.retryLater(runKey);
        } finally {
            this.running = false;
            this.job = null;
        }
    }
}
