import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { protocol } from 'electron';
import {
    CacheService,
    apiCacheKey,
    artExt,
    artHash,
    artRelPath,
    hlsFolderName,
    legacyArtRelPath,
    trackPermalinkPath,
    writeArtAtomic,
} from './cacheService';

// cacheService registers its sc-cache scheme at import time — mock electron
// before the module is loaded so it never touches a real electron runtime.
vi.mock('electron', () => ({
    protocol: {
        registerSchemesAsPrivileged: vi.fn(),
        handle: vi.fn(),
    },
    app: {
        getPath: () => os.tmpdir(),
    },
    net: {
        fetch: vi.fn(),
    },
}));

describe('apiCacheKey', () => {
    it('sorts query parameters alphabetically', () => {
        const u = new URL('https://api-v2.soundcloud.com/tracks?b=2&a=1&c=3');
        expect(apiCacheKey(u)).toBe('/tracks?a=1&b=2&c=3');
    });

    it('drops volatile params (client_id, app_version, umg_country, schedule)', () => {
        const u = new URL(
            'https://api-v2.soundcloud.com/tracks/123?client_id=abc&app_version=1&app_version_immutable=2&umg_country=US&schedule=now&offset=10',
        );
        expect(apiCacheKey(u)).toBe('/tracks/123?offset=10');
    });

    it('produces the same key regardless of client_id', () => {
        const a = apiCacheKey(new URL('https://api-v2.soundcloud.com/tracks?client_id=x&limit=5'));
        const b = apiCacheKey(new URL('https://api-v2.soundcloud.com/tracks?client_id=y&limit=5'));
        expect(a).toBe(b);
    });

    it('includes the pathname in the key', () => {
        const u = new URL('https://api-v2.soundcloud.com/users/42/likes?limit=50');
        expect(apiCacheKey(u)).toBe('/users/42/likes?limit=50');
    });

    it('keeps every value of a repeated param', () => {
        const u = new URL('https://api-v2.soundcloud.com/tracks?id=1&id=2');
        expect(apiCacheKey(u)).toBe('/tracks?id=1&id=2');
    });

    it('handles urls without a query string', () => {
        const u = new URL('https://api-v2.soundcloud.com/tracks/123');
        expect(apiCacheKey(u)).toBe('/tracks/123?');
    });

    it('honours a custom dropParams set', () => {
        const u = new URL('https://api-v2.soundcloud.com/tracks?drop=1&keep=2');
        expect(apiCacheKey(u, new Set(['drop']))).toBe('/tracks?keep=2');
    });
});

describe('trackPermalinkPath', () => {
    it('returns the permalink path for track pages', () => {
        expect(trackPermalinkPath('https://soundcloud.com/skrillex/another-day')).toBe('/skrillex/another-day');
    });

    it('accepts soundcloud subdomains', () => {
        expect(trackPermalinkPath('https://m.soundcloud.com/user/track-slug')).toBe('/user/track-slug');
    });

    it('stripping query string and hash', () => {
        expect(trackPermalinkPath('https://soundcloud.com/user/track?in=playlist&t=12#frag')).toBe('/user/track');
    });

    it('preserves segment case in the returned path', () => {
        expect(trackPermalinkPath('https://soundcloud.com/SomeUser/MyTrack')).toBe('/SomeUser/MyTrack');
    });

    it('rejects playlist/set pages', () => {
        expect(trackPermalinkPath('https://soundcloud.com/user/sets/my-playlist')).toBeNull();
    });

    it('rejects personal /you pages', () => {
        expect(trackPermalinkPath('https://soundcloud.com/you/stream')).toBeNull();
        expect(trackPermalinkPath('https://soundcloud.com/you/likes')).toBeNull();
    });

    it('rejects /discover pages', () => {
        expect(trackPermalinkPath('https://soundcloud.com/discover')).toBeNull();
        expect(trackPermalinkPath('https://soundcloud.com/discover/weekly')).toBeNull();
    });

    it('rejects non-soundcloud hosts', () => {
        expect(trackPermalinkPath('https://example.com/user/track')).toBeNull();
        expect(trackPermalinkPath('https://notsoundcloud.com/user/track')).toBeNull();
        expect(trackPermalinkPath('https://soundcloud.com.evil.example/user/track')).toBeNull();
    });

    it('rejects paths without exactly two segments', () => {
        expect(trackPermalinkPath('https://soundcloud.com/')).toBeNull();
        expect(trackPermalinkPath('https://soundcloud.com/user')).toBeNull();
        expect(trackPermalinkPath('https://soundcloud.com/user/track/comments')).toBeNull();
    });

    it('rejects reserved second segments', () => {
        expect(trackPermalinkPath('https://soundcloud.com/user/tracks')).toBeNull();
        expect(trackPermalinkPath('https://soundcloud.com/user/likes')).toBeNull();
        expect(trackPermalinkPath('https://soundcloud.com/user/reposts')).toBeNull();
    });

    it('matches reserved segments case-insensitively', () => {
        expect(trackPermalinkPath('https://soundcloud.com/You/stream')).toBeNull();
        expect(trackPermalinkPath('https://soundcloud.com/user/SETS')).toBeNull();
    });

    it('returns null for invalid urls', () => {
        expect(trackPermalinkPath('not a url')).toBeNull();
        expect(trackPermalinkPath('')).toBeNull();
        expect(trackPermalinkPath('soundcloud.com/user/track')).toBeNull();
    });
});

