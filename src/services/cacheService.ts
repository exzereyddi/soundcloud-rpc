import { app, net, protocol, type Session } from 'electron';
import * as crypto from 'crypto';
import { Readable } from 'stream';
import * as fs from 'fs';
import * as https from 'https';
import * as path from 'path';

// Custom scheme must be registered before the app is ready
protocol.registerSchemesAsPrivileged([
    {
        scheme: 'sc-cache',
        privileges: {
            standard: true,
            secure: true,
            supportFetchAPI: true,
            stream: true,
            corsEnabled: true,
        },
    },
]);

interface AudioEntry {
    file: string;
    bytes: number;
    savedAt: number;
    lastUsed?: number;
}

interface PlayedEntry {
    first: number;
    last: number;
    plays: number;
}

interface PlayedUrlEntry {
    last: number;
}

interface Stats {
    mediaSeen: number;
    artSeen: number;
    artRedirected: number;
    audioRedirected: number;
    artFetched: number;
    audioFetched: number;
    hlsSeen: number;
    hlsFetched: number;
    hlsRedirected: number;
    apiSeen: number;
    apiRedirected: number;
    apiFetched: number;
    errors: string[];
}

interface HlsEntry {
    file: string;
    savedAt: number;
    lastUsed?: number;
}

/** One cached artwork file, keyed by sha256(url) in the art index. */
interface ArtEntry {
    file: string;
    bytes: number;
    savedAt: number;
    lastUsed: number;
}

/** One cached track as shown on the offline page. */
export interface OfflineTrack {
    urn: string;
    kind: 'audio' | 'hls';
    url: string;
    savedAt: number;
}

/**
 * Cooperative cancellation for background prefetch downloads.
 * Playback-triggered fetches never pass a token, so their behaviour is unchanged.
 */
export interface PrefetchToken {
    cancelled: boolean;
}

/** Paths that never represent a playable track (permalink second segment). */
const NON_TRACK_SEGMENTS = new Set([
    'sets',
    'likes',
    'tracks',
    'albums',
    'reposts',
    'following',
    'followers',
    'popular-tracks',
    'spotlight',
    'stations',
    'comments',
    'you',
    'discover',
    'stream',
    'search',
    'upload',
    'messages',
    'charts',
]);

/** Max remembered played-track URLs, oldest are dropped. */
const MAX_PLAYED_URLS = 4000;

/** Default upper bound for the whole media cache. */
const DEFAULT_CACHE_MAX_MB = 2048;

/** Freshly cached files are never evicted within this window. */
const EVICT_GRACE_MS = 10 * 60 * 1000;

/** Thrown inside a download when its prefetch token gets cancelled (never logged as an error). */
const PREFETCH_CANCELLED = 'prefetch cancelled';

/** Files whose permalink path looks like a SoundCloud track page. */
export function trackPermalinkPath(url: string): string | null {
    try {
        const u = new URL(url);
        if (u.hostname !== 'soundcloud.com' && !u.hostname.endsWith('.soundcloud.com')) return null;
        const segments = u.pathname.split('/').filter(Boolean);
        if (segments.length !== 2) return null;
        if (NON_TRACK_SEGMENTS.has(segments[0].toLowerCase())) return null;
        if (NON_TRACK_SEGMENTS.has(segments[1].toLowerCase())) return null;
        return `/${segments[0]}/${segments[1]}`;
    } catch {
        return null;
    }
}

/** Stable cache key for an api-v2 GET: path + sorted query minus volatile params. */
export function apiCacheKey(u: URL, dropParams: ReadonlySet<string> = API_DROP_PARAMS): string {
    const params: string[] = [];
    u.searchParams.forEach((value, key) => {
        if (!dropParams.has(key)) params.push(`${key}=${value}`);
    });
    params.sort();
    return `${u.pathname}?${params.join('&')}`;
}

/** Folder name used for a track's HLS cache. */
export function hlsFolderName(urn: string): string {
    return 'h_' + urn.replace(/[^A-Za-z0-9._-]/g, '_');
}

/** sha256 hex digest of an artwork URL — the stable cache key. */
export function artHash(url: string): string {
    return crypto.createHash('sha256').update(url).digest('hex');
}

/** File extension for a cached artwork, taken from the URL pathname (safe subset only). */
export function artExt(url: string): string {
    let ext = '';
    try {
        ext = path.extname(new URL(url).pathname);
    } catch {
        ext = '';
    }
    return /^\.[A-Za-z0-9]{1,12}$/.test(ext) ? ext : '.jpg';
}

/**
 * Sharded location inside art/: `<2 hex chars>/<full sha256><ext>`.
 * The hash keeps names free of URL-unsafe characters and collision-proof,
 * the two-char shard folder keeps directories from growing unbounded.
 */
export function artRelPath(url: string): string {
    const hash = artHash(url);
    return `${hash.slice(0, 2)}/${hash}${artExt(url)}`;
}

/** Flat pre-sharding file name older versions used: `<sha256><ext>`. */
export function legacyArtRelPath(url: string): string {
    return artHash(url) + artExt(url);
}

/**
 * Atomic artwork write: bytes land in a `.tmp` next to the target and are
 * renamed into place, so readers never observe a half-written image.
 */
export function writeArtAtomic(artDir: string, rel: string, buffer: Buffer): string {
    const abs = path.join(artDir, rel);
    const dir = path.dirname(abs);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = abs + '.tmp';
    fs.writeFileSync(tmp, buffer);
    fs.renameSync(tmp, abs);
    return abs;
}

/** api-v2 GET endpoints that are safe to pre-save (list pages, not personal/live data). */
const API_CACHE_PATH_RE: RegExp[] = [
    /^\/users\/\d+\/likes/,
    /^\/users\/\d+\/track_likes/,
    /^\/me\/track_likes\/ids/,
    /^\/users\/\d+\/(tracks|playlists|playlists_without_albums|albums|reposts|track_and_playlist_reposts|popular-tracks|comments|followings)/,
    /^\/stream/,
    /^\/tracks\/\d+\/related/,
];

/**
 * Query params that must not take part in the cache key.
 * request_uuid/consent_state/amplitude_session_id are unique PER REQUEST or per
 * session — with them in the key every fetch was a brand-new cache entry and
 * redirects could never hit (apiRedirected was always 0).
 */
const API_DROP_PARAMS = new Set([
    'client_id',
    'app_version',
    'app_version_immutable',
    'umg_country',
    'schedule',
    'request_uuid',
    'session_uuid',
    'amplitude_session_id',
    'consent_state',
    'device_id',
    'timestamp',
    'cb',
    'rand',
    'rnd',
    'cachebuster',
    '_',
]);

/**
 * Persistent on-disk cache for SoundCloud streams and artwork.
 * - Audio: keyed by track URN, captured from api-v2 media requests (progressive streams)
 * - Artwork/avatars: keyed by hashed URL
 * Everything lives in <userData>/cache so in portable mode it sits next to the exe.
 */
