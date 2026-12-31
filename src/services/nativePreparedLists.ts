/** Ask only the native list controller to render models it has already fully loaded. */
export function installNativePreparedLists(): void {
    type View = {
        el: Element;
        disposed?: boolean;
        options?: { maxDisplay?: number };
        collection?: { isFullyPopulated(): boolean; url?: string | (() => string); models?: unknown[] };
        getModelsToRender(): unknown[];
        getLength(): number;
        setDisplayedItems(count: number): void;
        fetchNextPage?(): PromiseLike<unknown>;
    };
    type Runtime = { c: Record<string, { exports?: unknown }> };
    const page = window as unknown as Window & {
        webpackJsonp?: unknown[];
        __scNativePreparedInstalled?: boolean;
        soundcloudAPI?: {
            getPageCachePreferences?(): Promise<{ cachePagesEnabled?: boolean } | null>;
            hasPreparedFeed?(): Promise<boolean>;
            hasPreparedLikes?(url: string): Promise<boolean>;
            registerNativeFeedAnchor?(anchors: string[]): Promise<number>;
            consumeNativeFeedAnchor?(token: number): Promise<boolean>;
        };
        __scRenderPreparedResponse?: (url: string, text: string) => void;
        __scPrepareNativeLists?: (path: string) => void;
        __scNativePreparedStats?: Record<string, number>;
    };
    if (page.__scNativePreparedInstalled) return;
    page.__scNativePreparedInstalled = true;
    const stats = {
        polls: 0,
        batches: 0,
        viewsPrepared: 0,
        rendered: 0,
        stopped: 0,
        runtimeReady: 0,
        hydrated: 0,
        readySignals: 0,
        readyMatches: 0,
        routeStops: 0,
        discoveryErrors: 0,
        feedAnchors: 0,
        cachedHydrated: 0,
        likesProbes: 0,
        likesReady: 0,
        hydrationMs: 0,
        renderMs: 0,
        maxBatchMs: 0,
    };
    page.__scNativePreparedStats = stats;
    let runtime: Runtime | null = null;
    const moduleBuses = new WeakMap<object, { exported: unknown; buses: unknown[] }>();
    let until = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let generation = 0;
    const states = new WeakMap<object, { running: boolean; completed: number }>();
    const owners = new WeakMap<object, { route: string; collection: unknown; models: unknown }>();
    const routeKey = () => location.pathname + (location.search ?? '');
    const hydrationPaths = new Set<string>();
    const partialPaths = new Map<string, number>();
    let feedTarget = 0;
    let feedProbeGeneration = -1;
    let feedProbePending = false;
    let feedProbeNextAt = 0;
    const loading = new WeakSet<object>();
    const verifiedFeed = new WeakSet<object>();
    const fetches = new WeakMap<object, number>();
    const likesReadiness = new WeakMap<
        object,
        { generation: number; collection: unknown; url: string; pending: boolean; ready: boolean; nextAt: number }
    >();
    let enabled = true;
    const route = () =>
        enabled &&
        location.origin === 'https://soundcloud.com' &&
        !/^\/(?:upload|settings|messages|notifications|login|logout|oauth)(?:\/|$)/.test(location.pathname);
    const boundedPath = (path: string) =>
        /^\/stream(?:\/users\/\d+(?:\/reposts)?)?$/.test(path) ||
        /^\/users\/\d+\/followers$/.test(path) ||
        /^\/search(?:\/(tracks|users|playlists|albums))?$/.test(path) ||
        path === '/me/play-history/tracks';
    function matches(view: View, path: string): boolean {
        try {
            const raw = typeof view.collection?.url === 'function' ? view.collection.url() : view.collection?.url;
            if (typeof raw === 'string') {
                const endpoint = new URL(raw, 'https://api-v2.soundcloud.com').pathname;
                if (endpoint !== '/undefined') return endpoint === path;
            }
        } catch {
            return false;
        }
        const section = location.pathname.split('/').filter(Boolean).at(-1);
        if (section === 'stream' || section === 'feed') return /^\/stream(?:\/users\/\d+(?:\/reposts)?)?$/.test(path);
        if (section === 'search') return /^\/search(?:\/|$)/.test(path);
        if (section === 'discover') return path === '/mixed-selections';
        if (section === 'history') return path === '/me/play-history/tracks';
        const suffix: Record<string, RegExp> = {
            likes: /\/(track_likes|likes)$/,
            tracks: /\/(tracks|popular-tracks)$/,
            albums: /\/albums$/,
            sets: /\/(playlists|playlists_without_albums)$/,
            reposts: /\/(reposts|track_and_playlist_reposts)$/,
            following: /\/followings$/,
            followers: /\/followers$/,
        };
        return suffix[section ?? '']?.test(path) ?? false;
    }
    function eligible(value: unknown): value is View {
        try {
            const view = value as View | null;
            const owner = view ? owners.get(view) : null;
            const currentModels = view?.collection?.models ?? view?.getModelsToRender?.();
            return (
                !!view &&
                (!owner ||
                    owner.route === routeKey() ||
                    owner.collection !== view.collection ||
                    owner.models !== currentModels) &&
                !view.disposed &&
                view.el instanceof Element &&
                view.el.isConnected &&
                view.el.classList.contains('lazyLoadingList') &&
                !view.el.closest('.l-sidebar,.sidebar,.sidebarContent,aside') &&
                !!view.el.closest('.l-main,main') &&
                view.options?.maxDisplay === 0 &&
                typeof view.setDisplayedItems === 'function' &&
                typeof view.getModelsToRender === 'function' &&
                typeof view.getLength === 'function' &&
                typeof view.collection?.isFullyPopulated === 'function'
            );
        } catch {
            return false;
        }
    }
    function captureRuntime(): void {
        if (runtime || !Array.isArray(page.webpackJsonp)) return;
        const id = 'sc_native_prepared_' + Date.now();
        const receive: any = (require: Runtime) => {
            runtime = require;
        };
        Object.defineProperty(receive, 'length', { value: 1 });
        receive[0] = [id];
        try {
            page.webpackJsonp.push([
                [id],
                {
                    [id]: (_module: unknown, _exports: unknown, require: Runtime) => {
                        runtime = require;
                    },
                },
                receive,
            ]);
        } catch {
            /* Missing/changed native runtime leaves normal list behavior intact. */
        }
        if (runtime) stats.runtimeReady = 1;
    }
    function views(): Set<View> {
        const found = new Set<View>();
        if (!runtime?.c) return found;
        for (const item of Object.values(runtime.c)) {
            try {
                const exported = item.exports;
                if (!exported || (typeof exported !== 'object' && typeof exported !== 'function')) continue;
                let cached = moduleBuses.get(item);
                if (!cached || cached.exported !== exported) {
                    const candidates: unknown[] = [exported];
                    // Cache module discovery, never live subscribers: new list owners on
                    // the same bus must still be found during each bounded polling turn.
                    for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(exported))) {
                        if ('value' in descriptor && descriptor.value && typeof descriptor.value === 'object')
                            candidates.push(descriptor.value);
                    }
                    cached = { exported, buses: candidates };
                    moduleBuses.set(item, cached);
                }
                for (const candidate of cached.buses) {
                    const events = Object.getOwnPropertyDescriptor(candidate, '_events')?.value;
                    if (!events || typeof events !== 'object') continue;
                    for (const [name, handlers] of Object.entries(events)) {
                        if (!/^(scroll:debounced|resize:y:debounced)$/.test(name)) continue;
                        for (const handler of Array.isArray(handlers) ? handlers : [handlers]) {
                            const context = handler?.context ?? handler?.ctx;
                            if (eligible(context)) {
                                const models = context.collection?.models ?? context.getModelsToRender();
                                const previous = owners.get(context);
                                if (
                                    previous &&
                                    (previous.collection !== context.collection || previous.models !== models)
                                ) {
                                    fetches.delete(context);
                                    verifiedFeed.delete(context);
                                    states.delete(context);
                                }
                                owners.set(context, { route: routeKey(), collection: context.collection, models });
                                found.add(context);
                            }
                        }
                    }
                }
            } catch {
                stats.discoveryErrors++;
            }
        }
        return found;
    }
    function probePreparedLikes(view: View): void {
        if (
            !/\/likes\/?$/.test(location.pathname) ||
            !page.soundcloudAPI?.hasPreparedLikes ||
            view.collection?.isFullyPopulated() === true ||
            view.getModelsToRender().length > 20000
        )
            return;
        let url: string;
        try {
            const raw = typeof view.collection?.url === 'function' ? view.collection.url() : view.collection?.url;
            if (typeof raw !== 'string' || raw.length > 16384) return;
            const parsed = new URL(raw, 'https://api-v2.soundcloud.com');
            // Resolve the native personal Likes sentinel only against the active identity.
            if (
                parsed.origin === 'https://api-v2.soundcloud.com' &&
                parsed.pathname === '/undefined' &&
                location.pathname === '/you/likes'
            )
                parsed.pathname = '/users/self/track_likes';
            if (
                parsed.origin !== 'https://api-v2.soundcloud.com' ||
                parsed.username ||
                parsed.password ||
                !/^\/users\/(?:\d+|self)\/(?:track_likes|likes)$/.test(parsed.pathname) ||
                (parsed.pathname.includes('/self/') && location.pathname !== '/you/likes')
            )
                return;
            url = parsed.href;
        } catch {
            return;
        }
        let state = likesReadiness.get(view);
        if (!state || state.generation !== generation || state.collection !== view.collection || state.url !== url) {
            state = { generation, collection: view.collection, url, pending: false, ready: false, nextAt: 0 };
            likesReadiness.set(view, state);
        }
        if (state.pending || state.ready || Date.now() < state.nextAt) return;
        state.pending = true;
        stats.likesProbes++;
        const request = state;
        const ticket = generation;
        const requestRoute = routeKey();
        void page.soundcloudAPI
            .hasPreparedLikes(url)
            .then((ready) => {
                if (
                    ticket !== generation ||
                    requestRoute !== routeKey() ||
                    likesReadiness.get(view) !== request ||
                    view.collection !== request.collection ||
                    !eligible(view) ||
                    Date.now() >= until
                )
                    return;
                request.ready = ready === true;
                if (!request.ready) return;
                // Readiness may have been announced before this SPA view existed. Probe the
                // actual collection owner on entry instead of requiring a new API response.
                hydrationPaths.add(new URL(request.url).pathname);
                stats.likesReady++;
                if (!timer) poll();
            })
            .catch(() => undefined)
            .finally(() => {
                request.pending = false;
                request.nextAt = Date.now() + 750;
            });
    }
    function render(view: View): void {
        probePreparedLikes(view);
        const feed = /^\/(?:stream|feed)\/?$/.test(location.pathname);
        const preparedTarget = Math.max(
            [...partialPaths].find(([path]) => matches(view, path))?.[1] ?? 0,
            feed ? feedTarget : 0,
        );
        const hydrationRequested = [...hydrationPaths].some((path) => matches(view, path));
        if (hydrationRequested) stats.readyMatches++;
        const prefixReady =
            (feed && verifiedFeed.has(view)) ||
            (preparedTarget > 0 &&
                (view.getModelsToRender().length >= preparedTarget ||
                    (!hydrationRequested && preparedTarget >= 64) ||
                    (fetches.get(view) ?? 0) >= 8));
        if (view.collection?.isFullyPopulated() !== true && !prefixReady) {
            if (
                !hydrationRequested ||
                loading.has(view) ||
                typeof view.fetchNextPage !== 'function' ||
                (fetches.get(view) ?? 0) >= 100 ||
                view.getModelsToRender().length > 20000
            )
                return;
            loading.add(view);
            fetches.set(view, (fetches.get(view) ?? 0) + 1);
            const hydrationTicket = generation;
            const hydrationRoute = routeKey();
            try {
                void (async () => {
                    let token = 0;
                    if (feed && page.soundcloudAPI?.registerNativeFeedAnchor) {
                        const anchors = (view.collection?.models ?? view.getModelsToRender())
                            .map((model: any) => {
                                try {
                                    return model?.get?.('uuid') ?? model?.attributes?.uuid ?? model?.uuid ?? model?.id;
                                } catch {
                                    return undefined;
                                }
                            })
                            .filter((id: unknown): id is string => typeof id === 'string' && id.length <= 256);
                        stats.feedAnchors = anchors.length;
                        if (anchors.length) token = await page.soundcloudAPI.registerNativeFeedAnchor(anchors);
                    }
                    if (
                        hydrationTicket !== generation ||
                        hydrationRoute !== routeKey() ||
                        !eligible(view) ||
                        !route() ||
                        Date.now() >= until
                    )
                        return;
                    const started = performance.now();
                    await view.fetchNextPage!();
                    stats.hydrated++;
                    stats.hydrationMs += Math.round(performance.now() - started);
                    if (token && (await page.soundcloudAPI?.consumeNativeFeedAnchor?.(token))) {
                        verifiedFeed.add(view);
                        stats.cachedHydrated++;
                    }
                })()
                    .catch(() => {
                        fetches.set(view, 100);
                    })
                    .finally(() => loading.delete(view));
            } catch {
                loading.delete(view);
                fetches.set(view, 100);
            }
            return;
        }
        const target = view.getModelsToRender().length;
        if (target < 1 || target > 20000) return;
        let state = states.get(view);
        if (!state) {
            state = { running: false, completed: 0 };
            states.set(view, state);
        }
        if (state.running || view.getLength() >= target) return;
        state.running = true;
        const ticket = generation;
        const routeAtStart = routeKey();
        const adaptive = target > 1000;
        let batchSize = adaptive ? 8 : 48;
        function batch(): void {
            if (
                (typeof document !== 'undefined' && document.hidden) ||
                ticket !== generation ||
                routeKey() !== routeAtStart ||
                !route() ||
                !eligible(view)
            ) {
                state!.running = false;
                stats.stopped++;
                return;
            }
            try {
                const models = view.getModelsToRender().length;
                if (models > 20000 || models !== target) {
                    state!.running = false;
                    return;
                }
                const before = view.getLength();
                const started = performance.now();
                view.setDisplayedItems(Math.min(target, before + batchSize));
                const after = view.getLength();
                const elapsed = performance.now() - started;
                stats.renderMs += Math.round(elapsed);
                stats.maxBatchMs = Math.max(stats.maxBatchMs, Math.round(elapsed));
                stats.batches++;
                stats.rendered += Math.max(0, after - before);
                if (after >= target) {
                    state!.running = false;
                    state!.completed = target;
                    stats.viewsPrepared++;
                    return;
                }
                if (after <= before) {
                    state!.running = false;
                    return;
                }
                if (adaptive) {
                    // Bound expensive native work rather than assuming every card
                    // costs the same. Macrotask yields let input, images and paint run
                    // without an extra full-frame delay for every tiny chunk.
                    batchSize = Math.max(
                        1,
                        Math.min(64, batchSize * 2, Math.floor((batchSize * 12) / Math.max(1, elapsed))),
                    );
                    setTimeout(batch, 0);
                } else requestAnimationFrame(batch);
            } catch {
                state!.running = false;
                stats.stopped++;
            }
        }
        requestAnimationFrame(batch);
    }
    function stop(): void {
        generation++;
        stats.routeStops++;
        if (timer) clearTimeout(timer);
        timer = null;
        until = 0;
        hydrationPaths.clear();
        partialPaths.clear();
        feedTarget = 0;
    }
    function probePreparedFeed(): void {
        if (
            /^\/(?:stream|feed)\/?$/.test(location.pathname) &&
            feedProbeGeneration !== generation &&
            !feedProbePending &&
            Date.now() >= feedProbeNextAt &&
            page.soundcloudAPI?.hasPreparedFeed
        ) {
            feedProbePending = true;
            const ticket = generation;
            void page.soundcloudAPI
                .hasPreparedFeed()
                .then((ready) => {
                    if (!ready || ticket !== generation || !route()) return;
                    feedProbeGeneration = generation;
                    hydrationPaths.add('/stream');
                    feedTarget = Math.max(feedTarget, 200);
                    if (!timer) poll();
                })
                .catch(() => undefined)
                .finally(() => {
                    feedProbePending = false;
                    feedProbeNextAt = Date.now() + 750;
                });
        }
    }
    function poll(): void {
        timer = null;
        if ((typeof document !== 'undefined' && document.hidden) || !route() || Date.now() >= until) return;
        stats.polls++;
        probePreparedFeed();
        try {
            captureRuntime();
            for (const view of views()) render(view);
        } catch {
            /* Optional optimization is fail-closed. */
        }
        timer = setTimeout(poll, 250);
    }
    function arm(): void {
        if (!route()) return;
        until = Date.now() + 15000;
        if (!timer) poll();
    }
    page.__scRenderPreparedResponse = (raw, text) => {
        try {
            const url = new URL(raw);
            if (url.origin !== 'https://api-v2.soundcloud.com' || text.length > 128 * 1024 * 1024) return;
            const data = JSON.parse(text);
            if (
                boundedPath(url.pathname) &&
                Array.isArray(data.collection) &&
                typeof data.next_href === 'string' &&
                data.collection.length
            ) {
                partialPaths.set(url.pathname, Math.max(partialPaths.get(url.pathname) ?? 0, data.collection.length));
                while (partialPaths.size > 16) partialPaths.delete(partialPaths.keys().next().value!);
                arm();
            }
            if (
                /^\/stream(?:\/users\/\d+(?:\/reposts)?)?$/.test(url.pathname) &&
                /^\/(?:stream|feed)\/?$/.test(location.pathname) &&
                Array.isArray(data.collection)
            ) {
                feedTarget = Math.max(feedTarget, data.collection.length);
                arm();
            }
            if (Array.isArray(data.collection) && data.next_href === null) arm();
        } catch {
            /* Never alter native API processing. */
        }
    };
    page.__scPrepareNativeLists = (path) => {
        stats.readySignals++;
        if (
            typeof path !== 'string' ||
            path.length > 1024 ||
            !/^\/(?:users\/\d+\/|stream(?:\/|$)|tracks\/\d+\/|search(?:\/|$)|mixed-selections$|me\/play-history\/tracks$)/.test(
                path,
            )
        )
            return;
        hydrationPaths.add(path);
        if (/^\/(?:stream|feed)\/?$/.test(location.pathname)) feedTarget = Math.max(feedTarget, 200);
        if (boundedPath(path)) partialPaths.set(path, 200);
        arm();
    };
    for (const method of ['pushState', 'replaceState'] as const) {
        const original = history[method];
        history[method] = function (...args: Parameters<History['pushState']>) {
            const previous = routeKey();
            const result = original.apply(history, args);
            if (routeKey() !== previous || !route()) {
                stop();
                arm();
            }
            return result;
        };
    }
    addEventListener('popstate', () => {
        stop();
        arm();
    });
    addEventListener('pagehide', stop);
    if (typeof document !== 'undefined')
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) {
                generation++;
                if (timer) clearTimeout(timer);
                timer = null;
            } else arm();
        });
    const applyPreferences = (value: { cachePagesEnabled?: boolean } | null) => {
        if (!value) return;
        const next = value.cachePagesEnabled !== false;
        if (next === enabled) return;
        enabled = next;
        stop();
        if (enabled) arm();
    };
    let preferencesChanged = false;
    addEventListener('sc-page-cache-preferences', (event) => {
        preferencesChanged = true;
        applyPreferences((event as CustomEvent).detail);
    });
    void page.soundcloudAPI
        ?.getPageCachePreferences?.()
        .then((value) => {
            if (!preferencesChanged) applyPreferences(value);
        })
        .catch(() => undefined);
    arm();
}
