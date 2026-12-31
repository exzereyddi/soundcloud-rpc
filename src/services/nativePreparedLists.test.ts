import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installNativePreparedLists } from './nativePreparedLists';

describe('native prepared list controller', () => {
    let page: any;
    let location: { pathname: string; origin: string };
    let view: any;
    let events: Map<string, () => void>;
    let moduleCache: any;
    beforeEach(() => {
        vi.useFakeTimers();
        events = new Map();
        location = { pathname: '/you/likes', origin: 'https://soundcloud.com' };
        class FixtureElement {
            isConnected = true;
            classList = { contains: () => true };
            closest(selector: string): unknown {
                return selector.includes('sidebar') ? null : this;
            }
        }
        let count = 24;
        const models = Array(328);
        view = {
            el: new FixtureElement(),
            disposed: false,
            options: { maxDisplay: 0 },
            collection: { models, isFullyPopulated: vi.fn(() => true) },
            getModelsToRender: () => view.collection.models,
            getLength: () => count,
            setDisplayedItems: vi.fn((value: number) => {
                count = value;
            }),
        };
        const runtime = {
            c: {
                arbitraryModuleId: {
                    exports: {
                        _events: {
                            'scroll:debounced': [{ context: view }],
                            'resize:y:debounced': [{ ctx: view }],
                        },
                    },
                },
            },
        };
        moduleCache = runtime.c;
        const chunks: any[] = [];
        chunks.push = vi.fn((chunk: any) => {
            chunk[2](runtime);
            return 1;
        });
        page = { webpackJsonp: chunks };
        vi.stubGlobal('window', page);
        vi.stubGlobal('Element', FixtureElement);
        vi.stubGlobal('location', location);
        vi.stubGlobal('history', { pushState: vi.fn(), replaceState: vi.fn() });
        vi.stubGlobal('addEventListener', (name: string, handler: () => void) => events.set(name, handler));
        vi.stubGlobal('requestAnimationFrame', (callback: () => void) => setTimeout(callback, 16));
    });
    afterEach(() => {
        events.get('pagehide')?.();
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });
    it('suspends prepared rendering when page saving is disabled and resumes on enable', async () => {
        page.soundcloudAPI = { getPageCachePreferences: vi.fn(async () => ({ cachePagesEnabled: false })) };
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(500);
        expect(view.setDisplayedItems).not.toHaveBeenCalled();
        (events.get('sc-page-cache-preferences') as unknown as (e: unknown) => void)({
            detail: { cachePagesEnabled: true },
        });
        await vi.advanceTimersByTimeAsync(1000);
        expect(view.getLength()).toBe(328);
    });
    it('yields between small chunks so a deep list cannot monopolize its first rendering frame', async () => {
        view.collection.models = Array(5000);
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(16);
        expect(view.setDisplayedItems.mock.calls[0][0]).toBe(32);
        await vi.advanceTimersByTimeAsync(3000);
        let previous = 24;
        for (const [count] of view.setDisplayedItems.mock.calls) {
            expect(count - previous).toBeLessThanOrEqual(64);
            previous = count;
        }
        expect(view.getLength()).toBe(5000);
    });
    it('shrinks expensive batches to approximately twelve milliseconds of native work', async () => {
        let time = 0,
            count = 24;
        vi.stubGlobal('performance', { now: () => time });
        view.collection.models = Array(1100);
        view.getLength = () => count;
        view.setDisplayedItems.mockImplementation((next: number) => {
            time += (next - count) * 10;
            count = next;
        });
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(3000);
        const sizes = view.setDisplayedItems.mock.calls.map(
            ([n]: [number], i: number, calls: any[]) => n - (i ? calls[i - 1][0] : 24),
        );
        expect(sizes[0]).toBe(8);
        expect(sizes[1]).toBe(1);
        expect(Math.max(...sizes.slice(1))).toBe(1);
        expect(count).toBe(1100);
    });
    it('inspects unchanged module exports once while continuing to observe live subscribers', async () => {
        const source = moduleCache.arbitraryModuleId.exports;
        const ownKeys = vi.fn(() => Reflect.ownKeys(source));
        moduleCache.arbitraryModuleId.exports = new Proxy(source, { ownKeys });
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(2000);
        expect(ownKeys).toHaveBeenCalledTimes(1);
        view.collection.models = Array(5000);
        await vi.advanceTimersByTimeAsync(2000);
        expect(view.getLength()).toBe(5000);
        expect(ownKeys).toHaveBeenCalledTimes(1);
    });
    it('rediscovers a module whose export object was replaced', async () => {
        const source = moduleCache.arbitraryModuleId.exports;
        moduleCache.arbitraryModuleId.exports = {};
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(500);
        expect(view.setDisplayedItems).not.toHaveBeenCalled();
        moduleCache.arbitraryModuleId.exports = source;
        await vi.advanceTimersByTimeAsync(1000);
        expect(view.getLength()).toBe(328);
    });
    it('observes an event bus initialized after its namespace module was cached', async () => {
        const source = moduleCache.arbitraryModuleId.exports;
        const bus: any = {};
        moduleCache.arbitraryModuleId.exports = { default: bus };
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(500);
        expect(view.setDisplayedItems).not.toHaveBeenCalled();
        bus._events = source._events;
        await vi.advanceTimersByTimeAsync(1000);
        expect(view.getLength()).toBe(328);
    });
    it('renders a prepared 5000-record library without fetching or scrolling', async () => {
        view.collection.models = Array(5000);
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(5000);
        expect(view.getLength()).toBe(5000);
        expect(view.setDisplayedItems).toHaveBeenLastCalledWith(5000);
    });
    it('pauses native hydration while hidden and resumes once visible without a timer backlog', async () => {
        const visibility: { hidden: boolean; addEventListener: (name: string, handler: () => void) => void } = {
            hidden: true,
            addEventListener: (name, handler) => events.set(name, handler),
        };
        vi.stubGlobal('document', visibility);
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(view.setDisplayedItems).not.toHaveBeenCalled();
        expect(page.__scNativePreparedStats.polls).toBe(0);
        visibility.hidden = false;
        events.get('visibilitychange')?.();
        await vi.advanceTimersByTimeAsync(500);
        expect(view.getLength()).toBe(328);
        expect(page.__scNativePreparedStats.batches).toBe(7);
    });
    it('hydrates a retained Feed immediately after entering its SSR page without waiting for a fresh API response', async () => {
        location.pathname = '/feed';
        view.collection.isFullyPopulated.mockReturnValue(false);
        page.soundcloudAPI = { hasPreparedFeed: vi.fn(async () => true) };
        view.collection.models = Array(16);
        view.fetchNextPage = vi.fn(async () => {
            view.collection.models = Array(328);
            view.collection.isFullyPopulated.mockReturnValue(true);
        });
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(1000);
        expect(page.soundcloudAPI.hasPreparedFeed).toHaveBeenCalledTimes(1);
        expect(view.fetchNextPage).toHaveBeenCalledTimes(1);
        expect(view.getLength()).toBe(328);
    });
    it('retries Feed readiness until the authenticated identity is available', async () => {
        location.pathname = '/feed';
        view.collection.isFullyPopulated.mockReturnValue(false);
        view.collection.models = Array(16);
        page.soundcloudAPI = { hasPreparedFeed: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true) };
        view.fetchNextPage = vi.fn(async () => {
            view.collection.models = Array(5000);
            view.collection.isFullyPopulated.mockReturnValue(true);
        });
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(5000);
        expect(page.soundcloudAPI.hasPreparedFeed).toHaveBeenCalledTimes(2);
        expect(view.getLength()).toBe(5000);
        expect(view.fetchNextPage).toHaveBeenCalledTimes(1);
    });
    it('hydrates saved likes on the first SPA entry even when their ready notice belonged to the previous route', async () => {
        location.pathname = '/artist/tracks';
        view.collection.url = 'https://api-v2.soundcloud.com/users/42/tracks';
        view.collection.models = Array(24);
        view.collection.isFullyPopulated.mockReturnValue(false);
        page.soundcloudAPI = { hasPreparedLikes: vi.fn(async () => true) };
        view.fetchNextPage = vi.fn(async () => {
            view.collection.models = Array(328);
            view.collection.isFullyPopulated.mockReturnValue(true);
        });
        installNativePreparedLists();
        page.__scPrepareNativeLists('/users/42/track_likes');
        await vi.advanceTimersByTimeAsync(500);
        expect(view.fetchNextPage).not.toHaveBeenCalled();
        location.pathname = '/you/likes';
        view.collection = { url: '/users/42/track_likes', models: Array(24), isFullyPopulated: vi.fn(() => false) };
        events.get('popstate')?.();
        await vi.advanceTimersByTimeAsync(1000);
        expect(page.soundcloudAPI.hasPreparedLikes).toHaveBeenCalledWith(
            'https://api-v2.soundcloud.com/users/42/track_likes',
        );
        expect(view.fetchNextPage).toHaveBeenCalledTimes(1);
        expect(view.getLength()).toBe(328);
    });
    it.each(['/undefined', 'undefined', 'https://api-v2.soundcloud.com/undefined'])(
        'resolves native personal likes owner sentinel %s through the identity-scoped bridge',
        async (url) => {
            view.collection.url = url;
            view.collection.models = Array(24);
            view.collection.isFullyPopulated.mockReturnValue(false);
            page.soundcloudAPI = { hasPreparedLikes: vi.fn(async () => true) };
            view.fetchNextPage = vi.fn(async () => {
                view.collection.models = Array(328);
                view.collection.isFullyPopulated.mockReturnValue(true);
            });
            installNativePreparedLists();
            await vi.advanceTimersByTimeAsync(1000);
            expect(page.soundcloudAPI.hasPreparedLikes).toHaveBeenCalledWith(
                'https://api-v2.soundcloud.com/users/self/track_likes',
            );
            expect(view.fetchNextPage).toHaveBeenCalledTimes(1);
            expect(view.getLength()).toBe(328);
        },
    );
    it('waits for a late native likes view and retries readiness while identity is being restored', async () => {
        view.el.isConnected = false;
        view.collection.url = '/users/42/track_likes';
        view.collection.models = Array(24);
        view.collection.isFullyPopulated.mockReturnValue(false);
        page.soundcloudAPI = { hasPreparedLikes: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true) };
        view.fetchNextPage = vi.fn(async () => {
            view.collection.models = Array(328);
            view.collection.isFullyPopulated.mockReturnValue(true);
        });
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(1000);
        expect(page.soundcloudAPI.hasPreparedLikes).not.toHaveBeenCalled();
        view.el.isConnected = true;
        await vi.advanceTimersByTimeAsync(500);
        expect(view.fetchNextPage).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1500);
        expect(page.soundcloudAPI.hasPreparedLikes).toHaveBeenCalledTimes(2);
        expect(view.fetchNextPage).toHaveBeenCalledTimes(1);
        expect(view.getLength()).toBe(328);
    });
    it('ignores a saved likes readiness reply after navigating away', async () => {
        let ready: (value: boolean) => void = () => {};
        view.collection.url = '/users/42/track_likes';
        view.collection.models = Array(24);
        view.collection.isFullyPopulated.mockReturnValue(false);
        view.fetchNextPage = vi.fn(async () => {});
        page.soundcloudAPI = {
            hasPreparedLikes: vi.fn(
                () =>
                    new Promise<boolean>((resolve) => {
                        ready = resolve;
                    }),
            ),
        };
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(250);
        location.pathname = '/artist/tracks';
        events.get('popstate')?.();
        ready(true);
        await vi.advanceTimersByTimeAsync(1000);
        expect(view.fetchNextPage).not.toHaveBeenCalled();
        expect(page.__scNativePreparedStats.hydrated).toBe(0);
    });
    it('does not apply readiness for a previous native collection owner', async () => {
        let oldReady: (value: boolean) => void = () => {};
        view.collection.url = '/users/42/track_likes';
        view.collection.models = Array(24);
        view.collection.isFullyPopulated.mockReturnValue(false);
        view.fetchNextPage = vi.fn(async () => {});
        page.soundcloudAPI = {
            hasPreparedLikes: vi.fn((url: string) =>
                url.includes('/42/')
                    ? new Promise<boolean>((resolve) => {
                          oldReady = resolve;
                      })
                    : Promise.resolve(false),
            ),
        };
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(250);
        view.collection = { url: '/users/43/track_likes', models: Array(24), isFullyPopulated: vi.fn(() => false) };
        await vi.advanceTimersByTimeAsync(250);
        oldReady(true);
        await vi.advanceTimersByTimeAsync(750);
        expect(page.soundcloudAPI.hasPreparedLikes).toHaveBeenCalledWith(
            'https://api-v2.soundcloud.com/users/43/track_likes',
        );
        expect(view.fetchNextPage).not.toHaveBeenCalled();
    });
    it.each(['/users/42/tracks', '/search?q=liked', 'https://other.invalid/users/42/track_likes'])(
        'does not probe unrelated or untrusted native collection %s',
        async (url) => {
            view.collection.url = url;
            view.collection.models = Array(24);
            view.collection.isFullyPopulated.mockReturnValue(false);
            page.soundcloudAPI = { hasPreparedLikes: vi.fn(async () => true) };
            view.fetchNextPage = vi.fn(async () => {});
            installNativePreparedLists();
            await vi.advanceTimersByTimeAsync(1000);
            expect(page.soundcloudAPI.hasPreparedLikes).not.toHaveBeenCalled();
            expect(view.fetchNextPage).not.toHaveBeenCalled();
        },
    );
    it('uses the original native renderer in batches without scrolling or fetching', async () => {
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(500);
        expect(view.setDisplayedItems.mock.calls.map(([n]: [number]) => n)).toEqual([72, 120, 168, 216, 264, 312, 328]);
        expect(page.__scNativePreparedStats).toMatchObject({
            viewsPrepared: 1,
            batches: 7,
            rendered: 304,
            runtimeReady: 1,
        });
        page.__scRenderPreparedResponse(
            'https://api-v2.soundcloud.com/users/42/track_likes',
            '{"collection":[],"next_href":null}',
        );
        await vi.advanceTimersByTimeAsync(500);
        expect(view.setDisplayedItems).toHaveBeenCalledTimes(7);
    });
    it('keeps discovered native views when an unrelated module refuses property inspection', async () => {
        moduleCache.unrelated = {
            exports: new Proxy(
                {},
                {
                    ownKeys() {
                        throw new Error('restricted module');
                    },
                },
            ),
        };
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(500);
        expect(view.getLength()).toBe(328);
        expect(page.__scNativePreparedStats.discoveryErrors).toBeGreaterThan(0);
    });
    it('waits for native collection completion before rendering already loaded models', async () => {
        view.collection.isFullyPopulated.mockReturnValue(false);
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(500);
        expect(view.setDisplayedItems).not.toHaveBeenCalled();
        view.collection.isFullyPopulated.mockReturnValue(true);
        await vi.advanceTimersByTimeAsync(500);
        expect(view.getLength()).toBe(328);
    });
    it.each([
        '/artist',
        '/artist/tracks',
        '/artist/albums',
        '/artist/sets',
        '/artist/reposts',
        '/artist/followers',
        '/you/following',
        '/stream',
        '/search',
    ])('prepares fully loaded native lists on %s', async (path) => {
        location.pathname = path;
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(500);
        expect(view.getLength()).toBe(328);
    });
    it('fills an incomplete native collection after a completed background snapshot without reloading', async () => {
        view.collection.isFullyPopulated.mockReturnValue(false);
        view.fetchNextPage = vi.fn(async () => {
            view.collection.isFullyPopulated.mockReturnValue(true);
        });
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(500);
        expect(view.fetchNextPage).not.toHaveBeenCalled();
        page.__scPrepareNativeLists('/users/42/track_likes');
        await vi.advanceTimersByTimeAsync(1000);
        expect(view.fetchNextPage).toHaveBeenCalledTimes(1);
        expect(view.getLength()).toBe(328);
    });
    it('does not fetch an unrelated list when another snapshot finishes in the background', async () => {
        view.collection.isFullyPopulated.mockReturnValue(false);
        view.fetchNextPage = vi.fn(async () => {});
        installNativePreparedLists();
        page.__scPrepareNativeLists('/users/43/tracks');
        await vi.advanceTimersByTimeAsync(1000);
        expect(view.fetchNextPage).not.toHaveBeenCalled();
    });
    it('prepares a reused native controller after its route and model array change', async () => {
        location.pathname = '/artist/tracks';
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(500);
        view.setDisplayedItems(24);
        view.collection.models = Array(328);
        location.pathname = '/artist/albums';
        events.get('popstate')?.();
        await vi.advanceTimersByTimeAsync(500);
        expect(view.getLength()).toBe(328);
        expect(page.__scNativePreparedStats.viewsPrepared).toBe(2);
    });
    it.each(['/stream', '/feed'])(
        'renders a prepared prefix on %s without marking the infinite native collection complete',
        async (path) => {
            location.pathname = path;
            view.collection.isFullyPopulated.mockReturnValue(false);
            view.getModelsToRender = () => Array(200);
            installNativePreparedLists();
            page.__scRenderPreparedResponse(
                'https://api-v2.soundcloud.com/stream',
                JSON.stringify({
                    collection: Array(200).fill({}),
                    next_href: 'https://api-v2.soundcloud.com/stream?cursor=more',
                }),
            );
            await vi.advanceTimersByTimeAsync(500);
            expect(view.getLength()).toBe(200);
            expect(view.collection.isFullyPopulated()).toBe(false);
        },
    );
    it.each(['sidebar', 'maxDisplay', 'disconnected', 'disposed', 'tooMany'])(
        'leaves excluded native views unchanged: %s',
        async (mode) => {
            if (mode === 'sidebar')
                view.el.closest = (selector: string) => (selector.includes('sidebar') ? view.el : view.el);
            if (mode === 'maxDisplay') view.options.maxDisplay = 48;
            if (mode === 'disconnected') view.el.isConnected = false;
            if (mode === 'disposed') view.disposed = true;
            if (mode === 'tooMany') view.getModelsToRender = () => Array(20001);
            installNativePreparedLists();
            await vi.advanceTimersByTimeAsync(15000);
            expect(view.setDisplayedItems).not.toHaveBeenCalled();
        },
    );
    it('stops queued frames immediately after a route change', async () => {
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(16);
        expect(view.setDisplayedItems).toHaveBeenCalledTimes(1);
        location.pathname = '/discover';
        history.pushState({}, '', '/discover');
        await vi.advanceTimersByTimeAsync(1000);
        expect(view.setDisplayedItems).toHaveBeenCalledTimes(1);
    });
    it('stops after the bounded retry window if the native runtime is not ready', async () => {
        page.webpackJsonp = undefined;
        installNativePreparedLists();
        await vi.advanceTimersByTimeAsync(16000);
        const polls = page.__scNativePreparedStats.polls;
        await vi.advanceTimersByTimeAsync(16000);
        expect(page.__scNativePreparedStats.polls).toBe(polls);
        expect(view.setDisplayedItems).not.toHaveBeenCalled();
    });
});