export class CacheService {
    private baseDir: string;
    private audioDir: string;
    private artDir: string;
    private apiDir: string;
    private hlsDir: string;
    private audioIndexFile: string;
    private apiIndexFile: string;
    private hlsIndexFile: string;
    private artIndexFile: string;
    private playedFile: string;
    private audioIndex = new Map<string, AudioEntry>();
    private apiIndex = new Map<string, string>();
    private hlsIndex = new Map<string, HlsEntry>();
    private artIndex = new Map<string, ArtEntry>();
    private pendingApi = new Set<string>();
    private pendingHls = new Set<string>();
    private pendingAudio = new Set<string>();
    private pendingArt = new Set<string>();
    private played: Record<string, PlayedEntry> = {};
    private playedUrls: Record<string, PlayedUrlEntry> = {};
    private playedUrlsFile: string;
    private playedUrlsSaveTimer: ReturnType<typeof setTimeout> | null = null;
    private playedSaveTimer: ReturnType<typeof setTimeout> | null = null;
    private artSaveTimer: ReturnType<typeof setTimeout> | null = null;
    private lastPlayedUrn: string | null = null;
    /** Protocol of the media stream the player asked for last — a prefetch should match it. */
    private lastMediaKind: 'progressive' | 'hls' | null = null;
    private evictTimer: ReturnType<typeof setTimeout> | null = null;
    private stats: Stats = {
        mediaSeen: 0,
        artSeen: 0,
        artRedirected: 0,
        audioRedirected: 0,
        artFetched: 0,
        audioFetched: 0,
        hlsSeen: 0,
        hlsFetched: 0,
        hlsRedirected: 0,
        apiSeen: 0,
        apiRedirected: 0,
        apiFetched: 0,
        errors: [],
    };
    private statsFile: string;
    private statsDirty = false;
    private statsTimer: ReturnType<typeof setInterval> | null = null;

    constructor(private store: any) {
        this.baseDir = path.join(app.getPath('userData'), 'cache');
        this.audioDir = path.join(this.baseDir, 'audio');
        this.artDir = path.join(this.baseDir, 'art');
        this.apiDir = path.join(this.baseDir, 'api');
        this.hlsDir = path.join(this.baseDir, 'hls');
        this.audioIndexFile = path.join(this.baseDir, 'audio-index.json');
        this.apiIndexFile = path.join(this.baseDir, 'api-index.json');
        this.hlsIndexFile = path.join(this.baseDir, 'hls-index.json');
        this.artIndexFile = path.join(this.baseDir, 'art-index.json');
        this.playedFile = path.join(this.baseDir, 'played.json');
        this.playedUrlsFile = path.join(this.baseDir, 'played-urls.json');
        this.statsFile = path.join(this.baseDir, 'stats.json');
        try {
            mkdirRecursive(this.audioDir);
            mkdirRecursive(this.artDir);
            mkdirRecursive(this.apiDir);
            mkdirRecursive(this.hlsDir);
            this.loadAudioIndex();
            this.loadApiIndex();
            this.loadHlsIndex();
            this.loadArtIndex();
            this.repairBrokenHlsCaches();
            this.enforceLimit();
            this.loadPlayed();
            this.loadPlayedUrls();
            this.writeStats();
            this.statsTimer = setInterval(() => {
                if (this.statsDirty) {
                    this.statsDirty = false;
                    this.writeStats();
                }
            }, 10000);
            this.statsTimer.unref?.();
        } catch (error) {
            console.error('[cache] failed to initialize directories:', error);
        }
    }

    private loadApiIndex() {
        try {
            if (fs.existsSync(this.apiIndexFile)) {
                this.apiIndex = new Map(Object.entries(JSON.parse(fs.readFileSync(this.apiIndexFile, 'utf-8'))));
            }
        } catch (error) {
            console.error('[cache] failed to load api index:', error);
        }
    }

    private saveApiIndex() {
        try {
            fs.writeFileSync(this.apiIndexFile, JSON.stringify(Object.fromEntries(this.apiIndex), null, 1));
        } catch (error) {
            console.error('[cache] failed to save api index:', error);
        }
    }

    private loadHlsIndex() {
        try {
            if (fs.existsSync(this.hlsIndexFile)) {
                this.hlsIndex = new Map(Object.entries(JSON.parse(fs.readFileSync(this.hlsIndexFile, 'utf-8'))));
            }
        } catch (error) {
            console.error('[cache] failed to load hls index:', error);
        }
    }

    private saveHlsIndex() {
        try {
            fs.writeFileSync(this.hlsIndexFile, JSON.stringify(Object.fromEntries(this.hlsIndex), null, 1));
        } catch (error) {
            console.error('[cache] failed to save hls index:', error);
        }
    }

