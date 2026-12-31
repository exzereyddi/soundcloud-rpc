import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { app, protocol } from 'electron';
import {
    CacheService,
    apiCacheKey,
    isFirstApiPage,
    isPublicArtworkUrl,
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
vi.mock('fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('fs')>();
    return {
        ...actual,
        readdirSync: vi.fn(actual.readdirSync),
        rmSync: vi.fn(actual.rmSync),
        existsSync: vi.fn(actual.existsSync),
        statSync: vi.fn(actual.statSync),
        createReadStream: vi.fn(actual.createReadStream),
    };
});

vi.mock('electron', () => ({
    protocol: {
        registerSchemesAsPrivileged: vi.fn(),
        handle: vi.fn(),
    },
    app: {
        getPath: vi.fn(() => os.tmpdir()),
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
            protocol: { isProtocolIntercepted: () => false, handle: vi.fn() },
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

describe('API response capture', () => {
    let root: string;
    let svc: CacheService;
    let intercept: (details: any, callback: any) => void;
    const url = 'https://api-v2.soundcloud.com/users/42/likes?offset=0&limit=50';
    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-api-capture-'));
        vi.mocked(app.getPath).mockReturnValue(root);
        svc = new CacheService({ get: (_key: string, fallback: unknown) => fallback });
        svc.hook({
            webRequest: {
                onBeforeRequest: (_filter: unknown, fn: typeof intercept) => {
                    intercept = fn;
                },
            },
        } as any);
    });
    afterEach(async () => {
        await svc.flushApiWrites();
        vi.restoreAllMocks();
        svc.flush();
        vi.mocked(app.getPath).mockReturnValue(os.tmpdir());
        fs.rmSync(root, { recursive: true, force: true });
    });
    it.each([
        ['', true],
        ['?offset=0', true],
        ['?offset=50', false],
        ['?offset=opaque-cursor', false],
        ['?cursor=abc', false],
        ['?offset=0&cursor=abc', false],
        ['?cursor=', true],
        ['?page=2', false],
        ['?page=1', true],
        ['?before=123', false],
    ])('detects first-page freshness for %s', (query, expected) => {
        expect(isFirstApiPage(new URL('https://api-v2.soundcloud.com/stream' + query))).toBe(expected);
    });
    function decision(requestUrl = url) {
        const cb = vi.fn();
        intercept({ url: requestUrl, method: 'GET' }, cb);
        return cb.mock.calls[0][0];
    }
    it('disables page reads and writes independently while preserving the previous cache for re-enable', async () => {
        let enabled = true;
        svc = new CacheService({
            get: (key: string, fallback: unknown) => (key === 'cachePagesEnabled' ? enabled : fallback),
        });
        svc.hook({
            webRequest: {
                onBeforeRequest: (_filter: unknown, fn: typeof intercept) => {
                    intercept = fn;
                },
            },
        } as any);
        expect(svc.captureApiResponse(url, '{"collection":[],"next_href":null}')).toBe(true);
        await svc.flushApiWrites();
        expect(decision()).toHaveProperty('redirectURL');
        const snapshot = vi.fn(() => null);
        svc.setSnapshotPageProvider(snapshot);
        enabled = false;
        svc.refreshSettings();
        expect(decision()).toEqual({});
        expect(snapshot).not.toHaveBeenCalled();
        expect(svc.captureApiResponse(url, '{"collection":[{"id":9}]}')).toBe(false);
        enabled = true;
        svc.refreshSettings();
        expect(decision()).toHaveProperty('redirectURL');
    });
    it('caches exact numeric public profile metadata while leaving /me and private routes untouched', () => {
        const publicUrl = 'https://api-v2.soundcloud.com/users/42';
        expect(svc.captureApiResponse(publicUrl, '{"id":42,"username":"fixture"}')).toBe(true);
        expect(decision(publicUrl)).toHaveProperty('redirectURL');
        for (const route of ['/me', '/users/42/private', '/payments', '/oauth/token']) {
            const privateUrl = 'https://api-v2.soundcloud.com' + route;
            expect(svc.captureApiResponse(privateUrl, '{}')).toBe(false);
            expect(decision(privateUrl)).toEqual({});
        }
    });
    it('never fetches a miss and uses the captured original response on subsequent hits', async () => {
        const { net } = await import('electron');
        vi.mocked(net.fetch).mockClear();
        expect(decision()).toEqual({});
        expect(net.fetch).not.toHaveBeenCalled();
        const text = '{"collection":[],"next_href":"cursor"}';
        expect(svc.captureApiResponse(url, text)).toBe(true);
        expect(decision()).toEqual({ redirectURL: expect.stringMatching(/^sc-cache:\/\/api\//) });
        expect(net.fetch).not.toHaveBeenCalled();
    });
    it('expires the first page after three minutes without making a background request', () => {
        expect(svc.captureApiResponse(url, '{"collection":[]}')).toBe(true);
        vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 4 * 60_000);
        expect(decision()).toEqual({});
        expect(svc.captureApiResponse(url, '{"collection":[42]}')).toBe(true);
        expect(decision()).toHaveProperty('redirectURL');
    });
    it('retains a cursor page longer than the first page', () => {
        const cursorUrl = url.replace('offset=0', 'cursor=abc');
        expect(svc.captureApiResponse(cursorUrl, '{"collection":[]}')).toBe(true);
        vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 4 * 60_000);
        expect(decision(cursorUrl)).toHaveProperty('redirectURL');
    });
    it('serves 1000 API/art cache callbacks with zero config reads or writes after warmup', () => {
        svc.flush();
        const store = {
            get: vi.fn((key: string, fallback: unknown) => (key === 'lastClientId' ? 'fixture-client' : fallback)),
            set: vi.fn(),
        };
        svc = new CacheService(store);
        svc.hook({
            webRequest: {
                onBeforeRequest: (_filter: unknown, fn: typeof intercept) => {
                    intercept = fn;
                },
            },
        } as any);
        expect(svc.captureApiResponse(url, '{"collection":[]}')).toBe(true);
        const artwork = 'https://i1.sndcdn.com/artworks-fixture-large.jpg';
        const artFile = path.join(root, 'cache', 'art', artRelPath(artwork));
        fs.mkdirSync(path.dirname(artFile), { recursive: true });
        fs.writeFileSync(artFile, 'local fixture');
        store.get.mockClear();
        store.set.mockClear();
        for (let i = 0; i < 500; i++) {
            expect(decision(url + '&client_id=fixture-client')).toHaveProperty('redirectURL');
            expect(decision(artwork)).toHaveProperty('redirectURL');
            expect(svc.getClientId()).toBe('fixture-client');
        }
        expect(store.get).not.toHaveBeenCalled();
        expect(store.set).not.toHaveBeenCalled();
    });
    it('persists a changed client ID once without reading config on subsequent requests', () => {
        svc.flush();
        const store = { get: vi.fn((_key: string, fallback: unknown) => fallback), set: vi.fn() };
        svc = new CacheService(store);
        svc.hook({
            webRequest: {
                onBeforeRequest: (_filter: unknown, fn: typeof intercept) => {
                    intercept = fn;
                },
            },
        } as any);
        store.get.mockClear();
        store.set.mockClear();
        for (let i = 0; i < 100; i++) decision(url + '&client_id=new-client');
        expect(store.set).toHaveBeenCalledExactlyOnceWith('lastClientId', 'new-client');
        expect(store.get).not.toHaveBeenCalled();
        expect(svc.getClientId()).toBe('new-client');
    });
    it('refreshes only cache preferences when a setting changes', () => {
        svc.flush();
        const preferences: Record<string, unknown> = {};
        const store = { get: vi.fn((key: string, fallback: unknown) => preferences[key] ?? fallback), set: vi.fn() };
        svc = new CacheService(store);
        svc.hook({
            webRequest: {
                onBeforeRequest: (_filter: unknown, fn: typeof intercept) => {
                    intercept = fn;
                },
            },
        } as any);
        const cursorUrl = url.replace('offset=0', 'cursor=abc');
        svc.captureApiResponse(cursorUrl, '{"collection":[]}');
        vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 60_000);
        expect(decision(cursorUrl)).toHaveProperty('redirectURL');
        preferences.cacheApiTtl = 5;
        preferences.cacheArtEnabled = false;
        preferences.cacheAudioEnabled = false;
        store.get.mockClear();
        svc.refreshSettings();
        expect(store.get.mock.calls.map(([key]) => key).sort()).toEqual([
            'cacheApiTtl',
            'cacheArtEnabled',
            'cacheAudioEnabled',
            'cacheMaxMB',
            'cachePagesEnabled',
        ]);
        store.get.mockClear();
        expect(decision(cursorUrl)).toEqual({});
        expect(decision('https://i1.sndcdn.com/artworks-not-cached.jpg')).toEqual({});
        expect(decision('https://api-v2.soundcloud.com/media/soundcloud:tracks:99/stream/progressive')).toEqual({});
        expect(store.get).not.toHaveBeenCalled();
    });
    it.each([
        ['https://example.com/users/42/likes', '{}'],
        ['https://api-v2.soundcloud.com/tracks/private', '{}'],
        ['http://api-v2.soundcloud.com/users/42/likes', '{}'],
        ['https://evil@api-v2.soundcloud.com/users/42/likes', '{}'],
        [url, 'invalid json'],
        [url, '"' + 'x'.repeat(8 * 1024 * 1024) + '"'],
    ])('rejects invalid captures for %s', (requestUrl, text) => {
        expect(svc.captureApiResponse(requestUrl, text)).toBe(false);
        expect(decision()).toEqual({});
    });
});

describe('on-demand public artwork single-flight', () => {
    let root: string;
    let svc: CacheService;
    let intercept: (details: any, callback: any) => void;
    let handler: (request: Request) => Promise<Response>;
    let session: any;
    const url = 'https://i1.sndcdn.com/artworks-fixture-large.jpg';
    const bytes = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(160, 1)]);
    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-art-flight-'));
        vi.mocked(app.getPath).mockReturnValue(root);
        svc = new CacheService({ get: (_key: string, fallback: unknown) => fallback });
        session = {
            protocol: {
                handle: (_scheme: string, fn: typeof handler) => {
                    handler = fn;
                },
            },
            fetch: vi.fn(),
            webRequest: {
                onBeforeRequest: (_filter: unknown, fn: typeof intercept) => {
                    intercept = fn;
                },
            },
        };
        svc.registerProtocol(session);
        svc.hook(session);
    });
    afterEach(async () => {
        await svc.flushApiWrites();
        vi.restoreAllMocks();
        svc.flush();
        vi.mocked(app.getPath).mockReturnValue(os.tmpdir());
        fs.rmSync(root, { recursive: true, force: true });
    });
    function decision(requestUrl = url, webContentsId = 1): any {
        const callback = vi.fn();
        intercept({ url: requestUrl, method: 'GET', webContentsId }, callback);
        return callback.mock.calls[0][0];
    }
    it('redirects concurrent browser misses and downloads exactly once for all image consumers', async () => {
        let finish!: (response: Response) => void;
        session.fetch.mockReturnValue(
            new Promise<Response>((resolve) => {
                finish = resolve;
            }),
        );
        const redirect = decision().redirectURL;
        expect(redirect).toBe('sc-cache://art/' + artRelPath(url));
        expect(decision().redirectURL).toBe(redirect);
        expect(session.fetch).not.toHaveBeenCalled();
        const first = handler(new Request(redirect));
        const second = handler(new Request(redirect));
        expect(session.fetch).toHaveBeenCalledTimes(1);
        expect(decision(url, -1)).toEqual({}); // Narrow main-process downloader bypass.
        expect(decision().redirectURL).toBe(redirect); // Browser requests still join.
        finish(new Response(bytes));
        const [one, two] = await Promise.all([first, second]);
        expect(one.status).toBe(200);
        expect(Buffer.from(await one.arrayBuffer())).toEqual(bytes);
        expect(Buffer.from(await two.arrayBuffer())).toEqual(bytes);
        expect(session.fetch).toHaveBeenCalledExactlyOnceWith(url, {
            bypassCustomProtocolHandlers: true,
            credentials: 'omit',
            signal: expect.any(AbortSignal),
        });
        expect(svc.getArtPath(url)).toBe(path.join(root, 'cache', 'art', artRelPath(url)));
        expect(Buffer.from(await (await handler(new Request(redirect))).arrayBuffer())).toEqual(bytes);
        expect(session.fetch).toHaveBeenCalledTimes(1);
        expect(svc.getStats().artFetched).toBe(1);
    });
    it('does not fetch an arbitrary custom-protocol path or non-CDN URL', async () => {
        expect((await handler(new Request('sc-cache://art/unknown.jpg'))).status).toBe(404);
        expect(decision('https://example.com/artworks.jpg')).toEqual({});
        expect(session.fetch).not.toHaveBeenCalled();
    });
    it.each([
        ['https://i1.sndcdn.com/artworks-123-large.jpg', true],
        ['https://i2.sndcdn.com/avatars-123.jpg', true],
        ['https://evil.com/sndcdn.com/artworks-123.jpg', false],
        ['https://sndcdn.com.evil.com/artworks-123.jpg', false],
        ['http://i1.sndcdn.com/artworks-123.jpg', false],
        ['https://user@i1.sndcdn.com/artworks-123.jpg', false],
        ['https://i1.sndcdn.com/streaming.mp3', false],
    ])('accepts only public CDN artwork %s', (raw, expected) => {
        expect(isPublicArtworkUrl(raw)).toBe(expected);
    });
    it('shares failures, removes pending state, and permits a later normal retry', async () => {
        session.fetch.mockRejectedValueOnce(new Error('offline'));
        const redirect = decision().redirectURL;
        const [first, second] = await Promise.all([handler(new Request(redirect)), handler(new Request(redirect))]);
        expect(first.status).toBe(502);
        expect(second.status).toBe(502);
        expect(session.fetch).toHaveBeenCalledTimes(1);
        expect(svc.getArtPath(url)).toBeNull();
        session.fetch.mockResolvedValueOnce(new Response(bytes));
        decision();
        expect((await handler(new Request(redirect))).status).toBe(200);
        expect(session.fetch).toHaveBeenCalledTimes(2);
    });
    it('rejects non-image responses without leaving a corrupt cache entry', async () => {
        session.fetch.mockResolvedValueOnce(new Response('x'.repeat(160)));
        const redirect = decision().redirectURL;
        expect((await handler(new Request(redirect))).status).toBe(502);
        expect(svc.getArtPath(url)).toBeNull();
    });
});

