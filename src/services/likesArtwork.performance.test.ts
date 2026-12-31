import { afterEach, describe, expect, it, vi } from 'vitest';
import { installLikesArtwork } from './likesArtwork';

describe('incremental nearby artwork scans', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });
    it.each([
        ['/you/likes', '/users/42/track_likes'],
        ['/stream', '/stream'],
        ['/artist/tracks', '/users/42/tracks'],
        ['/artist/albums', '/users/42/albums'],
        ['/artist/reposts', '/users/42/track_and_playlist_reposts'],
        ['/artist/track', '/tracks/42/related'],
    ])('bounds nearby artwork work on %s using %s', async (route, endpoint) => {
        vi.useFakeTimers();
        let mutations: (records: any[]) => void = () => {};
        let intersections: (entries: any[]) => void = () => {};
        const observe = vi.fn();
        const unobserve = vi.fn();
        let rects = 0;
        class FixtureElement {
            isConnected = true;
            parentElement: any = null;
            style = { backgroundImage: '', opacity: '' };
            classList = { add: vi.fn() };
            closest(_selector: string): any {
                return null;
            }
            querySelector(_selector: string): any {
                return null;
            }
            querySelectorAll(_selector: string): any[] {
                return [];
            }
            contains(_element: unknown): boolean {
                return true;
            }
        }
        const tiles = Array.from({ length: 1000 }, (_, i) => {
            const tile = new FixtureElement();
            const link = new FixtureElement() as FixtureElement & { href: string };
            const art = new FixtureElement() as FixtureElement & { getBoundingClientRect: () => unknown };
            link.href = 'https://soundcloud.com/artist/track-' + i;
            link.closest = () => tile;
            art.closest = () => tile;
            tile.closest = () => tile;
            art.parentElement = tile;
            art.getBoundingClientRect = () => {
                rects++;
                return { width: 200, top: 100, bottom: 300 };
            };
            tile.querySelector = (selector) => (selector.includes('.image__full') ? art : link);
            tile.querySelectorAll = (selector) => (selector.startsWith('a.') ? [link] : []);
            return { tile, link, art };
        });
        const documentQueries = vi.fn(() => tiles.map((item) => item.link));
        const page: any = {};
        vi.stubGlobal('Element', FixtureElement);
        vi.stubGlobal('window', page);
        vi.stubGlobal('document', { querySelectorAll: documentQueries, addEventListener: vi.fn() });
        vi.stubGlobal('location', { pathname: route, href: 'https://soundcloud.com' + route });
        vi.stubGlobal('innerHeight', 800);
        vi.stubGlobal('devicePixelRatio', 1);
        vi.stubGlobal('addEventListener', vi.fn());
        const images: any[] = [];
        vi.stubGlobal(
            'Image',
            class {
                onload: any;
                onerror: any;
                src = '';
                constructor() {
                    images.push(this);
                }
            },
        );
        vi.stubGlobal(
            'IntersectionObserver',
            class {
                constructor(callback: typeof intersections) {
                    intersections = callback;
                }
                observe = observe;
                unobserve = unobserve;
            },
        );
        vi.stubGlobal(
            'MutationObserver',
            class {
                constructor(callback: typeof mutations) {
                    mutations = callback;
                }
                observe = vi.fn();
            },
        );
        installLikesArtwork();
        expect(observe).toHaveBeenCalledTimes(1000);
        const metadata = JSON.stringify({
            collection: tiles.map((_item, i) => ({
                track: {
                    permalink_url: 'https://soundcloud.com/artist/track-' + i,
                    artwork_url: 'https://i1.sndcdn.com/artworks-' + i + '-large.jpg',
                },
            })),
        });
        for (const invalid of [
            'https://evil.test' + endpoint,
            'https://api-v2.soundcloud.com/me',
            'https://api-v2.soundcloud.com/users/42/tracks/private',
        ]) {
            page.__scConsumeArtworkResponse(invalid, metadata);
        }
        intersections(tiles.slice(0, 4).map(({ tile }) => ({ target: tile, isIntersecting: true })));
        await vi.advanceTimersByTimeAsync(20);
        expect(rects).toBe(0);
        page.__scConsumeArtworkResponse('https://api-v2.soundcloud.com' + endpoint, metadata);
        await vi.advanceTimersByTimeAsync(20);
        expect(rects).toBe(4);
        expect(documentQueries).toHaveBeenCalledTimes(1);
        mutations([{ type: 'attributes', attributeName: 'style', target: new FixtureElement() }]);
        await vi.advanceTimersByTimeAsync(30);
        expect(rects).toBe(4);
        expect(documentQueries).toHaveBeenCalledTimes(1);
        intersections([{ target: tiles[4].tile, isIntersecting: true }]);
        await vi.advanceTimersByTimeAsync(20);
        expect(rects).toBe(9); // Four existing nearby cards plus the newly nearby card.
        tiles[0].tile.isConnected = false;
        mutations([{ type: 'childList', target: new FixtureElement(), addedNodes: [], removedNodes: [tiles[0].tile] }]);
        expect(unobserve).toHaveBeenCalledWith(tiles[0].tile);
        intersections([
            ...tiles.slice(1, 5).map(({ tile }) => ({ target: tile, isIntersecting: false })),
            ...tiles.slice(10, 20).map(({ tile }) => ({ target: tile, isIntersecting: true })),
        ]);
        await vi.advanceTimersByTimeAsync(20);
        expect(images).toHaveLength(6);
        expect(page.__scLikesArtworkStats.queued).toBe(9);
        intersections([
            ...tiles.slice(10, 20).map(({ tile }) => ({ target: tile, isIntersecting: false })),
            ...tiles.slice(20, 30).map(({ tile }) => ({ target: tile, isIntersecting: true })),
        ]);
        await vi.advanceTimersByTimeAsync(20);
        expect(page.__scLikesArtworkStats.queued).toBe(10);
        images[0].onload();
        expect(images[6].src).toContain('artworks-20-');
    });
});
