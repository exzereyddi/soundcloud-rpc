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
}

interface PlayedEntry {
    first: number;
    last: number;
    plays: number;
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
}

/** api-v2 GET endpoints that are safe to pre-save (list pages, not personal/live data). */
const API_CACHE_PATH_RE: RegExp[] = [
    /^\/users\/\d+\/likes/,
    /^\/users\/\d+\/(tracks|playlists|reposts|followings)/,
    /^\/stream/,
    /^\/tracks\/\d+\/related/,
];

/** Query params that must not take part in the cache key. */
const API_DROP_PARAMS = new Set(['client_id', 'app_version', 'app_version_immutable', 'umg_country', 'schedule']);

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
    private playedFile: string;
    private audioIndex = new Map<string, AudioEntry>();
    private apiIndex = new Map<string, string>();
    private hlsIndex = new Map<string, HlsEntry>();
    private pendingApi = new Set<string>();
    private pendingHls = new Set<string>();
    private pendingAudio = new Set<string>();
    private pendingArt = new Set<string>();
    private played: Record<string, PlayedEntry> = {};
    private playedSaveTimer: ReturnType<typeof setTimeout> | null = null;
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
        this.playedFile = path.join(this.baseDir, 'played.json');
        this.statsFile = path.join(this.baseDir, 'stats.json');
        try {
            mkdirRecursive(this.audioDir);
            mkdirRecursive(this.artDir);
            mkdirRecursive(this.apiDir);
            mkdirRecursive(this.hlsDir);
            this.loadAudioIndex();
            this.loadApiIndex();
            this.loadHlsIndex();
            this.repairBrokenHlsCaches();
            this.loadPlayed();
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

    /** Old cached playlists kept original signed URLs inside #EXT-X-MAP -> unplayable. Drop them. */
    private repairBrokenHlsCaches(): void {
        let changed = false;
        for (const [urn] of [...this.hlsIndex]) {
            const folder = 'h_' + urn.replace(/[^A-Za-z0-9._\-]/g, '_');
            const playlistPath = path.join(this.hlsDir, folder, 'playlist.m3u8');
            try {
                if (fs.existsSync(playlistPath) && fs.readFileSync(playlistPath, 'utf-8').includes('playback.media-streaming')) {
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
            fs.writeFileSync(
                this.audioIndexFile,
                JSON.stringify(Object.fromEntries(this.audioIndex), null, 1),
            );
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

    /** Serves cached files with Range support so seeking keeps working. */
    registerProtocol() {
        protocol.handle('sc-cache', async (request) => {
            try {
                const u = new URL(request.url);
                const host = u.host;
                const id = decodeURIComponent(u.pathname).replace(/^\/+/, '');
                if (host === 'hls') {
                    // id is "folder/file" and may contain slashes
                    if (!id || !/^[A-Za-z0-9._\-\/]+$/.test(id) || id.includes('..')) {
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
                if (!id || !/^[A-Za-z0-9._:\-]+$/.test(id)) {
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
                const contentType = host === 'api'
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
        session.webRequest.onBeforeRequest(
            { urls: ['<all_urls>'] },
            (details, callback) => {
                try {
                    const url = details.url;
                    if (url.startsWith('https://api-v2.soundcloud.com/media/')) {
                        this.stats.mediaSeen++;
                        this.statsDirty = true;
                        const u = new URL(url);
                        const parts = u.pathname.split('/');
                        const urn = decodeURIComponent(parts[2] ?? '');
                        if (urn.startsWith('soundcloud:tracks:')) {
                            this.markPlayed(urn);
                        }
                        if (this.store.get('cacheAudioEnabled', true)) {
                            const isProgressive = u.pathname.includes('/stream/progressive');
                            const isHls = u.pathname.includes('/stream/hls');
                            if (isProgressive) {
                                const entry = this.audioIndex.get(urn);
                                if (entry && fs.existsSync(path.join(this.audioDir, entry.file))) {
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
                            const offset = parseInt(u.searchParams.get('offset') ?? '0', 10) || 0;
                            const key = this.apiKey(u);
                            const fileName = this.apiIndex.get(key);
                            if (offset > 0 && fileName && fs.existsSync(path.join(this.apiDir, fileName))) {
                                this.stats.apiRedirected++;
                                this.statsDirty = true;
                                return callback({ redirectURL: `sc-cache://api/${fileName}` });
                            }
                            if (offset > 0) {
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
                            const hash = crypto.createHash('sha256').update(url).digest('hex');
                            const ext = path.extname(u.pathname) || '.jpg';
                            const fileName = hash + ext;
                            const filePath = path.join(this.artDir, fileName);
                            if (fs.existsSync(filePath)) {
                                this.stats.artRedirected++;
                                this.statsDirty = true;
                                return callback({ redirectURL: `sc-cache://art/${fileName}` });
                            }
                            this.fetchArtAsync(url, filePath);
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
            },
        );
    }

    private apiKey(u: URL): string {
        const params: string[] = [];
        u.searchParams.forEach((value, key) => {
            if (!API_DROP_PARAMS.has(key)) params.push(`${key}=${value}`);
        });
        params.sort();
        return `${u.pathname}?${params.join('&')}`;
    }

    private fetchApiAsync(key: string, url: string) {
        if (this.pendingApi.has(key) || this.apiIndex.has(key)) return;
        this.pendingApi.add(key);
        (async () => {
            try {
                const res = await net.fetch(url, { headers: { Accept: 'application/json' } });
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
     */
    private fetchHlsAsync(urn: string, mediaUrl: string) {
        if (this.pendingHls.has(urn) || this.hlsIndex.has(urn)) return;
        this.pendingHls.add(urn);
        (async () => {
            const folder = 'h_' + urn.replace(/[^A-Za-z0-9._\-]/g, '_');
            const tmpDir = path.join(this.hlsDir, folder + '.tmp');
            const finalDir = path.join(this.hlsDir, folder);
            try {
                const info = (await httpClientJson(mediaUrl, { Accept: 'application/json' })) as {
                    type?: string;
                    url?: string;
                };
                if (!info?.url) {
                    this.logError(`hls payload dump ${urn}: ${JSON.stringify(info).slice(0, 400)}`);
                    throw new Error('not an hls payload');
                }
                const playlistText = (await httpGetBuffer(info.url)).toString('utf-8');

                // Encrypted playlists are NOT cached (DRM-ish, key URLs expire)
                if (/#EXT-X-KEY:METHOD=(?!NONE)/i.test(playlistText)) {
                    throw new Error('encrypted playlist, skipping');
                }

                mkdirRecursive(tmpDir);
                const lines = playlistText.split(/\r?\n/);
                const out: string[] = [];
                let segmentIndex = 0;
                for (const rawLine of lines) {
                    const line = rawLine.trim();
                    // fMP4 init segment hides inside the EXT-X-MAP tag — download and rewrite it too,
                    // otherwise the player fetches the original signed URL which expires -> endless buffering
                    const mapMatch = rawLine.match(/#EXT-X-MAP:URI="([^"]+)"/);
                    if (mapMatch) {
                        const abs = new URL(mapMatch[1], info.url).toString();
                        const initBuffer = await httpGetBuffer(abs);
                        if (initBuffer.length < 100) throw new Error('init segment too small');
                        fs.writeFileSync(path.join(tmpDir, 'init.mp4'), initBuffer);
                        out.push(
                            rawLine.replace(
                                /URI="[^"]+"/,
                                `URI="sc-cache://hls/${folder}/init.mp4"`,
                            ),
                        );
                        continue;
                    }
                    if (line.startsWith('#') || line === '') {
                        out.push(rawLine);
                        continue;
                    }
                    const absolute = new URL(line, info.url).toString();
                    const buffer = await httpGetBuffer(absolute);
                    if (buffer.length < 1024) throw new Error(`segment ${segmentIndex} too small`);
                    const segmentName = `seg_${String(segmentIndex).padStart(4, '0')}${path.extname(
                        new URL(absolute).pathname,
                    ) || '.aac'}`;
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
            } catch (error) {
                try {
                    if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
                } catch {
                    // ignore cleanup errors
                }
                this.logError(`hls ${urn}: ${(error as Error).message}`);
            } finally {
                this.pendingHls.delete(urn);
            }
        })();
    }

    private fetchProgressiveAsync(urn: string, mediaUrl: string) {
        if (this.pendingAudio.has(urn) || this.audioIndex.has(urn)) return;
        this.pendingAudio.add(urn);
        (async () => {
            try {
                const data = (await httpClientJson(mediaUrl, { Accept: 'application/json' })) as {
                    url?: string;
                };
                if (!data?.url) throw new Error('progressive payload missing url');
                const buffer = await httpGetBuffer(data.url);
                if (buffer.length < 1024) throw new Error(`audio too small (${buffer.length}b)`);
                const fileName = urn.replace(/[^A-Za-z0-9:_\-]/g, '_') + '.mp3';
                fs.writeFileSync(path.join(this.audioDir, fileName), buffer);
                this.audioIndex.set(urn, {
                    file: fileName,
                    bytes: buffer.length,
                    savedAt: Date.now(),
                });
                this.saveAudioIndex();
                this.stats.audioFetched++;
                this.statsDirty = true;
            } catch (error) {
                this.logError(`audio ${urn}: ${(error as Error).message}`);
            } finally {
                this.pendingAudio.delete(urn);
            }
        })();
    }

    private fetchArtAsync(url: string, filePath: string) {
        this.pendingArt.add(filePath);
        (async () => {
            try {
                const buffer = await httpGetBuffer(url);
                if (buffer.length < 100 || buffer.length > 12 * 1024 * 1024) return;
                if (!looksLikeImage(buffer)) throw new Error(`not an image (${buffer.length}b)`);
                const tmp = filePath + '.tmp';
                fs.writeFileSync(tmp, buffer);
                fs.renameSync(tmp, filePath);
                this.stats.artFetched++;
                this.statsDirty = true;
            } catch (error) {
                this.logError(`art ${(error as Error).message} <- ${url.slice(0, 100)}`);
            } finally {
                this.pendingArt.delete(filePath);
            }
        })();
    }

    private markPlayed(urn: string) {
        const now = Date.now();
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
        this.flushPlayed();
        this.saveAudioIndex();
        this.saveHlsIndex();
        this.writeStats();
    }

    getStats(): Stats {
        return this.stats;
    }

    /** Returns a local cache file path for an artwork URL, if cached. */
    getArtPath(url: string): string | null {
        try {
            const u = new URL(url);
            if (!u.pathname.includes('/artworks') && !u.pathname.includes('/avatars')) return null;
            const ext = path.extname(u.pathname) || '.jpg';
            const filePath = path.join(this.artDir, crypto.createHash('sha256').update(url).digest('hex') + ext);
            return fs.existsSync(filePath) ? filePath : null;
        } catch {
            return null;
        }
    }

    /** List of cached audio files (urn -> file) for the offline player. */
    getAudioList(): Array<{ urn: string; file: string }> {
        const out: Array<{ urn: string; file: string }> = [];
        for (const [urn, entry] of this.audioIndex) {
            out.push({ urn, file: entry.file });
        }
        return out;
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

const REQUEST_HEADERS = {
    'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    Accept: '*/*',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: 'https://soundcloud.com/',
};

function httpsGet(url: string, extraHeaders: Record<string, string> = {}): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const req = https.get(
            url,
            { headers: { ...REQUEST_HEADERS, ...extraHeaders }, timeout: 30000 },
            (res) => {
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
            },
        );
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