describe('bounded ordinary API response memory cache', () => {
    let root: string;
    let svc: CacheService;
    let handler: (request: Request) => Promise<Response>;
    let intercept: (details: any, callback: any) => void;
    const url = (id: number) => `https://api-v2.soundcloud.com/users/${id}/likes?offset=0`;
    function redirect(id: number): string | undefined {
        const cb = vi.fn();
        intercept({ url: url(id), method: 'GET' }, cb);
        return cb.mock.calls[0][0].redirectURL;
    }
    async function read(id: number): Promise<string> {
        return (await handler(new Request(redirect(id)!))).text();
    }
    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-api-memory-'));
        vi.mocked(app.getPath).mockReturnValue(root);
        svc = new CacheService({ get: (_key: string, fallback: unknown) => fallback });
        const session: any = {
            protocol: {
                handle: (_scheme: string, fn: typeof handler) => {
                    handler = fn;
                },
            },
            webRequest: {
                onBeforeRequest: (_filter: unknown, fn: typeof intercept) => {
                    intercept = fn;
                },
            },
        };
        svc.registerProtocol(session);
        svc.hook(session);
    });
    afterEach(async () => {
        vi.restoreAllMocks();
        await svc.flushApiWrites();
        svc.flush();
        vi.mocked(app.getPath).mockReturnValue(os.tmpdir());
        fs.rmSync(root, { recursive: true, force: true });
    });
    it('feeds complete snapshots through the native API protocol without creating HTML or changing layout', async () => {
        svc.setSnapshotPageProvider((request) =>
            request === url(42) ? '{"collection":[{"id":42}],"next_href":null}' : null,
        );
        expect(await read(42)).toBe('{"collection":[{"id":42}],"next_href":null}');
        expect(redirect(43)).toBeUndefined();
        svc.setSnapshotPageProvider(null);
        expect(redirect(42)).toBeUndefined();
    });
    it('does not expose the signed-in API cache while guest mode serves separate public snapshots', async () => {
        svc.captureApiResponse(url(42), '{"accountOnly":true}');
        await svc.flushApiWrites();
        expect(await read(42)).toBe('{"accountOnly":true}');
        svc.setBypassStoredApi(true);
        expect(redirect(42)).toBeUndefined();
        svc.setSnapshotPageProvider(() => '{"publicOnly":true}');
        expect(await read(42)).toBe('{"publicOnly":true}');
        svc.setSnapshotPageProvider(null);
        svc.setBypassStoredApi(false);
        expect(await read(42)).toBe('{"accountOnly":true}');
    });
    it('captures without synchronous writes and serves RAM before atomic persistence finishes', async () => {
        const sync = vi.spyOn(fs, 'writeFileSync');
        expect(svc.captureApiResponse(url(42), '{"v":1}')).toBe(true);
        expect(sync).not.toHaveBeenCalled();
        expect(await read(42)).toBe('{"v":1}');
        await svc.flushApiWrites();
        const index = JSON.parse(fs.readFileSync(path.join(root, 'cache', 'api-index.json'), 'utf8'));
        expect(Object.values(index)).toHaveLength(1);
        expect(fs.readFileSync(path.join(root, 'cache', 'api', Object.values(index)[0] as string), 'utf8')).toBe(
            '{"v":1}',
        );
    });
    it('discards an in-flight older replacement before publishing the latest value', async () => {
        const nativeWrite = fs.promises.writeFile;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (file, data, options) => {
            if (String(file).endsWith('.pending-1')) await gate;
            return nativeWrite(file, data, options);
        });
        svc.captureApiResponse(url(42), '{"v":1}');
        await Promise.resolve();
        svc.captureApiResponse(url(42), '{"v":2}');
        release();
        await svc.flushApiWrites();
        expect(await read(42)).toBe('{"v":2}');
        const index = JSON.parse(fs.readFileSync(path.join(root, 'cache', 'api-index.json'), 'utf8'));
        expect(fs.readFileSync(path.join(root, 'cache', 'api', Object.values(index)[0] as string), 'utf8')).toBe(
            '{"v":2}',
        );
    });
    it('clear invalidates pending writes without resurrecting an entry or temporary file', async () => {
        svc.captureApiResponse(url(42), '{"v":1}');
        svc.clearAll();
        await svc.flushApiWrites();
        expect(redirect(42)).toBeUndefined();
        expect(fs.readdirSync(path.join(root, 'cache', 'api'))).toEqual([]);
        expect(JSON.parse(fs.readFileSync(path.join(root, 'cache', 'api-index.json'), 'utf8'))).toEqual({});
    });
    it('does not publish a failed body write in the disk index and recovers on recapture', async () => {
        vi.spyOn(fs.promises, 'writeFile').mockRejectedValueOnce(new Error('disk unavailable'));
        svc.captureApiResponse(url(42), '{"v":1}');
        await svc.flushApiWrites();
        const indexPath = path.join(root, 'cache', 'api-index.json');
        expect(fs.existsSync(indexPath)).toBe(false);
        expect(await read(42)).toBe('{"v":1}');
        svc.captureApiResponse(url(42), '{"v":2}');
        await svc.flushApiWrites();
        expect(Object.values(JSON.parse(fs.readFileSync(indexPath, 'utf8')))).toHaveLength(1);
    });
    it('bounds pending captures and coalesces their committed index into one atomic write', async () => {
        const writes = vi.spyOn(fs.promises, 'writeFile');
        for (let id = 1; id <= 32; id++) expect(svc.captureApiResponse(url(id), '{}')).toBe(true);
        expect(svc.captureApiResponse(url(33), '{}')).toBe(false);
        await svc.flushApiWrites();
        expect(writes.mock.calls.filter(([file]) => String(file).endsWith('api-index.json.pending'))).toHaveLength(1);
    });
    it('retries a failed index rename on explicit flush without corrupting committed bodies', async () => {
        const nativeRename = fs.promises.rename;
        let rejectIndex = true;
        vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
            if (String(to).endsWith('api-index.json') && rejectIndex) throw new Error('index unavailable');
            return nativeRename(from, to);
        });
        svc.captureApiResponse(url(42), '{"v":1}');
        await svc.flushApiWrites();
        expect(fs.existsSync(path.join(root, 'cache', 'api-index.json'))).toBe(false);
        rejectIndex = false;
        await svc.flushApiWrites();
        const index = JSON.parse(fs.readFileSync(path.join(root, 'cache', 'api-index.json'), 'utf8'));
        expect(Object.values(index)).toHaveLength(1);
        expect(await read(42)).toBe('{"v":1}');
    });
    it('clears safely while an actual pending body write is paused', async () => {
        const nativeWrite = fs.promises.writeFile;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (file, data, options) => {
            if (String(file).endsWith('.pending-1')) await gate;
            return nativeWrite(file, data, options);
        });
        svc.captureApiResponse(url(42), '{}');
        await Promise.resolve();
        svc.clearAll();
        release();
        await svc.flushApiWrites();
        expect(redirect(42)).toBeUndefined();
        expect(fs.readdirSync(path.join(root, 'cache', 'api'))).toEqual([]);
        expect(JSON.parse(fs.readFileSync(path.join(root, 'cache', 'api-index.json'), 'utf8'))).toEqual({});
        expect(svc.captureApiResponse(url(43), '{}')).toBe(true);
    });
    it('serves 100 warmed hook/protocol requests without filesystem probes, reads or streams', async () => {
        const text = '{"collection":[42]}';
        svc.captureApiResponse(url(42), text);
        await read(42);
        const probes = [
            vi.spyOn(fs, 'existsSync'),
            vi.spyOn(fs, 'statSync'),
            vi.spyOn(fs, 'createReadStream'),
            vi.spyOn(fs.promises, 'readFile'),
        ];
        for (let i = 0; i < 100; i++) expect(await read(42)).toBe(text);
        for (const probe of probes) expect(probe).not.toHaveBeenCalled();
    });
    it('preserves JSON headers and Range responses on memory hits', async () => {
        svc.captureApiResponse(url(42), '{"abc":123}');
        await read(42);
        const response = await handler(new Request(redirect(42)!, { headers: { Range: 'bytes=2-5' } }));
        expect(response.status).toBe(206);
        expect(response.headers.get('Content-Range')).toBe('bytes 2-5/11');
        expect(response.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
        expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
        expect(await response.text()).toBe('abc"');
        expect((await handler(new Request(redirect(42)!, { headers: { Range: 'bytes=100-200' } }))).status).toBe(416);
    });
    it('keeps the original three-minute first-page TTL without refreshing it on reads', async () => {
        svc.captureApiResponse(url(42), '{}');
        await read(42);
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 4 * 60_000);
        expect(redirect(42)).toBeUndefined();
        clock.mockRestore();
    });
    it('invalidates captured replacements and clearAll immediately', async () => {
        svc.captureApiResponse(url(42), '{"v":1}');
        const path = redirect(42)!;
        await read(42);
        svc.captureApiResponse(url(42), '{"v":2}');
        expect(await read(42)).toBe('{"v":2}');
        svc.clearAll();
        expect((await handler(new Request(path))).status).toBe(404);
    });
    it('evicts the least recently used entry after 128 entries', async () => {
        for (let id = 1; id <= 129; id++) {
            svc.captureApiResponse(url(id), '{}');
            await svc.flushApiWrites();
            await read(id);
        }
        const disk = vi.spyOn(fs.promises, 'readFile');
        await read(129);
        expect(disk).not.toHaveBeenCalled();
        await read(1);
        expect(disk).toHaveBeenCalledTimes(1);
    });
    it('stays within twenty MiB even before reaching the entry limit', async () => {
        const large = JSON.stringify({ text: 'x'.repeat(7 * 1024 * 1024) });
        for (let id = 1; id <= 3; id++) {
            svc.captureApiResponse(url(id), large);
            await svc.flushApiWrites();
            await read(id);
        }
        const disk = vi.spyOn(fs.promises, 'readFile');
        await read(3);
        expect(disk).not.toHaveBeenCalled();
        await read(1);
        expect(disk).toHaveBeenCalledTimes(1);
    });
});