    /** Tolerant load: corrupt or foreign art-index.json must never break startup. */
    private loadArtIndex() {
        try {
            if (fs.existsSync(this.artIndexFile)) {
                const raw = JSON.parse(fs.readFileSync(this.artIndexFile, 'utf-8'));
                if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                    const entries: Array<[string, ArtEntry]> = [];
                    for (const [key, value] of Object.entries(raw)) {
                        const v = value as Partial<ArtEntry>;
                        if (!/^[0-9a-f]{64}$/.test(key) || !v || typeof v !== 'object' || typeof v.file !== 'string') {
                            continue;
                        }
                        const savedAt = typeof v.savedAt === 'number' ? v.savedAt : 0;
                        entries.push([
                            key,
                            {
                                file: v.file,
                                bytes: typeof v.bytes === 'number' ? v.bytes : 0,
                                savedAt,
                                lastUsed: typeof v.lastUsed === 'number' ? v.lastUsed : savedAt,
                            },
                        ]);
                    }
                    this.artIndex = new Map(entries);
                }
            }
        } catch (error) {
            console.error('[cache] failed to load art index:', error);
            this.artIndex = new Map();
        }
    }

    private saveArtIndex() {
        try {
            fs.writeFileSync(this.artIndexFile, JSON.stringify(Object.fromEntries(this.artIndex), null, 1));
        } catch (error) {
            console.error('[cache] failed to save art index:', error);
        }
    }

    /** Artwork reads only touch memory; the JSON write lands a moment later. */
    private scheduleArtIndexSave() {
        if (this.artSaveTimer) clearTimeout(this.artSaveTimer);
        this.artSaveTimer = setTimeout(() => {
            this.artSaveTimer = null;
            this.saveArtIndex();
        }, 5000);
    }

    /** Records/refreshes an index entry for a resolved artwork file (no disk I/O besides one stat). */
    private touchArt(hash: string, rel: string, abs: string): void {
        const entry = this.artIndex.get(hash);
        const now = Date.now();
        if (entry) {
            entry.lastUsed = now;
        } else {
            let bytes = 0;
            try {
                bytes = fs.statSync(abs).size;
            } catch {
                // stat is best-effort; bytes are only diagnostics
            }
            this.artIndex.set(hash, { file: rel, bytes, savedAt: now, lastUsed: now });
        }
        this.scheduleArtIndexSave();
    }

    /** Old cached playlists kept original signed URLs inside #EXT-X-MAP -> unplayable. Drop them. */
    private repairBrokenHlsCaches(): void {
        let changed = false;
        for (const [urn] of [...this.hlsIndex]) {
            const folder = hlsFolderName(urn);
            const playlistPath = path.join(this.hlsDir, folder, 'playlist.m3u8');
            try {
                if (
                    fs.existsSync(playlistPath) &&
                    fs.readFileSync(playlistPath, 'utf-8').includes('playback.media-streaming')
                ) {
                    fs.rmSync(path.join(this.hlsDir, folder), { recursive: true, force: true });
                    this.hlsIndex.delete(urn);
                    changed = true;
                    console.log(`[cache] dropped broken hls cache: ${urn}`);
                }
            } catch {
                // leave entry alone if unreadable
            }
        }
        if (changed) this.saveHlsIndex();
    }

    private logError(message: string) {
        const line = `${new Date().toISOString()} ${message}`;
        console.warn('[cache]', line);
        if (this.stats.errors.length > 40) this.stats.errors.shift();
        this.stats.errors.push(line);
        this.statsDirty = true;
    }

    private writeStats() {
        try {
            fs.writeFileSync(this.statsFile, JSON.stringify(this.stats, null, 1));
        } catch {
            // stats are diagnostics only
        }
    }

    private loadAudioIndex() {
        try {
            if (fs.existsSync(this.audioIndexFile)) {
                const raw = JSON.parse(fs.readFileSync(this.audioIndexFile, 'utf-8'));
                this.audioIndex = new Map(Object.entries(raw));
            }
        } catch (error) {
            console.error('[cache] failed to load audio index:', error);
        }
    }

    private saveAudioIndex() {
        try {
            fs.writeFileSync(this.audioIndexFile, JSON.stringify(Object.fromEntries(this.audioIndex), null, 1));
        } catch (error) {
            console.error('[cache] failed to save audio index:', error);
        }
    }

    private loadPlayed() {
        try {
            if (fs.existsSync(this.playedFile)) {
                this.played = JSON.parse(fs.readFileSync(this.playedFile, 'utf-8'));
            }
        } catch (error) {
            console.error('[cache] failed to load played set:', error);
        }
    }

    private flushPlayed() {
        try {
            fs.writeFileSync(this.playedFile, JSON.stringify(this.played, null, 1));
        } catch (error) {
            console.error('[cache] failed to save played set:', error);
        }
    }

    private loadPlayedUrls() {
        try {
            if (fs.existsSync(this.playedUrlsFile)) {
                this.playedUrls = JSON.parse(fs.readFileSync(this.playedUrlsFile, 'utf-8'));
            }
        } catch (error) {
            console.error('[cache] failed to load played urls:', error);
            this.playedUrls = {};
        }
    }

    private flushPlayedUrls() {
        try {
            fs.writeFileSync(this.playedUrlsFile, JSON.stringify(this.playedUrls, null, 1));
        } catch (error) {
            console.error('[cache] failed to save played urls:', error);
        }
    }

    /** Serves cached files with Range support so seeking keeps working. */
    registerProtocol() {
        protocol.handle('sc-cache', async (request) => {
            try {
                const u = new URL(request.url);
                const host = u.host;
                const id = decodeURIComponent(u.pathname).replace(/^\/+/, '');
                if (host === 'hls') {
                    // id is "folder/file" and may contain slashes
                    if (!id || !/^[A-Za-z0-9._\-/]+$/.test(id) || id.includes('..')) {
                        return new Response(null, { status: 400 });
                    }
                    const hlsPath = path.normalize(path.join(this.hlsDir, id));
                    if (!hlsPath.startsWith(this.hlsDir) || !fs.existsSync(hlsPath) || !fs.statSync(hlsPath).isFile()) {
                        return new Response(null, { status: 404 });
                    }
                    const stat = fs.statSync(hlsPath);
                    const type = hlsPath.endsWith('.m3u8')
                        ? 'application/vnd.apple.mpegurl'
                        : hlsPath.endsWith('.ts')
                          ? 'video/mp2t'
                          : hlsPath.endsWith('.mp4')
                            ? 'video/mp4'
                            : 'audio/aac';
                    const rangeHeader = request.headers.get('range');
                    if (rangeHeader) {
                        const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
                        let start = match?.[1] ? parseInt(match[1], 10) : 0;
                        let end = match?.[2] ? parseInt(match[2], 10) : stat.size - 1;
                        if (isNaN(start) || start < 0) start = 0;
                        if (isNaN(end) || end >= stat.size) end = stat.size - 1;
                        if (start > end) return new Response(null, { status: 416 });
                        const stream = fs.createReadStream(hlsPath, { start, end });
                        return new Response(Readable.toWeb(stream) as any, {
                            status: 206,
                            headers: {
                                'Content-Type': type,
                                'Content-Length': String(end - start + 1),
                                'Content-Range': `bytes ${start}-${end}/${stat.size}`,
                                'Accept-Ranges': 'bytes',
                                'Access-Control-Allow-Origin': '*',
                            },
                        });
                    }
                    const stream = fs.createReadStream(hlsPath);
                    return new Response(Readable.toWeb(stream) as any, {
                        headers: {
                            'Content-Type': type,
                            'Content-Length': String(stat.size),
                            'Accept-Ranges': 'bytes',
                            'Access-Control-Allow-Origin': '*',
                        },
                    });
                }
                // art ids are sharded ("ab/<hash><ext>"); legacy flat names stay valid too
                const idOk =
                    host === 'art'
                        ? /^[A-Za-z0-9._/-]+$/.test(id) && !id.includes('..') && !id.includes('//')
                        : /^[A-Za-z0-9._:-]+$/.test(id);
                if (!id || !idOk) {
                    return new Response(null, { status: 400 });
                }
                const filePath =
                    host === 'audio'
                        ? path.join(this.audioDir, id)
                        : host === 'api'
                          ? path.join(this.apiDir, id)
                          : path.join(this.artDir, id);
                const allowedRoot = host === 'audio' ? this.audioDir : host === 'api' ? this.apiDir : this.artDir;
                if (!filePath.startsWith(allowedRoot) || !fs.existsSync(filePath)) {
                    return new Response(null, { status: 404 });
                }
                const stat = fs.statSync(filePath);
                const contentType =
                    host === 'api'
                        ? 'application/json; charset=utf-8'
                        : filePath.endsWith('.png')
                          ? 'image/png'
                          : filePath.endsWith('.webp')
                            ? 'image/webp'
                            : filePath.endsWith('.mp3')
                              ? 'audio/mpeg'
                              : 'image/jpeg';
                const extraHeaders: Record<string, string> =
                    host === 'api' ? { 'Access-Control-Allow-Origin': '*' } : {};

                const rangeHeader = request.headers.get('range');
                if (rangeHeader) {
                    const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
                    let start = match?.[1] ? parseInt(match[1], 10) : 0;
                    let end = match?.[2] ? parseInt(match[2], 10) : stat.size - 1;
                    if (isNaN(start) || start < 0) start = 0;
                    if (isNaN(end) || end >= stat.size) end = stat.size - 1;
                    if (start > end) return new Response(null, { status: 416 });
                    const stream = fs.createReadStream(filePath, { start, end });
                    return new Response(Readable.toWeb(stream) as any, {
                        status: 206,
                        headers: {
                            'Content-Type': contentType,
                            'Content-Length': String(end - start + 1),
                            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
                            'Accept-Ranges': 'bytes',
                            ...extraHeaders,
                        },
                    });
                }

                const stream = fs.createReadStream(filePath);
                return new Response(Readable.toWeb(stream) as any, {
                    headers: {
                        'Content-Type': contentType,
                        'Content-Length': String(stat.size),
                        'Accept-Ranges': 'bytes',
                        ...extraHeaders,
                    },
                });
            } catch (error) {
                console.error('[cache] protocol handler error:', error);
                return new Response(null, { status: 500 });
            }
        });
    }

    /** Wires request interception into a browser session. */
    hook(session: Session, blocker?: any) {
        session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
            try {
                // fetches issued from (service/shared) workers cannot follow our
                // sc-cache:// redirects — Chromium dies with "Failed to convert
                // value to 'Response'" console spam and the fetch breaks. Let the
                // adblocker handle those, the cache leaves them untouched.
                const frameType = (details as unknown as { frame?: { type?: string } }).frame?.type ?? '';
                if (frameType.includes('worker')) {
                    if (blocker) {
                        try {
                            blocker.onBeforeRequest(details, callback);
                            return;
                        } catch (error) {
                            this.logError(`blocker delegate: ${(error as Error).message}`);
                        }
                    }
                    callback({});
                    return;
                }

                const url = details.url;
                if (url.startsWith('https://api-v2.soundcloud.com/')) {
                    this.noteClientId(new URL(url).searchParams.get('client_id'));
                }
                if (url.startsWith('https://api-v2.soundcloud.com/media/')) {
                    this.stats.mediaSeen++;
                    this.statsDirty = true;
                    const u = new URL(url);
                    const parts = u.pathname.split('/');
                    const urn = decodeURIComponent(parts[2] ?? '');
                    if (urn.startsWith('soundcloud:tracks:')) {
                        this.markPlayed(urn);
                    }
                    const isProgressive = u.pathname.includes('/stream/progressive');
                    const isHls = u.pathname.includes('/stream/hls');
                    // remember the protocol the player itself uses so a prefetch can match it
                    if (isProgressive) this.lastMediaKind = 'progressive';
                    else if (isHls) this.lastMediaKind = 'hls';
                    if (this.store.get('cacheAudioEnabled', true)) {
                        if (isProgressive) {
                            const entry = this.audioIndex.get(urn);
                            if (entry && fs.existsSync(path.join(this.audioDir, entry.file))) {
                                entry.lastUsed = Date.now();
                                this.stats.audioRedirected++;
                                this.statsDirty = true;
                                return callback({
                                    redirectURL: `sc-cache://audio/${encodeURIComponent(entry.file)}`,
                                });
                            }
                            this.fetchProgressiveAsync(urn, url);
                        } else if (isHls) {
                            this.stats.hlsSeen++;
                            this.statsDirty = true;
                            const entry = this.hlsIndex.get(urn);
                            if (entry && fs.existsSync(path.join(this.apiDir, entry.file))) {
                                entry.lastUsed = Date.now();
                                this.stats.hlsRedirected++;
                                this.statsDirty = true;
                                return callback({ redirectURL: `sc-cache://api/${entry.file}` });
                            }
                            this.fetchHlsAsync(urn, url);
                        }
                    }
                    // never let the adblocker touch media streams
                    return callback({});
                }

                if (url.startsWith('https://api-v2.soundcloud.com/') && details.method === 'GET') {
                    const u = new URL(url);
                    if (API_CACHE_PATH_RE.some((re) => re.test(u.pathname))) {
                        this.stats.apiSeen++;
                        this.statsDirty = true;
                        const key = this.apiKey(u);
                        const fileName = this.apiIndex.get(key);
                        if (fileName) {
                            const filePath = path.join(this.apiDir, fileName);
                            if (fs.existsSync(filePath) && !this.isApiStale(filePath)) {
                                this.stats.apiRedirected++;
                                this.statsDirty = true;
                                return callback({ redirectURL: `sc-cache://api/${fileName}` });
                            }
                            // stale page — serve network and revalidate in the background
                            this.apiIndex.delete(key);
                            this.fetchApiAsync(key, url, true);
                        } else {
                            this.fetchApiAsync(key, url);
                        }
                        return callback({});
                    }
                }

                if (this.store.get('cacheArtEnabled', true) && url.includes('sndcdn.com/')) {
                    const u = new URL(url);
                    const isArt = u.pathname.includes('/artworks') || u.pathname.includes('/avatars');
                    if (isArt) {
                        this.stats.artSeen++;
                        this.statsDirty = true;
                        const cached = this.resolveArt(url);
                        if (cached) {
                            this.stats.artRedirected++;
                            this.statsDirty = true;
                            const rel = path.relative(this.artDir, cached).split(path.sep).join('/');
                            return callback({ redirectURL: `sc-cache://art/${rel}` });
                        }
                        this.fetchArtAsync(url);
                        return callback({});
                    }
                }
            } catch (error) {
                this.logError(`onBeforeRequest: ${(error as Error).message}`);
            }
            if (blocker) {
                try {
                    blocker.onBeforeRequest(details, callback);
                    return;
                } catch (error) {
                    this.logError(`blocker delegate: ${(error as Error).message}`);
                }
            }
            callback({});
        });
    }

    private apiKey(u: URL): string {
        return apiCacheKey(u);
    }

    /**
     * api page cache freshness: full TTL (cacheApiTtl minutes, default 60) for
     * paged lists, a short 3-minute TTL for offset=0 — the first page must stay
     * almost-fresh so new likes are never hidden for long, while back-and-forth
     * navigation inside that window is instant.
     */
    private isApiStale(filePath: string, isFirstPage = false): boolean {
        let minutes: number;
        if (isFirstPage) {
            minutes = 3;
        } else {
            const minutesRaw = parseInt(String(this.store.get('cacheApiTtl', 60)), 10);
            minutes = Number.isFinite(minutesRaw) ? Math.min(10080, Math.max(5, minutesRaw)) : 60;
        }
        try {
            return Date.now() - fs.statSync(filePath).mtimeMs > minutes * 60_000;
        } catch {
            return true;
        }
    }

    private fetchApiAsync(key: string, url: string, force = false) {
        if (this.pendingApi.has(key) || (!force && this.apiIndex.has(key))) return;
        this.pendingApi.add(key);
        (async () => {
            try {
                const authCookie = this.getAuthCookie();
                const res = await net.fetch(url, {
                    headers: {
                        Accept: 'application/json',
                        'User-Agent':
                            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                        Referer: 'https://soundcloud.com/',
                        // cookie VALUE in an Authorization header — cookie auth alone gets 401
                        ...(authCookie ? { Authorization: `OAuth ${authCookie}` } : {}),
                    },
                });
                if (!res.ok) throw new Error(`api HTTP ${res.status}`);
                const text = await res.text();
                if (text.length > 8 * 1024 * 1024) throw new Error('api payload too large');
                JSON.parse(text); // sanity check: must be valid json
                const hash = crypto.createHash('sha256').update(key).digest('hex');
                const fileName = hash + '.json';
                fs.writeFileSync(path.join(this.apiDir, fileName), text);
                this.apiIndex.set(key, fileName);
                this.saveApiIndex();
                this.stats.apiFetched++;
                this.statsDirty = true;
            } catch (error) {
                this.logError(`api ${(error as Error).message} <- ${key.slice(0, 80)}`);
            } finally {
                this.pendingApi.delete(key);
            }
        })();
    }

    /**
     * Mirrors an HLS stream: playlist + all segments go to disk,
     * the playlist gets rewritten onto the sc-cache://hls scheme.
     * Resolves true once the cache entry is stored, false on failure/cancel.
     */
    private fetchHlsAsync(urn: string, mediaUrl: string, token?: PrefetchToken): Promise<boolean> {
        if (this.pendingHls.has(urn) || this.hlsIndex.has(urn)) return Promise.resolve(false);
        this.pendingHls.add(urn);
        return (async (): Promise<boolean> => {
            const folder = hlsFolderName(urn);
            const tmpDir = path.join(this.hlsDir, folder + '.tmp');
            const finalDir = path.join(this.hlsDir, folder);
            try {
                if (token?.cancelled) throw new Error(PREFETCH_CANCELLED);
                const info = (await httpClientJson(mediaUrl, { Accept: 'application/json' })) as {
                    type?: string;
                    url?: string;
                };
                if (!info?.url) {
                    this.logError(`hls payload dump ${urn}: ${JSON.stringify(info).slice(0, 400)}`);
                    throw new Error('not an hls payload');
                }
                if (token?.cancelled) throw new Error(PREFETCH_CANCELLED);
                const playlistText = (await httpGetBuffer(info.url)).toString('utf-8');

                // Encrypted playlists are NOT cached (DRM-ish, key URLs expire)
                if (/#EXT-X-KEY:METHOD=(?!NONE)/i.test(playlistText)) {
                    throw new Error('encrypted playlist, skipping');
                }
                if (token?.cancelled) throw new Error(PREFETCH_CANCELLED);

                mkdirRecursive(tmpDir);
                const lines = playlistText.split(/\r?\n/);
                const out: string[] = [];
                let segmentIndex = 0;
                for (const rawLine of lines) {
                    if (token?.cancelled) throw new Error(PREFETCH_CANCELLED);
                    const line = rawLine.trim();
                    // fMP4 init segment hides inside the EXT-X-MAP tag — download and rewrite it too,
                    // otherwise the player fetches the original signed URL which expires -> endless buffering
                    const mapMatch = rawLine.match(/#EXT-X-MAP:URI="([^"]+)"/);
                    if (mapMatch) {
                        const abs = new URL(mapMatch[1], info.url).toString();
                        const initBuffer = await httpGetBuffer(abs);
                        if (initBuffer.length < 100) throw new Error('init segment too small');
                        fs.writeFileSync(path.join(tmpDir, 'init.mp4'), initBuffer);
                        out.push(rawLine.replace(/URI="[^"]+"/, `URI="sc-cache://hls/${folder}/init.mp4"`));
                        continue;
                    }
                    if (line.startsWith('#') || line === '') {
                        out.push(rawLine);
                        continue;
                    }
                    const absolute = new URL(line, info.url).toString();
                    const buffer = await httpGetBuffer(absolute);
                    if (buffer.length < 1024) throw new Error(`segment ${segmentIndex} too small`);
                    const segmentName = `seg_${String(segmentIndex).padStart(4, '0')}${
                        path.extname(new URL(absolute).pathname) || '.aac'
                    }`;
                    fs.writeFileSync(path.join(tmpDir, segmentName), buffer);
                    out.push(`sc-cache://hls/${folder}/${segmentName}`);
                    segmentIndex++;
                }
                fs.writeFileSync(path.join(tmpDir, 'playlist.m3u8'), out.join('\n'));

                // info json the page expects: {type:'hls', url:'...'}
                const infoJson = JSON.stringify({
                    type: 'hls',
                    url: `sc-cache://hls/${folder}/playlist.m3u8`,
                });
                const infoFile = crypto.createHash('sha256').update(urn).digest('hex') + '.json';
                fs.writeFileSync(path.join(this.apiDir, infoFile), infoJson);

                if (fs.existsSync(finalDir)) {
                    fs.rmSync(finalDir, { recursive: true, force: true });
                }
                fs.renameSync(tmpDir, finalDir);
                this.hlsIndex.set(urn, { file: infoFile, savedAt: Date.now() });
                this.saveHlsIndex();
                this.stats.hlsFetched++;
                this.statsDirty = true;
                this.scheduleEviction();
                return true;
            } catch (error) {
                try {
                    if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
                } catch {
                    // ignore cleanup errors
                }
                if ((error as Error).message !== PREFETCH_CANCELLED) {
                    this.logError(`hls ${urn}: ${(error as Error).message}`);
                }
                return false;
            } finally {
                this.pendingHls.delete(urn);
            }
        })();
    }

    private fetchProgressiveAsync(urn: string, mediaUrl: string, token?: PrefetchToken): Promise<boolean> {
        if (this.pendingAudio.has(urn) || this.audioIndex.has(urn)) return Promise.resolve(false);
        this.pendingAudio.add(urn);
        return (async (): Promise<boolean> => {
            try {
                if (token?.cancelled) return false;
                const data = (await httpClientJson(mediaUrl, { Accept: 'application/json' })) as {
                    url?: string;
                };
                if (!data?.url) throw new Error('progressive payload missing url');
                if (token?.cancelled) return false;
                const buffer = await httpGetBuffer(data.url);
                if (buffer.length < 1024) throw new Error(`audio too small (${buffer.length}b)`);
                if (token?.cancelled) return false;
                const fileName = urn.replace(/[^A-Za-z0-9:_-]/g, '_') + '.mp3';
                fs.writeFileSync(path.join(this.audioDir, fileName), buffer);
                this.audioIndex.set(urn, {
                    file: fileName,
                    bytes: buffer.length,
                    savedAt: Date.now(),
                });
                this.saveAudioIndex();
                this.stats.audioFetched++;
                this.statsDirty = true;
                this.scheduleEviction();
                return true;
            } catch (error) {
                if ((error as Error).message !== PREFETCH_CANCELLED) {
                    this.logError(`audio ${urn}: ${(error as Error).message}`);
                }
                return false;
            } finally {
                this.pendingAudio.delete(urn);
            }
        })();
    }

    private fetchArtAsync(url: string) {
        const rel = artRelPath(url);
        if (this.pendingArt.has(rel)) return;
        this.pendingArt.add(rel);
        (async () => {
            try {
                const buffer = await httpGetBuffer(url);
                if (buffer.length < 100 || buffer.length > 12 * 1024 * 1024) return;
                if (!looksLikeImage(buffer)) throw new Error(`not an image (${buffer.length}b)`);
                writeArtAtomic(this.artDir, rel, buffer);
                this.artIndex.set(artHash(url), {
                    file: rel,
                    bytes: buffer.length,
                    savedAt: Date.now(),
                    lastUsed: Date.now(),
                });
                this.scheduleArtIndexSave();
                this.stats.artFetched++;
                this.statsDirty = true;
                this.scheduleEviction();
            } catch (error) {
                this.logError(`art ${(error as Error).message} <- ${url.slice(0, 100)}`);
            } finally {
                this.pendingArt.delete(rel);
            }
        })();
    }

    private markPlayed(urn: string) {
        const now = Date.now();
        this.lastPlayedUrn = urn;
        const entry = this.played[urn];
        if (entry) {
            entry.last = now;
            entry.plays += 1;
        } else {
            this.played[urn] = { first: now, last: now, plays: 1 };
            console.log(`[cache] new played track: ${urn}`);
        }
        if (this.playedSaveTimer) clearTimeout(this.playedSaveTimer);
        this.playedSaveTimer = setTimeout(() => {
            this.playedSaveTimer = null;
            this.flushPlayed();
        }, 5000);
    }

    /** Anything may push a diagnostic line (e.g. the RPC layer). */
    logExternal(message: string): void {
        this.logError(message);
    }

    /** Called on quit to persist pending state. */
    flush() {
        if (this.statsTimer) clearInterval(this.statsTimer);
        if (this.playedSaveTimer) clearTimeout(this.playedSaveTimer);
        if (this.playedUrlsSaveTimer) clearTimeout(this.playedUrlsSaveTimer);
        if (this.artSaveTimer) clearTimeout(this.artSaveTimer);
        this.artSaveTimer = null;
        if (this.evictTimer) clearTimeout(this.evictTimer);
        this.flushPlayed();
        this.flushPlayedUrls();
        this.saveAudioIndex();
        this.saveHlsIndex();
        this.saveArtIndex();
        this.writeStats();
    }

    getStats(): Stats {
        return this.stats;
    }

    /**
     * Disk path of a cached artwork URL, or null.
     * Probes the sharded sha256 path first; a pre-sharding flat file is
     * migrated (renamed) into its shard in place, or served from the old
     * location when the rename cannot happen. Pure sync fs probes — no JSON
     * reads/writes on this path, so it never blocks the renderer.
     */
    private resolveArt(url: string): string | null {
        const hash = artHash(url);
        const rel = artRelPath(url);
        const abs = path.join(this.artDir, rel);
        if (fs.existsSync(abs)) {
            this.touchArt(hash, rel, abs);
            return abs;
        }
        const legacyAbs = path.join(this.artDir, legacyArtRelPath(url));
        if (!fs.existsSync(legacyAbs)) return null;
        try {
            const dir = path.dirname(abs);
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            fs.renameSync(legacyAbs, abs);
            this.touchArt(hash, rel, abs);
            return abs;
        } catch {
            return legacyAbs;
        }
    }

    /** Returns a local cache file path for an artwork URL, if cached. */
    getArtPath(url: string): string | null {
        try {
            const u = new URL(url);
            if (!u.pathname.includes('/artworks') && !u.pathname.includes('/avatars')) return null;
            return this.resolveArt(url);
        } catch {
            return null;
        }
    }

    /** Everything the offline page can play, newest first, capped. */
    getOfflineTracks(limit = 100): OfflineTrack[] {
        const byUrn = new Map<string, OfflineTrack>();
        for (const [urn, entry] of this.audioIndex) {
            if (!fs.existsSync(path.join(this.audioDir, entry.file))) continue;
            byUrn.set(urn, {
                urn,
                kind: 'audio',
                url: `sc-cache://audio/${encodeURIComponent(entry.file)}`,
                savedAt: entry.savedAt,
            });
        }
        for (const [urn, entry] of this.hlsIndex) {
            if (byUrn.has(urn)) continue; // progressive copy wins: better seeking support
            const folder = hlsFolderName(urn);
            if (!fs.existsSync(path.join(this.hlsDir, folder, 'playlist.m3u8'))) continue;
            byUrn.set(urn, {
                urn,
                kind: 'hls',
                url: `sc-cache://hls/${folder}/playlist.m3u8`,
                savedAt: entry.savedAt,
            });
        }
        return [...byUrn.values()].sort((a, b) => b.savedAt - a.savedAt).slice(0, limit);
    }

    /** Urn of the most recently requested media stream — the "current" track. */
    getLastPlayedUrn(): string | null {
        return this.lastPlayedUrn;
    }

    /** Remembers the client_id seen on api-v2 requests (needed for playlist export/import). */
    private noteClientId(clientId: string | null): void {
        if (!clientId || clientId === this.store.get('lastClientId', '')) return;
        this.store.set('lastClientId', clientId);
    }

    /** Last client_id observed on live api-v2 traffic. */
    getClientId(): string {
        return String(this.store.get('lastClientId', '') ?? '');
    }

    /** The SoundCloud web app sends OAuth headers on api-v2 calls — remember for export/import. */
    noteAuthToken(header: string): void {
        const value = String(header ?? '').trim();
        if (!value.startsWith('OAuth ') || value.length > 200) return;
        if (value === this.store.get('lastAuthToken', '')) return;
        this.store.set('lastAuthToken', value);
    }

    /** Last Authorization header seen on live api-v2 traffic. */
    getAuthToken(): string {
        return String(this.store.get('lastAuthToken', '') ?? '');
    }

    /**
     * The web app of SoundCloud authorizes api-v2 calls with the oauth_token
     * COOKIE (not an Authorization header). main periodically hands the cookie
     * value over so background cache fetches can authenticate the same way.
     */
    noteAuthCookie(value: string): void {
        const v = String(value ?? '').slice(0, 2048);
        if (v === this.store.get('lastOauthCookie', '')) return;
        this.store.set('lastOauthCookie', v);
    }

    getAuthCookie(): string {
        return String(this.store.get('lastOauthCookie', '') ?? '');
    }

    /** Drops the captured oauth header (after a 401 — next api call re-captures a fresh one). */
    clearAuthToken(): void {
        try {
            this.store.delete('lastAuthToken');
        } catch {}
    }

    /** Everything cached, for the settings "cache contents" view. */
    getCacheContents(): {
        entries: Array<{ urn: string; kind: string; savedAt: number }>;
        counts: { audio: number; hls: number; art: number; api: number };
        bytes: number;
    } {
        const entries: Array<{ urn: string; kind: string; savedAt: number }> = [];
        for (const [urn, entry] of this.audioIndex) {
            entries.push({ urn, kind: 'mp3', savedAt: entry.savedAt });
        }
        for (const [urn, entry] of this.hlsIndex) {
            entries.push({ urn, kind: 'hls', savedAt: entry.savedAt });
        }
        entries.sort((a, b) => b.savedAt - a.savedAt);
        let artCount = 0;
        let apiCount = 0;
        artCount = countFiles(this.artDir);
        try {
            apiCount = fs.readdirSync(this.apiDir).filter((f) => f.endsWith('.json')).length;
        } catch {}
        return {
            entries: entries.slice(0, 200),
            counts: { audio: this.audioIndex.size, hls: this.hlsIndex.size, art: artCount, api: apiCount },
            bytes: dirSize(this.baseDir),
        };
    }

    /** True while a background fetch for that urn is still running. */
    isFetchPending(urn: string): boolean {
        return this.pendingAudio.has(urn) || this.pendingHls.has(urn);
    }

    /** Protocol of the last media stream the player requested (null until the first media request). */
    getLastMediaKind(): 'progressive' | 'hls' | null {
        return this.lastMediaKind;
    }

    /** True when a playable cache entry for the urn exists on disk (index entry + file). */
    isTrackCached(urn: string): boolean {
        const audio = this.audioIndex.get(urn);
        if (audio && fs.existsSync(path.join(this.audioDir, audio.file))) return true;
        const hls = this.hlsIndex.get(urn);
        if (hls && fs.existsSync(path.join(this.hlsDir, hlsFolderName(urn), 'playlist.m3u8'))) return true;
        return false;
    }

    /** True while the whole cache directory still fits under cacheMaxMB (LRU reclaims the rest anyway). */
    hasCacheRoom(): boolean {
        try {
            return dirSize(this.baseDir) < this.resolveLimitMb() * 1024 * 1024;
        } catch {
            return true;
        }
    }

    /**
     * Entry point for prefetching a track into the cache with the exact same
     * on-disk format playback later reads (audio/<urn>.mp3 or hls/<folder>).
     * Dedupes against the indexes and the in-flight pending sets; a stale index
     * entry (file deleted by hand) is dropped so the download can proceed.
     */
    async prefetchAudio(
        urn: string,
        kind: 'progressive' | 'hls',
        mediaUrl: string,
        token?: PrefetchToken,
    ): Promise<boolean> {
        if (this.isTrackCached(urn)) return true;
        const audio = this.audioIndex.get(urn);
        if (audio && !fs.existsSync(path.join(this.audioDir, audio.file))) {
            this.audioIndex.delete(urn);
            this.saveAudioIndex();
        }
        const hls = this.hlsIndex.get(urn);
        if (hls && !fs.existsSync(path.join(this.hlsDir, hlsFolderName(urn), 'playlist.m3u8'))) {
            this.hlsIndex.delete(urn);
            this.saveHlsIndex();
        }
        if (kind === 'progressive') return this.fetchProgressiveAsync(urn, mediaUrl, token);
        return this.fetchHlsAsync(urn, mediaUrl, token);
    }

    /**
     * A single playable local file for a cached track:
     * progressive caches are returned as-is, HLS caches (fMP4 init + segments)
     * are concatenated once into combined.m4a next to the playlist.
     */
    async getPlayableFile(urn: string): Promise<string | null> {
        const audio = this.audioIndex.get(urn);
        if (audio) {
            const filePath = path.join(this.audioDir, audio.file);
            if (fs.existsSync(filePath)) return filePath;
        }
        if (!this.hlsIndex.has(urn)) return null;
        const folder = hlsFolderName(urn);
        const dir = path.join(this.hlsDir, folder);
        const playlistPath = path.join(dir, 'playlist.m3u8');
        const combined = path.join(dir, 'combined.m4a');
        try {
            if (fs.existsSync(combined)) return combined;
            const playlist = fs.readFileSync(playlistPath, 'utf-8');
            const pieces: string[] = [];
            const mapMatch = playlist.match(/#EXT-X-MAP:URI="([^"]+)"/);
            if (mapMatch) pieces.push(this.resolvePlaylistEntry(folder, mapMatch[1]));
            for (const rawLine of playlist.split(/\r?\n/)) {
                const line = rawLine.trim();
                if (!line || line.startsWith('#')) continue;
                pieces.push(this.resolvePlaylistEntry(folder, line));
            }
            if (!pieces.length) throw new Error('empty playlist');
            fs.writeFileSync(combined, Buffer.concat(pieces.map((p) => fs.readFileSync(p))));
            return combined;
        } catch (error) {
            this.logError(`combine ${urn}: ${(error as Error).message}`);
            return null;
        }
    }

    /** Playlist entries are rewritten to sc-cache://hls/<folder>/<base>; map back to a disk path. */
    private resolvePlaylistEntry(folder: string, entry: string): string {
        const prefix = `sc-cache://hls/${folder}/`;
        const name = entry.startsWith(prefix) ? entry.slice(prefix.length) : entry;
        const base = path.basename(name);
        if (!/^[A-Za-z0-9._-]+$/.test(base)) throw new Error(`bad playlist entry: ${entry.slice(0, 80)}`);
        return path.join(this.hlsDir, folder, base);
    }

    /** Remembers a played track by its permalink path (for "already heard" marks). */
    markPlayedUrl(url: string): void {
        const permalink = trackPermalinkPath(url);
        if (!permalink) return;
        this.playedUrls[permalink] = { last: Date.now() };
        const keys = Object.keys(this.playedUrls);
        if (keys.length > MAX_PLAYED_URLS) {
            keys.sort((a, b) => this.playedUrls[a].last - this.playedUrls[b].last)
                .slice(0, keys.length - MAX_PLAYED_URLS)
                .forEach((k) => delete this.playedUrls[k]);
        }
        if (this.playedUrlsSaveTimer) clearTimeout(this.playedUrlsSaveTimer);
        this.playedUrlsSaveTimer = setTimeout(() => {
            this.playedUrlsSaveTimer = null;
            this.flushPlayedUrls();
        }, 5000);
    }

    /**
     * Content script that marks already-played tracks in SoundCloud lists.
     * New paths can be pushed later via window.__scPlayedAdd(path).
     */
    getPlayedBadgeScript(): string {
        const initial = JSON.stringify(Object.keys(this.playedUrls));
        return `
(function() {
    // re-injected when the setting is toggled back on: the old observer must not survive
    if (window.__scPlayedBadgeObserver) {
        try { window.__scPlayedBadgeObserver.disconnect(); } catch (e) {}
    }
    if (window.__scPlayedBadgeActive) return;
    window.__scPlayedBadgeActive = true; // main flips this to false when the setting is turned off
    const played = new Set(${initial});
    if (!document.getElementById('sc-played-style')) {
        const style = document.createElement('style');
        style.id = 'sc-played-style';
        style.textContent =
            '.sc-played-mark{display:inline-block;vertical-align:middle;margin-left:6px;padding:0 5px;' +
            'border-radius:4px;background:rgba(74,222,128,.15);color:#4ade80;' +
            'border:1px solid rgba(74,222,128,.35);font:600 10px/1.6 system-ui,sans-serif;pointer-events:none}';
        document.head.appendChild(style);
    }
    window.__scPlayedAdd = function(p) {
        if (typeof p === 'string' && !played.has(p)) { played.add(p); schedule(); }
        return played.size;
    };
    let scheduled = false;
    function schedule() {
        if (scheduled || window.__scPlayedBadgeActive === false) return;
        scheduled = true;
        requestAnimationFrame(mark);
    }
    function mark() {
        scheduled = false;
        if (window.__scPlayedBadgeActive === false) return;
        document.querySelectorAll('a.soundTitle__title, a.playableTile__heading, a.audibleTile__heading').forEach(function(a) {
            const href = a.getAttribute('href');
            if (!href) return;
            if (played.has(href.split('?')[0])) {
                if (a.dataset.scPlayed) return;
                a.dataset.scPlayed = '1';
                const badge = document.createElement('span');
                badge.className = 'sc-played-mark';
                badge.textContent = '\\u2713';
                a.insertAdjacentElement('afterend', badge);
            }
        });
    }
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true });
    window.__scPlayedBadgeObserver = observer;
    mark();
})();
`;
    }

    /** Wipes every cached byte (audio, hls, art, api pages) and resets the indexes. History (played) stays. */
    clearAll(): void {
        const wipe = (dir: string) => {
            try {
                for (const entry of fs.readdirSync(dir)) {
                    fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
                }
            } catch (error) {
                this.logError(`clear ${dir}: ${(error as Error).message}`);
            }
        };
        wipe(this.audioDir);
        wipe(this.artDir);
        wipe(this.apiDir);
        wipe(this.hlsDir);
        this.audioIndex.clear();
        this.apiIndex.clear();
        this.hlsIndex.clear();
        this.artIndex.clear();
        this.saveAudioIndex();
        this.saveApiIndex();
        this.saveHlsIndex();
        this.saveArtIndex();
    }

    /** Total size of the whole cache directory in bytes. */
    async getCacheSizeBytes(): Promise<number> {
        const walk = async (dir: string): Promise<number> => {
            let entries: fs.Dirent[];
            try {
                entries = await fs.promises.readdir(dir, { withFileTypes: true });
            } catch {
                return 0;
            }
            let sum = 0;
            for (const entry of entries) {
                try {
                    if (entry.isDirectory()) {
                        sum += await walk(path.join(dir, entry.name));
                    } else {
                        sum += (await fs.promises.stat(path.join(dir, entry.name))).size;
                    }
                } catch {
                    // skip vanished entries
                }
            }
            return sum;
        };
        return walk(this.baseDir);
    }

    /** Debounced entry point for eviction after writes. */
    private scheduleEviction(): void {
        if (this.evictTimer) return;
        this.evictTimer = setTimeout(() => {
            this.evictTimer = null;
            try {
                this.enforceLimit();
            } catch (error) {
                this.logError(`evict: ${(error as Error).message}`);
            }
        }, 5000);
        this.evictTimer.unref?.();
    }

    /**
     * LRU eviction: when the media cache (audio + hls + artwork) grows past
     * cacheMaxMB, the least recently used entries are deleted until we are
     * back under 90% of the limit. Files younger than EVICT_GRACE_MS are safe.
     */
    /** Clamped cacheMaxMB setting (50..51200), normalized back into the store. */
    private resolveLimitMb(): number {
        const parsed = parseInt(String(this.store.get('cacheMaxMB', DEFAULT_CACHE_MAX_MB)), 10);
        const limitMb = Number.isFinite(parsed) ? Math.min(51200, Math.max(50, parsed)) : DEFAULT_CACHE_MAX_MB;
        if (String(this.store.get('cacheMaxMB', DEFAULT_CACHE_MAX_MB)) !== String(limitMb)) {
            this.store.set('cacheMaxMB', limitMb);
        }
        return limitMb;
    }

    enforceLimit(): void {
        const limit = this.resolveLimitMb() * 1024 * 1024;
        const graceThreshold = Date.now() - EVICT_GRACE_MS;
        let dirtyAudio = false;
        let dirtyHls = false;
        let dirtyArt = false;
        let total = 0;

        interface Candidate {
            bytes: number;
            lastUsed: number;
            remove: () => void;
        }
        const candidates: Candidate[] = [];

        for (const [urn, entry] of this.audioIndex) {
            const filePath = path.join(this.audioDir, entry.file);
            if (!fs.existsSync(filePath)) continue;
            total += entry.bytes;
            const ts = entry.lastUsed ?? entry.savedAt ?? 0;
            if (ts > graceThreshold) continue;
            candidates.push({
                bytes: entry.bytes,
                lastUsed: ts,
                remove: () => {
                    try {
                        fs.rmSync(filePath, { force: true });
                    } catch {}
                    this.audioIndex.delete(urn);
                    dirtyAudio = true;
                },
            });
        }

        for (const [urn, entry] of this.hlsIndex) {
            const dir = path.join(this.hlsDir, hlsFolderName(urn));
            if (!fs.existsSync(dir)) continue;
            const bytes = dirSize(dir);
            total += bytes;
            const ts = entry.lastUsed ?? entry.savedAt ?? 0;
            if (ts > graceThreshold) continue;
            candidates.push({
                bytes,
                lastUsed: ts,
                remove: () => {
                    try {
                        fs.rmSync(dir, { recursive: true, force: true });
                    } catch {}
                    try {
                        fs.rmSync(path.join(this.apiDir, entry.file), { force: true });
                    } catch {}
                    this.hlsIndex.delete(urn);
                    dirtyHls = true;
                },
            });
        }

        // artwork: recursive walk over shard folders, LRU by indexed lastUsed (mtime fallback)
        const walkArt = (dir: string): void => {
            let entries: fs.Dirent[];
            try {
                entries = fs.readdirSync(dir, { withFileTypes: true });
            } catch {
                return;
            }
            for (const dirent of entries) {
                const filePath = path.join(dir, dirent.name);
                if (dirent.isDirectory()) {
                    walkArt(filePath);
                    continue;
                }
                if (!dirent.isFile()) continue;
                try {
                    const stat = fs.statSync(filePath);
                    total += stat.size;
                    const match = /^([0-9a-f]{64})\.[A-Za-z0-9]{1,12}$/.exec(dirent.name);
                    const hash = match ? match[1] : null;
                    const indexed = hash ? this.artIndex.get(hash) : undefined;
                    const lastUsed = indexed?.lastUsed ?? stat.mtimeMs;
                    if (lastUsed > graceThreshold) continue;
                    candidates.push({
                        bytes: stat.size,
                        lastUsed,
                        remove: () => {
                            try {
                                fs.rmSync(filePath, { force: true });
                            } catch {}
                            if (hash) {
                                this.artIndex.delete(hash);
                                dirtyArt = true;
                            }
                        },
                    });
                } catch {
                    // skip vanished files
                }
            }
        };
        walkArt(this.artDir);

        if (total <= limit) {
            if (dirtyAudio) this.saveAudioIndex();
            if (dirtyHls) this.saveHlsIndex();
            if (dirtyArt) this.scheduleArtIndexSave();
            return;
        }

        candidates.sort((a, b) => a.lastUsed - b.lastUsed);
        const target = Math.floor(limit * 0.9);
        let removed = 0;
        let freed = 0;
        for (const candidate of candidates) {
            if (total <= target) break;
            candidate.remove();
            total -= candidate.bytes;
            removed++;
            freed += candidate.bytes;
        }
        if (removed > 0) {
            console.log(`[cache] evicted ${removed} items, freed ${(freed / 1048576).toFixed(1)} MB`);
        }
        if (dirtyAudio) this.saveAudioIndex();
        if (dirtyHls) this.saveHlsIndex();
        if (dirtyArt) this.scheduleArtIndexSave();
    }

    /** Last track info seen by the audio monitor — for quick diagnosis. */
    noteTrackInfo(info: any): void {
        try {
            const debug = {
                title: String(info?.title ?? ''),
                author: String(info?.author ?? ''),
                isPlaying: !!info?.isPlaying,
                elapsed: String(info?.elapsed ?? ''),
                duration: String(info?.duration ?? ''),
            };
            fs.writeFileSync(path.join(this.baseDir, 'last-track.json'), JSON.stringify(debug, null, 1));
        } catch {
            // debug only
        }
    }
}

function mkdirRecursive(dir: string) {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
}

/** Recursive directory size in bytes; missing dirs count as zero. */
function dirSize(dir: string): number {
    let sum = 0;
    try {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            try {
                const filePath = path.join(dir, entry.name);
                sum += entry.isDirectory() ? dirSize(filePath) : fs.statSync(filePath).size;
            } catch {
                // skip vanished entries
            }
        }
    } catch {
        return 0;
    }
    return sum;
}

/** Recursive count of files (skips .tmp writes in progress); missing dirs count as zero. */
function countFiles(dir: string): number {
    let count = 0;
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return 0;
    }
    for (const entry of entries) {
        try {
            if (entry.isDirectory()) count += countFiles(path.join(dir, entry.name));
            else if (entry.isFile() && !entry.name.endsWith('.tmp')) count++;
        } catch {
            // skip vanished entries
        }
    }
    return count;
}

