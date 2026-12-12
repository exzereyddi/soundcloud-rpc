import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';

const USER_AGENT = 'SoundCloud-RPC/0.3.0';
const GENIUS_MARKER = '#source:genius';

export interface LyricLine {
    time: number; // milliseconds
    text: string;
}

export interface LyricsResult {
    lines: LyricLine[];
    source: string;
    /** true = timestamped LRC (line highlight), false = plain text (Genius) */
    synced: boolean;
    trackName?: string;
    artistName?: string;
}

export interface LyricsCandidate {
    id: number;
    trackName: string;
    artistName: string;
    duration: number;
    /** |candidate duration - our duration| in seconds */
    diff: number;
}

export class LRCLibService {
    private cacheDir: string;

    constructor(userDataPath: string) {
        this.cacheDir = path.join(userDataPath, 'lyrics');

        if (!fs.existsSync(this.cacheDir)) {
            fs.mkdirSync(this.cacheDir, { recursive: true });
        }
    }

    /** Debug log switch — disabled; empty body keeps call sites for future debugging. */
    private dbg(_msg: string): void {
        // logging off
    }

    private getCacheKey(trackName: string, artistName: string, duration: number): string {
        const normalized = `${trackName.toLowerCase()}_${artistName.toLowerCase()}_${Math.floor(duration)}`;
        return crypto.createHash('sha256').update(normalized).digest('hex');
    }

    private getCachePath(cacheKey: string): string {
        return path.join(this.cacheDir, `${cacheKey}.lrc`);
    }

    private writeCache(cachePath: string, raw: string): void {
        try {
            fs.writeFileSync(cachePath, raw, 'utf-8');
        } catch {
            // ignore cache write errors
        }
    }

    private parseLRC(lrc: string): LyricLine[] {
        const lines: LyricLine[] = [];
        const lrcLines = lrc.split('\n');

        for (const line of lrcLines) {
            // Match [mm:ss.xx] or [mm:ss.xxx]
            const match = line.match(/^\[(\d{2}):(\d{2})\.(\d{2,3})\](.*)/);
            if (match) {
                const minutes = parseInt(match[1], 10);
                const seconds = parseInt(match[2], 10);
                const centiseconds = match[3].length === 2 ? parseInt(match[3], 10) * 10 : parseInt(match[3], 10);
                const text = match[4].trim();

                const time = (minutes * 60 + seconds) * 1000 + centiseconds;
                lines.push({ time, text });
            }
        }

        return lines.sort((a, b) => a.time - b.time);
    }