describe('account-scoped API cache', () => {
    let root: string;
    const services: CacheService[] = [];
    const url = 'https://api-v2.soundcloud.com/stream?limit=24';
    function create(namespace?: string) {
        const service = new CacheService({ get: (_key: string, fallback: unknown) => fallback }, namespace);
        services.push(service);
        let protocolHandler!: (request: Request) => Promise<Response>;
        let hook!: (details: any, callback: any) => void;
        const session: any = {
            protocol: {
                handle: (_scheme: string, fn: typeof protocolHandler) => {
                    protocolHandler = fn;
                },
            },
            webRequest: {
                onBeforeRequest: (_filter: unknown, fn: typeof hook) => {
                    hook = fn;
                },
            },
        };
        service.registerProtocol(session);
        service.hook(session);
        return {
            service,
            response: (target: string) => protocolHandler(new Request(target)),
            redirect: () => {
                const callback = vi.fn();
                hook({ url, method: 'GET' }, callback);
                return callback.mock.calls[0][0].redirectURL as string | undefined;
            },
        };
    }
    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-account-api-'));
        vi.mocked(app.getPath).mockReturnValue(root);
    });
    afterEach(async () => {
        for (const service of services.splice(0)) {
            await service.flushApiWrites();
            service.flush();
        }
        vi.mocked(app.getPath).mockReturnValue(os.tmpdir());
        fs.rmSync(root, { recursive: true, force: true });
    });
    it('isolates identical private API URLs in RAM and persisted indexes across accounts', async () => {
        const a = create('account-a');
        const b = create('account-b');
        a.service.captureApiResponse(url, '{"account":"a"}');
        expect(b.redirect()).toBeUndefined();
        b.service.captureApiResponse(url, '{"account":"b"}');
        expect(await (await a.response(a.redirect()!)).json()).toEqual({ account: 'a' });
        expect(await (await b.response(b.redirect()!)).json()).toEqual({ account: 'b' });
        await a.service.flushApiWrites();
        await b.service.flushApiWrites();
        const restartedA = create('account-a');
        const restartedB = create('account-b');
        expect(await (await restartedA.response(restartedA.redirect()!)).json()).toEqual({ account: 'a' });
        expect(await (await restartedB.response(restartedB.redirect()!)).json()).toEqual({ account: 'b' });
    });
    it('never migrates or serves the shared legacy API cache through an account session', async () => {
        const legacy = create();
        legacy.service.captureApiResponse(url, '{"legacy":true}');
        await legacy.service.flushApiWrites();
        const account = create('default');
        expect(account.redirect()).toBeUndefined();
        expect((await account.response(legacy.redirect()!)).status).toBe(404);
    });
    it('invalidates only this API session while preserving other accounts and shared media files', async () => {
        const a = create('default');
        const b = create('second');
        a.service.captureApiResponse(url, '{"old":true}');
        b.service.captureApiResponse(url, '{"other":true}');
        await a.service.flushApiWrites();
        await b.service.flushApiWrites();
        const previous = a.redirect()!;
        const media = path.join(root, 'cache', 'api', 'shared-hls.json');
        fs.writeFileSync(media, '{}');
        const artwork = 'https://i1.sndcdn.com/artworks-fixture-large.jpg';
        const artFile = path.join(root, 'cache', 'art', artRelPath(artwork));
        fs.mkdirSync(path.dirname(artFile), { recursive: true });
        fs.writeFileSync(artFile, 'shared image');
        const orphan = path.join(root, 'cache', 'api-accounts', artHash('default'), 'pages', 'p_orphan.json');
        fs.writeFileSync(orphan, '{}');
        a.service.invalidateApiSession();
        await a.service.flushApiWrites();
        expect(fs.existsSync(orphan)).toBe(false);
        expect(a.redirect()).toBeUndefined();
        expect((await a.response(previous)).status).toBe(404);
        expect(await (await b.response(b.redirect()!)).json()).toEqual({ other: true });
        expect(fs.existsSync(media)).toBe(true);
        expect(a.service.getArtPath(artwork)).toBe(artFile);
        expect(b.service.getArtPath(artwork)).toBe(artFile);
        expect(create('default').redirect()).toBeUndefined();
    });
});

