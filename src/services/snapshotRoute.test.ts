import { describe, expect, it } from 'vitest';
import { shouldPrepareSnapshot } from './snapshotRoute';
describe('visible snapshot preparation scope', () => {
    it.each([
        ['/feed', '/stream?limit=10', true],
        ['/artist/tracks', '/users/42/tracks?limit=10', true],
        ['/artist/tracks', '/users/42/followings?limit=3', false],
        ['/artist/tracks', '/users/42/comments?limit=12', false],
        ['/artist/reposts', '/stream/users/42/reposts?limit=10', true],
        ['/artist/following', '/users/42/followings?limit=12', true],
        ['/artist/followers', '/users/42/followers?limit=12', true],
        ['/you/likes', '/users/42/track_likes?limit=24', true],
        ['/you/likes', '/users/42/track_likes?limit=10', true],
        ['/artist', '/users/42/tracks?limit=10', true],
        ['/artist/albums', '/users/42/albums?limit=10', true],
        ['/artist/sets', '/users/42/playlists?limit=10', true],
        ['/settings', '/me', false],
    ])('%s limits preparation of %s', (route, endpoint, expected) => {
        expect(
            shouldPrepareSnapshot('https://soundcloud.com' + route, 'https://api-v2.soundcloud.com' + endpoint),
        ).toBe(expected);
    });
});