const REQUEST_HEADERS = {
    'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    Accept: '*/*',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: 'https://soundcloud.com/',
};

function httpsGet(url: string, extraHeaders: Record<string, string> = {}): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const req = https.get(url, { headers: { ...REQUEST_HEADERS, ...extraHeaders }, timeout: 30000 }, (res) => {
            if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                res.resume();
                httpsGet(res.headers.location, extraHeaders).then(resolve, reject);
                return;
            }
            if (res.statusCode !== 200) {
                res.resume();
                reject(new Error(`HTTP ${res.statusCode}`));
                return;
            }
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => resolve(Buffer.concat(chunks)));
            res.on('error', reject);
        });
        req.on('timeout', () => {
            req.destroy(new Error('timeout'));
        });
        req.on('error', reject);
    });
}

async function httpGetBuffer(url: string): Promise<Buffer> {
    return httpsGet(url);
}

async function httpClientJson(url: string, extraHeaders: Record<string, string>): Promise<unknown> {
    const buffer = await httpsGet(url, extraHeaders);
    return JSON.parse(buffer.toString('utf-8'));
}

function looksLikeImage(buffer: Buffer): boolean {
    if (buffer.length < 12) return false;
    const jpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
    const png = buffer[0] === 0x89 && buffer[1] === 0x50;
    const gif = buffer[0] === 0x47 && buffer[1] === 0x49;
    const webp = buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[8] === 0x57;
    return jpeg || png || gif || webp;
}