describe('deferred cooperative cache maintenance', () => {
    let root: string;
    let service: CacheService;
    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-maintenance-'));
        vi.mocked(app.getPath).mockReturnValue(root);
    });
    afterEach(async () => {
        vi.restoreAllMocks();
        service?.flush();
        await service?.flushMaintenance();
        vi.mocked(app.getPath).mockReturnValue(os.tmpdir());
        fs.rmSync(root, { recursive: true, force: true });
    });
    function create() {
        return new CacheService(
            { get: (key: string, fallback: unknown) => (key === 'cacheMaxMB' ? 50 : fallback) },
            undefined,
            { deferMaintenance: true },
        );
    }
    function artwork(name: string, bytes: number) {
        const url = `https://i1.sndcdn.com/artworks-${name}-large.jpg`;
        const file = path.join(root, 'cache', 'art', artRelPath(url));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, '');
        fs.truncateSync(file, bytes);
        const old = new Date(Date.now() - 24 * 60 * 60000);
        fs.utimesSync(file, old, old);
        return { url, file };
    }
    it('cancels deferred startup before shutdown waits, preventing later jobs', async () => {
        vi.useFakeTimers();
        try {
            service = create();
            const walks = vi.spyOn(fs.promises, 'readdir');
            service.stopMaintenance();
            await vi.advanceTimersByTimeAsync(10000);
            await service.flushMaintenance();
            expect(walks).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });
    it('does not remove an HLS entry touched while asynchronous repair is paused', async () => {
        const cache = path.join(root, 'cache');
        const dir = path.join(cache, 'hls', hlsFolderName('soundcloud:tracks:1'));
        fs.mkdirSync(dir, { recursive: true });
        fs.mkdirSync(path.join(cache, 'api'), { recursive: true });
        const playlist = path.join(dir, 'playlist.m3u8');
        fs.writeFileSync(playlist, 'playback.media-streaming');
        fs.writeFileSync(path.join(cache, 'api', 'fixture.json'), '{}');
        fs.writeFileSync(
            path.join(cache, 'hls-index.json'),
            JSON.stringify({ 'soundcloud:tracks:1': { file: 'fixture.json', savedAt: 1, lastUsed: 1 } }),
        );
        const nativeRead = fs.promises.readFile;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        let started!: () => void;
        const entered = new Promise<void>((resolve) => {
            started = resolve;
        });
        vi.spyOn(fs.promises, 'readFile').mockImplementation(async (file: any, options?: any) => {
            if (String(file) === playlist) {
                started();
                await gate;
            }
            return nativeRead(file, options) as any;
        });
        service = create();
        await entered;
        let intercept!: (details: any, callback: any) => void;
        service.hook({
            webRequest: {
                onBeforeRequest: (_filter: unknown, handler: typeof intercept) => {
                    intercept = handler;
                },
            },
        } as any);
        intercept(
            {
                url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:1/stream/hls',
                method: 'GET',
                webContentsId: 1,
            },
            vi.fn(),
        );
        release();
        await service.flushMaintenance();
        expect(fs.existsSync(playlist)).toBe(true);
    });
    it('does not perform synchronous recursive walks or removals during deferred construction', async () => {
        const walk = vi.spyOn(fs, 'readdirSync');
        const remove = vi.spyOn(fs, 'rmSync');
        service = create();
        expect(walk).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        service.flush();
        await service.flushMaintenance();
    });
    it('evicts old artwork asynchronously using actual bytes and the same ninety-percent target', async () => {
        const one = artwork('old-one', 30 * 1048576);
        const two = artwork('old-two', 30 * 1048576);
        service = create();
        service.enforceLimit();
        await service.flushMaintenance();
        expect(Number(fs.existsSync(one.file)) + Number(fs.existsSync(two.file))).toBe(1);
    });
    it('keeps an artwork touched while its asynchronous scan is paused', async () => {
        const image = artwork('touched', 51 * 1048576);
        service = create();
        const nativeStat = fs.promises.stat;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        let started!: () => void;
        const entered = new Promise<void>((resolve) => {
            started = resolve;
        });
        vi.spyOn(fs.promises, 'stat').mockImplementation(async (file: any, options?: any) => {
            if (String(file) === image.file) {
                started();
                await gate;
            }
            return nativeStat(file, options) as any;
        });
        service.enforceLimit();
        await entered;
        expect(service.getArtPath(image.url)).toBe(image.file);
        release();
        await service.flushMaintenance();
        expect(fs.existsSync(image.file)).toBe(true);
    });
    it('does not resurrect cleared files when maintenance is cancelled during scanning', async () => {
        const image = artwork('clear-race', 51 * 1048576);
        service = create();
        const nativeStat = fs.promises.stat;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        let started!: () => void;
        const entered = new Promise<void>((resolve) => {
            started = resolve;
        });
        vi.spyOn(fs.promises, 'stat').mockImplementation(async (file: any, options?: any) => {
            if (String(file) === image.file) {
                started();
                await gate;
            }
            return nativeStat(file, options) as any;
        });
        service.enforceLimit();
        await entered;
        service.clearAll();
        release();
        await service.flushMaintenance();
        expect(fs.existsSync(image.file)).toBe(false);
    });
});