describe('hlsFolderName', () => {
    it('prefixes the urn with h_', () => {
        expect(hlsFolderName('123')).toBe('h_123');
    });

    it('replaces colons and other unsafe characters with underscores', () => {
        expect(hlsFolderName('soundcloud:tracks:12345')).toBe('h_soundcloud_tracks_12345');
    });

    it('keeps letters, digits, dots, underscores and dashes', () => {
        expect(hlsFolderName('abc-DEF_123.mp3')).toBe('h_abc-DEF_123.mp3');
    });

    it('replaces slashes, spaces and unicode', () => {
        expect(hlsFolderName('a/b cж')).toBe('h_a_b_c_');
    });

    it('is deterministic', () => {
        expect(hlsFolderName('urn:xyz')).toBe(hlsFolderName('urn:xyz'));
    });
});

describe('cacheService module', () => {
    it('registers the sc-cache scheme as privileged at import time', () => {
        expect(protocol.registerSchemesAsPrivileged).toHaveBeenCalledWith([
            expect.objectContaining({ scheme: 'sc-cache' }),
        ]);
    });
});

describe('art cache paths', () => {
    const url = 'https://i1.sndcdn.com/artworks-000-000000000000-abc123-large.jpg';
    const hash = artHash(url);

    it('artHash is the plain sha256 of the url (known vector)', () => {
        expect(artHash('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
        expect(hash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('artRelPath is deterministic for the same url', () => {
        expect(artRelPath(url)).toBe(artRelPath(url));
        expect(artRelPath(url)).toBe(`${hash.slice(0, 2)}/${hash}.jpg`);
    });

    it('shards by the first two hex chars of the hash', () => {
        const rel = artRelPath(url);
        const [shard, file] = rel.split('/');
        expect(shard).toBe(hash.slice(0, 2));
        expect(shard).toMatch(/^[0-9a-f]{2}$/);
        expect(file).toBe(`${hash}.jpg`);
    });

    it('gives different urls different sharded paths', () => {
        const other = 'https://i1.sndcdn.com/artworks-000-000000000000-abc123-large.png';
        expect(artRelPath(other)).not.toBe(artRelPath(url));
    });

    it('takes the extension from the url pathname', () => {
        expect(artExt('https://i1.sndcdn.com/avatars-000-000000000000-x.png')).toBe('.png');
        expect(artRelPath('https://i1.sndcdn.com/avatars-000-000000000000-x.png')).toMatch(/\/[0-9a-f]{64}\.png$/);
    });

    it('falls back to .jpg for missing or unsafe extensions', () => {
        expect(artExt('not a url')).toBe('.jpg');
        expect(artExt('https://x/a/file.bad%20ext')).toBe('.jpg');
        expect(artRelPath('not a url')).toMatch(/^[0-9a-f]{2}\/[0-9a-f]{64}\.jpg$/);
    });

    it('legacy flat name is hash+ext without any directory part', () => {
        expect(legacyArtRelPath(url)).toBe(`${hash}.jpg`);
        expect(legacyArtRelPath(url)).not.toContain('/');
        expect(legacyArtRelPath(url)).not.toBe(artRelPath(url));
    });

    it('never produces traversal segments or invalid sc-cache ids', () => {
        const hostile = ['https://x/../../etc/passwd', 'not a url', 'https://x/a.b%2e%2e', url];
        for (const u of hostile) {
            const rel = artRelPath(u);
            expect(rel).toMatch(/^[A-Za-z0-9._/-]+$/);
            expect(rel.split('/')).not.toContain('..');
            expect(rel).not.toContain('//');
        }
    });
});

describe('writeArtAtomic', () => {
    const buffer = Buffer.from('image-bytes');

    it('writes into the sharded path and leaves no tmp file behind', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-art-'));
        try {
            const rel = 'ab/' + 'a'.repeat(64) + '.jpg';
            const abs = writeArtAtomic(dir, rel, buffer);
            expect(abs).toBe(path.join(dir, rel));
            expect(fs.readFileSync(abs)).toEqual(buffer);
            const leftovers = fs.readdirSync(path.join(dir, 'ab')).filter((f) => f.endsWith('.tmp'));
            expect(leftovers).toEqual([]);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('creates missing shard directories', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-art-'));
        try {
            const rel = 'ff/' + 'b'.repeat(64) + '.png';
            const abs = writeArtAtomic(dir, rel, buffer);
            expect(fs.existsSync(abs)).toBe(true);
            expect(fs.readFileSync(abs)).toEqual(buffer);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('cacheService artwork reads', () => {
    // app.getPath('userData') is mocked to os.tmpdir() at the top of this file
    const cacheRoot = path.join(os.tmpdir(), 'cache');
    const artRoot = path.join(cacheRoot, 'art');
    const store = {
        get: (_key: string, defaultValue?: unknown): unknown => defaultValue,
        set: () => {},
        delete: () => {},
    };
    let svc: CacheService;

    beforeEach(() => {
        svc = new CacheService(store);
    });

    afterEach(() => {
        svc.flush();
    });

    it('reads a sharded artwork straight from disk', () => {
        const url = 'https://i1.sndcdn.com/artworks-sharded-read-large.jpg';
        const abs = path.join(artRoot, artRelPath(url));
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, Buffer.from('sharded-bytes'));
        expect(svc.getArtPath(url)).toBe(abs);
        expect(fs.readFileSync(abs, 'utf-8')).toBe('sharded-bytes');
    });

    it('migrates a legacy flat artwork file into its shard', () => {
        const url = 'https://i1.sndcdn.com/artworks-migration-test-large.jpg';
        const legacyAbs = path.join(artRoot, legacyArtRelPath(url));
        const expected = path.join(artRoot, artRelPath(url));
        fs.mkdirSync(artRoot, { recursive: true });
        fs.rmSync(expected, { force: true });
        fs.writeFileSync(legacyAbs, Buffer.from('legacy-image-bytes'));
        const got = svc.getArtPath(url);
        expect(got).toBe(expected);
        expect(fs.existsSync(expected)).toBe(true);
        expect(fs.existsSync(legacyAbs)).toBe(false);
        expect(fs.readFileSync(expected, 'utf-8')).toBe('legacy-image-bytes');
    });

    it('serves the legacy file when the shard cannot be created', () => {
        const url = 'https://i1.sndcdn.com/artworks-rename-fail-large.jpg';
        const shard = path.join(artRoot, artHash(url).slice(0, 2));
        const legacyAbs = path.join(artRoot, legacyArtRelPath(url));
        fs.mkdirSync(artRoot, { recursive: true });
        fs.rmSync(shard, { recursive: true, force: true });
        fs.rmSync(legacyAbs, { force: true });
        fs.writeFileSync(shard, 'blocker'); // shard path occupied by a plain file
        fs.writeFileSync(legacyAbs, Buffer.from('legacy'));
        try {
            expect(svc.getArtPath(url)).toBe(legacyAbs);
            expect(fs.existsSync(legacyAbs)).toBe(true);
        } finally {
            fs.rmSync(shard, { force: true });
            fs.rmSync(legacyAbs, { force: true });
        }
    });

    it('returns null for non-artwork and invalid urls', () => {
        expect(svc.getArtPath('https://i1.sndcdn.com/streaming/abc.mp3')).toBeNull();
        expect(svc.getArtPath('not a url')).toBeNull();
    });

    it('persists index entries via flush, not synchronously on read', () => {
        const url = 'https://i1.sndcdn.com/artworks-index-flush-large.jpg';
        const rel = artRelPath(url);
        const abs = path.join(artRoot, rel);
        const indexFile = path.join(cacheRoot, 'art-index.json');
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.rmSync(abs, { force: true });
        fs.writeFileSync(abs, Buffer.from('x'.repeat(160)));
        fs.rmSync(indexFile, { force: true });
        expect(svc.getArtPath(url)).toBe(abs);
        // debounced: a read must not rewrite JSON right away
        expect(fs.existsSync(indexFile)).toBe(false);
        svc.flush();
        expect(fs.existsSync(indexFile)).toBe(true);
        const index = JSON.parse(fs.readFileSync(indexFile, 'utf-8'));
        expect(index[artHash(url)]).toMatchObject({ file: rel });
    });

    it('survives a corrupt art index on startup', () => {
        const indexFile = path.join(cacheRoot, 'art-index.json');
        fs.mkdirSync(cacheRoot, { recursive: true });
        fs.writeFileSync(indexFile, '{definitely not json');
        const broken = new CacheService(store);
        expect(() => broken.getArtPath('https://i1.sndcdn.com/artworks-x-large.jpg')).not.toThrow();
        broken.flush();
    });
});

describe('cacheService prefetch support', () => {
    const cacheRoot = path.join(os.tmpdir(), 'cache');
    const audioRoot = path.join(cacheRoot, 'audio');
    const hlsRoot = path.join(cacheRoot, 'hls');
    // cacheAudioEnabled=false keeps media requests in the hook test from starting downloads
    const store = {
        get: (key: string, defaultValue?: unknown): unknown => (key === 'cacheAudioEnabled' ? false : defaultValue),
        set: () => {},
        delete: () => {},
    };
    let svc: CacheService;

    beforeEach(() => {
        svc = new CacheService(store);
    });

    afterEach(() => {
        svc.flush();
    });

    it('isTrackCached follows the audio index entry and the file on disk', () => {
        const urn = 'soundcloud:tracks:999001';
        const fileName = 'soundcloud_tracks_999001.mp3';
        const abs = path.join(audioRoot, fileName);
        fs.mkdirSync(audioRoot, { recursive: true });
        fs.writeFileSync(abs, 'x'.repeat(2048));
        fs.writeFileSync(
            path.join(cacheRoot, 'audio-index.json'),
            JSON.stringify({ [urn]: { file: fileName, bytes: 2048, savedAt: 1 } }),
        );
        const withEntry = new CacheService(store);
        expect(withEntry.isTrackCached(urn)).toBe(true);
        fs.rmSync(abs, { force: true });
        expect(withEntry.isTrackCached(urn)).toBe(false);
        expect(withEntry.isTrackCached('soundcloud:tracks:404')).toBe(false);
    });

    it('isTrackCached sees hls playlist folders too', () => {
        const urn = 'soundcloud:tracks:999002';
        const folder = 'h_soundcloud_tracks_999002';
        const dir = path.join(hlsRoot, folder);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'playlist.m3u8'), '#EXTM3U\n');
        fs.writeFileSync(
            path.join(cacheRoot, 'hls-index.json'),
            JSON.stringify({ [urn]: { file: 'x.json', savedAt: 1 } }),
        );
        const withEntry = new CacheService(store);
        expect(withEntry.isTrackCached(urn)).toBe(true);
        fs.rmSync(dir, { recursive: true, force: true });
        expect(withEntry.isTrackCached(urn)).toBe(false);
    });

    it('hasCacheRoom compares the cache size against cacheMaxMB', () => {
        const smallStore = {
            get: (key: string, defaultValue?: unknown): unknown => (key === 'cacheMaxMB' ? 50 : defaultValue),
            set: () => {},
            delete: () => {},
        };
        const limited = new CacheService(smallStore);
        const bigFile = path.join(cacheRoot, 'prefetch-room-test.bin');
        try {
            expect(limited.hasCacheRoom()).toBe(true);
            fs.writeFileSync(bigFile, '');
            fs.truncateSync(bigFile, 51 * 1024 * 1024);
            expect(limited.hasCacheRoom()).toBe(false);
        } finally {
            fs.rmSync(bigFile, { force: true });
            limited.flush();
        }
        expect(limited.hasCacheRoom()).toBe(true);
    });

    it('remembers the protocol of the media stream the player requested', () => {
        const handlers: Array<(details: any, callback: any) => void> = [];
        const fakeSession: any = {
            webRequest: {
                onBeforeRequest: (_urls: unknown, handler: (details: any, callback: any) => void) => {
                    handlers.push(handler);
                },
            },
        };
        svc.hook(fakeSession);
        expect(handlers).toHaveLength(1);

        const cb = vi.fn();
        handlers[0]({ url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:7/stream/hls?client_id=abc' }, cb);
        expect(svc.getLastMediaKind()).toBe('hls');
        expect(cb).toHaveBeenCalledWith({});

        handlers[0](
            { url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:7/stream/progressive?client_id=abc' },
            cb,
        );
        expect(svc.getLastMediaKind()).toBe('progressive');
    });
});
