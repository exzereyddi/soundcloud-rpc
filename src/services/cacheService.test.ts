import { describe, expect, it, vi } from 'vitest';
import * as os from 'os';
import { protocol } from 'electron';
import { apiCacheKey, hlsFolderName, trackPermalinkPath } from './cacheService';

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