    /** Plain text (Genius fallback) → lines with time 0, no highlighting. */
    private parsePlain(text: string): LyricLine[] {
        return text
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line.length > 0 && line !== GENIUS_MARKER)
            .map((line) => ({ time: 0, text: line }));
    }

    /**
     * Strip re-upload noise from track titles:
     * "[Official Video]", "(feat. X) (prod. Y)", trailing "ft./prod." clauses,
     * " - Official Audio" tails etc. SoundCloud re-uploads are full of those.
     */
    private stripDecorations(name: string): string {
        let s = name;
        s = s.replace(/\[[^\]]*\]/g, ' '); // [Official Video] / [Lyrics]
        s = s.replace(/\([^)]*\)/g, ' '); // (feat. X) (prod. Y) (slowed)
        s = s.replace(/\s*[-–—|:]\s*(official.*|audio|lyric.*|re-?upload.*|hd.*|explicit.*|clean.*)$/i, ' ');
        s = s.replace(/\b(feat|ft|featuring|prod|produced\s+by)\b\.?\s.*$/i, ' ');
        return s.replace(/\s+/g, ' ').trim();
    }

    /**
     * Strip query-hostile noise from names: SoundCloud display names often
     * carry hashtags ("zombiqe #delsagate") which make Genius/LRCLib return
     * zero hits for an otherwise findable track.
     */
    private sanitizeQueryPart(s: string): string {
        return s.replace(/#\S+/g, ' ').replace(/\s+/g, ' ').trim();
    }

    /** Lowercased word tokens for title/artist matching (brackets dropped). */
    private tokenize(s: string): string[] {
        return this.sanitizeQueryPart(s)
            .toLowerCase()
            .replace(/[([{].*?[\])}]/gu, ' ')
            .replace(/[^\p{L}\p{N}\s]/gu, ' ')
            .split(/\s+/)
            .filter((t) => t.length >= 2);
    }

    private countOverlap(a: string[], b: string[]): number {
        const setB = new Set(b);
        let n = 0;
        for (const t of a) {
            if (setB.has(t)) n++;
        }
        return n;
    }

    private async fetchExact(trackName: string, artistName: string, durationSec: number): Promise<string | null> {
        const url = new URL('https://lrclib.net/api/get');
        url.searchParams.append('track_name', this.sanitizeQueryPart(trackName));
        url.searchParams.append('artist_name', this.sanitizeQueryPart(artistName));
        url.searchParams.append('duration', durationSec.toString());

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);
        try {
            const response = await fetch(url.toString(), {
                headers: { 'User-Agent': USER_AGENT },
                signal: controller.signal,
            });
            if (!response.ok) {
                if (response.status === 404) return null;
                throw new Error(`LRCLib API error: ${response.status}`);
            }
            const data = await response.json();
            // synced only — plain lyrics have no timestamps to sync against
            return data.syncedLyrics || null;
        } finally {
            clearTimeout(timeoutId);
        }
    }

    /**
     * Search fallback: /api/search returns candidates, we pick the one whose
     * duration is closest to ours (within 4 seconds) — re-uploads usually keep
     * the runtime even when the title is decorated differently.
     */
    private async fetchBySearch(trackName: string, artistName: string, durationSec: number): Promise<string | null> {
        const url = new URL('https://lrclib.net/api/search');
        url.searchParams.append('track_name', this.sanitizeQueryPart(trackName));
        if (artistName) url.searchParams.append('artist_name', this.sanitizeQueryPart(artistName));

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);
        try {
            const response = await fetch(url.toString(), {
                headers: { 'User-Agent': USER_AGENT },
                signal: controller.signal,
            });
            if (!response.ok) return null;
            const results = await response.json();
            if (!Array.isArray(results) || results.length === 0) return null;

            let best: { diff: number; lrc: string } | null = null;
            for (const item of results) {
                if (!item.syncedLyrics || typeof item.duration !== 'number') continue;
                const diff = Math.abs(item.duration - durationSec);
                if (diff > 4) continue; // runtime must match
                if (!best || diff < best.diff) best = { diff, lrc: item.syncedLyrics };
            }
            return best ? best.lrc : null;
        } finally {
            clearTimeout(timeoutId);
        }
    }

    /**
     * Last resort for feature "pick one yourself": same /api/search, but we keep
     * the top-5 closest-duration synced entries instead of silently picking one.
     */
    public async getCandidates(trackName: string, artistName: string, duration: number): Promise<LyricsCandidate[]> {
        const durationSec = Math.floor(duration / 1000);
        const cleaned = this.stripDecorations(trackName);

        const url = new URL('https://lrclib.net/api/search');
        url.searchParams.append('track_name', this.sanitizeQueryPart(cleaned || trackName));
        if (artistName) url.searchParams.append('artist_name', this.sanitizeQueryPart(artistName));

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);
        try {
            const response = await fetch(url.toString(), {
                headers: { 'User-Agent': USER_AGENT },
                signal: controller.signal,
            });
            if (!response.ok) return [];
            const results = await response.json();
            if (!Array.isArray(results)) return [];

            const candidates: LyricsCandidate[] = [];
            for (const item of results) {
                if (!item || !item.syncedLyrics) continue;
                if (typeof item.id !== 'number' || typeof item.duration !== 'number') continue;
                candidates.push({
                    id: item.id,
                    trackName: String(item.trackName ?? ''),
                    artistName: String(item.artistName ?? ''),
                    duration: item.duration,
                    diff: Math.abs(item.duration - durationSec),
                });
            }
            return candidates.sort((a, b) => a.diff - b.diff).slice(0, 5);
        } catch {
            return [];
        } finally {
            clearTimeout(timeoutId);
        }
    }

    /**
     * Fetch a specific LRCLib record by id (used after the user picks a
     * candidate) and cache it under the current track's cache key.
     */
    public async getLyricsById(
        id: number,
        trackName: string,
        artistName: string,
        duration: number,
    ): Promise<LyricsResult | null> {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);
        try {
            const response = await fetch(`https://lrclib.net/api/get/${id}`, {
                headers: { 'User-Agent': USER_AGENT },
                signal: controller.signal,
            });
            if (!response.ok) return null;
            const data = await response.json();
            const lrc = data && typeof data.syncedLyrics === 'string' ? data.syncedLyrics : null;
            if (!lrc) return null;
            const lines = this.parseLRC(lrc);
            if (lines.length === 0) return null;

            this.writeCache(this.getCachePath(this.getCacheKey(trackName, artistName, duration)), lrc);
            return { lines, source: 'lrclib', synced: true, trackName, artistName };
        } catch {
            return null;
        } finally {
            clearTimeout(timeoutId);
        }
    }

    /**
     * GET helper for Genius. Chromium's network stack (Electron `net`) is used
     * first: genius.com sits behind Cloudflare, which challenges Node's undici
     * TLS fingerprint (HTTP 403 challenge page) while accepting curl/Chromium.
     * Plain fetch is the fallback so the code still works outside Electron.
     */
    private async httpGet(url: string): Promise<string | null> {
        const viaNet = await this.netGet(url);
        if (viaNet !== null) return viaNet;

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);
        try {
            const response = await fetch(url, {
                headers: { 'User-Agent': USER_AGENT },
                signal: controller.signal,
            });
            if (!response.ok) return null;
            return await response.text();
        } catch {
            return null;
        } finally {
            clearTimeout(timeoutId);
        }
    }

    /** Electron net.request wrapper — resolves null when unavailable/failed. */
    private netGet(url: string): Promise<string | null> {
        return new Promise((resolve) => {
            let electron: any;
            try {
                electron = require('electron');
            } catch {
                resolve(null);
                return;
            }
            const net = electron && electron.net;
            if (!net || typeof net.request !== 'function') {
                resolve(null);
                return;
            }

            let settled = false;
            const done = (value: string | null): void => {
                if (settled) return;
                settled = true;
                resolve(value);
            };

            let request: any;
            try {
                request = net.request({ url, headers: { 'User-Agent': USER_AGENT } });
            } catch {
                done(null);
                return;
            }

            const timer = setTimeout(() => {
                try {
                    request.abort();
                } catch {
                    // ignore
                }
                done(null);
            }, 5000);

            request.on('response', (response: any) => {
                const status = Number(response.statusCode);
                if (!(status >= 200 && status < 300)) {
                    clearTimeout(timer);
                    done(null);
                    return;
                }
                const chunks: Buffer[] = [];
                response.on('data', (chunk: Buffer | string) => {
                    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
                });
                response.on('end', () => {
                    clearTimeout(timer);
                    done(Buffer.concat(chunks).toString('utf-8'));
                });
                response.on('error', () => {
                    clearTimeout(timer);
                    done(null);
                });
            });
            request.on('error', () => {
                clearTimeout(timer);
                done(null);
            });

            try {
                request.end();
            } catch {
                clearTimeout(timer);
                done(null);
            }
        });
    }

    /**
     * Genius fallback: search → song id → /songs/{id}/embed (the only endpoint
     * that ships the lyrics text without auth: /api/songs/{id} has no lyrics
     * field, /api/songs/{id}/lyrics is 403, the HTML page is challenge-gated).
     */
    private async fetchGeniusPlain(trackName: string, artistName: string): Promise<string | null> {
        const artist = this.sanitizeQueryPart(artistName);
        const track = this.sanitizeQueryPart(trackName);
        const query = new URL('https://genius.com/api/search/song');
        query.searchParams.append('q', artist ? `${artist} ${track}` : track);
        this.dbg(`genius query='${query.searchParams.get('q')}'`);

        const searchBody = await this.httpGet(query.toString());
        if (!searchBody) {
            this.dbg('genius search FAILED (null body)');
            return null;
        }
        this.dbg(`genius search bytes=${searchBody.length} head=${JSON.stringify(searchBody.slice(0, 120))}`);

        let songId: number | null = null;
        try {
            songId = this.pickGeniusSongId(JSON.parse(searchBody), track, artist);
        } catch (e) {
            this.dbg(`genius search JSON parse FAILED: ${(e as Error).message}`);
            return null;
        }
        if (!songId) {
            this.dbg('genius search: no plausible song in response');
            return null;
        }
        this.dbg(`genius songId=${songId}`);

        const embedBody = await this.httpGet(`https://genius.com/songs/${songId}/embed`);
        if (!embedBody) {
            this.dbg('genius embed FAILED (null body)');
            return null;
        }
        this.dbg(`genius embed bytes=${embedBody.length} hasMarker=${embedBody.includes("JSON.parse('")}`);

        const text = this.extractGeniusText(embedBody);
        this.dbg(text ? `genius extract OK lines=${text.split('\n').length}` : 'genius extract NULL');
        return text;
    }

    private pickGeniusSongId(data: any, trackName: string, artistName: string): number | null {
        const sections = data && data.response && data.response.sections;
        if (!Array.isArray(sections)) return null;

        const trackTokens = this.tokenize(trackName);
        const artistTokens = this.tokenize(artistName);
        let best: { id: number; score: number } | null = null;

        for (const section of sections) {
            const hits = section && section.hits;
            if (!Array.isArray(hits)) continue;
            for (const hit of hits) {
                const r = hit && hit.result;
                if (!r || typeof r.id !== 'number') continue;
                if (r.instrumental === true) continue;
                // only trust songs whose lyrics are actually available
                if (typeof r.lyrics_state === 'string' && r.lyrics_state !== 'complete') continue;

                // Validate the match: at least one real track word + one artist
                // word, or two track words. Blindly taking the first hit used to
                // return e.g. "Сладкие ириски" for a track named "САД'" because
                // Genius fuzzy-matched "Endless" -> "Endlessly".
                const trackScore = this.countOverlap(trackTokens, this.tokenize(String(r.title ?? '')));
                const artistScore = this.countOverlap(artistTokens, this.tokenize(String(r.artist_names ?? '')));
                const plausible = (trackScore >= 1 && artistScore >= 1) || trackScore >= 2;
                if (!plausible) continue;

                const score = trackScore * 10 + artistScore + (Number(hit.matched_words) || 0);
                if (!best || score > best.score) best = { id: r.id, score };
            }
        }
        return best ? best.id : null;
    }

    /** Decode the JS string literal wrapped in JSON.parse('…') from the embed. */
    private unescapeJsLiteral(literal: string): string {
        let out = '';
        for (let i = 0; i < literal.length; i++) {
            const char = literal[i];
            if (char !== '\\' || i === literal.length - 1) {
                out += char;
                continue;
            }
            const next = literal[++i];
            switch (next) {
                case 'n':
                    out += '\n';
                    break;
                case 't':
                    out += '\t';
                    break;
                case 'r':
                    out += '\r';
                    break;
                case 'u': {
                    const hex = literal.slice(i + 1, i + 5);
                    if (/^[0-9a-fA-F]{4}$/.test(hex)) {
                        out += String.fromCharCode(parseInt(hex, 16));
                        i += 4;
                    } else {
                        out += next;
                    }
                    break;
                }
                case '\n':
                    break; // line continuation
                default:
                    out += next; // \' \" \\ \/ etc.
            }
        }
        return out;
    }

    private decodeEntities(text: string): string {
        return text
            .replace(/&nbsp;/g, ' ')
            .replace(/&quot;/g, '"')
            .replace(/&#x27;/gi, "'")
            .replace(/&#39;/g, "'")
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&#x2F;/gi, '/')
            .replace(/&amp;/g, '&');
    }

    /** Pull the lyric body out of the embed markup and turn it into plain lines. */
    private extractGeniusText(embedJs: string): string | null {
        const marker = "JSON.parse('";
        const start = embedJs.indexOf(marker);
        if (start < 0) return null;
        const from = start + marker.length;
        const end = embedJs.lastIndexOf("'))");
        if (end <= from) return null;

        let html: string;
        try {
            html = JSON.parse(this.unescapeJsLiteral(embedJs.slice(from, end)));
        } catch {
            return null;
        }

        const bodyStart = html.indexOf('rg_embed_body');
        if (bodyStart < 0) return null;
        const contentStart = html.indexOf('>', bodyStart);
        if (contentStart < 0) return null;
        // Cut before the footer's opening <div so no partial tag survives
        const footer = html.indexOf('rg_embed_footer', contentStart);
        let bodyEnd = html.length;
        if (footer > contentStart) {
            const divStart = html.lastIndexOf('<div', footer);
            bodyEnd = divStart > contentStart ? divStart : footer;
        }
        const body = html.slice(contentStart + 1, bodyEnd);

        const text = this.decodeEntities(body.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''));
        const lines = text
            .split('\n')
            .map((line) => line.replace(/\s+/g, ' ').trim())
            .filter((line) => line.length > 0);

        return lines.length > 0 ? lines.join('\n') : null;
    }

    public async getLyrics(trackName: string, artistName: string, duration: number): Promise<LyricsResult | null> {
        const cacheKey = this.getCacheKey(trackName, artistName, duration);
        const cachePath = this.getCachePath(cacheKey);
        this.dbg(`getLyrics '${artistName} - ${trackName}' dur=${duration}ms`);

        // Check cache first
        if (fs.existsSync(cachePath)) {
            try {
                const cached = fs.readFileSync(cachePath, 'utf-8');
                if (cached) {
                    const plain = cached.startsWith(GENIUS_MARKER);
                    this.dbg(`cache HIT (${plain ? 'genius' : 'lrc'} bytes=${cached.length})`);
                    return {
                        lines: plain ? this.parsePlain(cached) : this.parseLRC(cached),
                        source: 'cache',
                        synced: !plain,
                        trackName,
                        artistName,
                    };
                }
            } catch {
                // ignore cache read errors
            }
        }

        const durationSec = Math.floor(duration / 1000);
        const cleaned = this.stripDecorations(trackName);

        // 1) exact match  2) cleaned title  3) search + duration check
        const attempts: Array<{ t: string; a: string }> = [{ t: trackName, a: artistName }];
        if (cleaned && cleaned.toLowerCase() !== trackName.toLowerCase()) {
            attempts.push({ t: cleaned, a: artistName });
        }

        let lrc: string | null = null;
        try {
            for (const attempt of attempts) {
                lrc = await this.fetchExact(attempt.t, attempt.a, durationSec);
                this.dbg(`lrclib exact '${attempt.t}' -> ${lrc ? 'FOUND' : 'null'}`);
                if (lrc) break;
            }
            if (!lrc) {
                lrc = await this.fetchBySearch(cleaned || trackName, artistName, durationSec);
                this.dbg(`lrclib search -> ${lrc ? 'FOUND' : 'null'}`);
            }
        } catch (e) {
            // Timeout or network error — fall through to the Genius fallback
            this.dbg(`lrclib chain error: ${(e as Error).message}`);
            lrc = null;
        }

        // 2nd fallback: Genius plain text (no timestamps → synced: false)
        if (!lrc) {
            this.dbg('falling through to Genius...');
            let plain: string | null = null;
            try {
                plain = await this.fetchGeniusPlain(cleaned || trackName, artistName);
            } catch (e) {
                this.dbg(`genius threw: ${(e as Error).message}`);
                plain = null;
            }
            if (!plain) {
                this.dbg('getLyrics -> NULL (nothing found)');
                return null;
            }

            const stored = `${GENIUS_MARKER}\n${plain}`;
            this.writeCache(cachePath, stored);
            return {
                lines: this.parsePlain(stored),
                source: 'genius',
                synced: false,
                trackName,
                artistName,
            };
        }

        // Cache under the raw key so the next open is instant
        this.writeCache(cachePath, lrc);

        return {
            lines: this.parseLRC(lrc),
            source: 'lrclib',
            synced: true,
            trackName,
            artistName,
        };
    }
}
