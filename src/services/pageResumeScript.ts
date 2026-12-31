/** Runs in the page world so history.pushState/replaceState are observed before the SPA changes DOM. */
export function installPageResume(): void {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', installPageResume, { once: true });
        return;
    }
    type Position = { href: string; anchor: string | null; anchorOffset: number; scrollY: number; savedAt: number };
    type ResumeWindow = Window & {
        __pageResumeInstalled?: boolean;
        __scNearbyTrackLinks?: () => Element[];
        soundcloudAPI?: {
            getPageCachePreferences?(): Promise<{ restorePagePositionEnabled?: boolean } | null>;
            getStartupPagePosition?(href: string): Promise<Position | null>;
            getPagePosition(href: string): Promise<Position | null>;
            savePagePosition(position: Position): void;
        };
    };
    const page = window as ResumeWindow;
    const api = page.soundcloudAPI;
    if (page.__pageResumeInstalled || !api?.getPagePosition || !api.savePagePosition) return;
    page.__pageResumeInstalled = true;

    const selectors =
        'a.soundTitle__title,a.playableTile__heading,a.audibleTile__heading,a.userTile__username,a.playlistTile__title,a[data-resume-anchor]';
    const route = () => {
        const url = new URL(location.href);
        for (const key of [...url.searchParams.keys()]) {
            if (/^(utm_|ref$|referrer$|si$|s$)/i.test(key)) url.searchParams.delete(key);
        }
        url.searchParams.sort();
        return url.pathname + url.search;
    };
    let currentRoute = route();
    let currentHref = location.href;
    let lastPosition: Position | null = null;
    let restoring = false;
    let generation = 0;
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    let restoreTimer: ReturnType<typeof setTimeout> | null = null;
    let ignoreScrollUntil = 0;
    let outgoingContent: Element | null = null;
    let activeFirst: Element | null = document.querySelector(selectors);
    let preserveBookmark = false;
    let enabled = true;

    function anchorPath(element: Element): string | null {
        try {
            const href = element.getAttribute('href');
            if (!href) return null;
            const url = new URL(href, location.href);
            return url.origin === location.origin ? url.pathname : null;
        } catch {
            return null;
        }
    }

    function readPosition(): Position {
        function visibleAnchor(elements: Iterable<Element>): { anchor: string; anchorOffset: number } | null {
            for (const element of elements) {
                const rect = element.getBoundingClientRect();
                if (rect.height > 0 && rect.bottom > 80 && rect.top < innerHeight) {
                    const href = anchorPath(element);
                    if (href) return { anchor: href, anchorOffset: rect.top };
                }
            }
            return null;
        }
        const sample =
            visibleAnchor(page.__scNearbyTrackLinks?.() ?? []) ?? visibleAnchor(document.querySelectorAll(selectors));
        return {
            href: currentHref,
            anchor: sample?.anchor ?? null,
            anchorOffset: sample?.anchorOffset ?? 0,
            scrollY: Math.max(0, window.scrollY),
            savedAt: Date.now(),
        };
    }

    function capture() {
        if (!enabled || restoring || preserveBookmark || currentRoute !== route() || Date.now() < ignoreScrollUntil)
            return;
        if (outgoingContent?.isConnected && document.querySelector(selectors) === outgoingContent) return;
        outgoingContent = null;
        activeFirst = document.querySelector(selectors);
        lastPosition = readPosition();
        api!.savePagePosition(lastPosition);
    }

    function flush() {
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = null;
        capture();
    }

    function stopRestore() {
        generation++;
        if (restoreTimer) clearTimeout(restoreTimer);
        restoreTimer = null;
        restoring = false;
    }

    async function restore(outgoingFirst: Element | null = null, initial: Position | null = null) {
        stopRestore();
        if (!enabled) return;
        const ticket = generation;
        restoring = true; // Also protects against the site's initial scroll-to-top while IPC is pending.
        let saved: Position | null;
        try {
            saved = initial ?? (await api!.getPagePosition(currentHref));
        } catch {
            saved = null;
        }
        if (ticket !== generation) return;
        if (!saved || saved.scrollY < 1) {
            restoring = false;
            return;
        }
        const position = saved;
        // Class collections use the browser's class index instead of walking a
        // six-selector query across the entire deeply expanded page each retry.
        const anchorClasses = [
            'soundTitle__title',
            'playableTile__heading',
            'audibleTile__heading',
            'userTile__username',
            'playlistTile__title',
        ];
        function matchingAnchors(): Element[] {
            const candidates = new Set<Element>();
            for (const name of anchorClasses)
                for (const element of document.getElementsByClassName(name)) {
                    if (element.tagName === 'A') candidates.add(element);
                }
            for (const element of document.querySelectorAll('a[data-resume-anchor]')) candidates.add(element);
            const target = position.anchor!;
            const absolute = location.origin + target;
            return [...candidates].filter((element) => {
                const raw = element.getAttribute('href');
                return raw === target || raw === absolute || anchorPath(element) === target;
            });
        }
        const startedAt = Date.now();
        const root = document.documentElement;
        function finish(found: boolean) {
            restoring = false;
            restoreTimer = null;
            ignoreScrollUntil = Date.now() + 300;
            preserveBookmark = !found;
            if (found) {
                lastPosition = readPosition();
                api!.savePagePosition(lastPosition);
            }
        }

        function step() {
            if (ticket !== generation) return;
            if (document.hidden) {
                restoreTimer = setTimeout(step, 500);
                return;
            }
            if (currentRoute !== route() || Date.now() - startedAt >= (initial ? 120000 : 5000)) {
                finish(false);
                return;
            }
            // Only jump directly to material the site has already rendered. A missing
            // bookmark must never cause pagination, a partial jump or a bottom fallback.
            if (!outgoingFirst?.isConnected || document.querySelector(selectors) !== outgoingFirst) {
                outgoingContent = null;
                activeFirst = document.querySelector(selectors);
                const maxY = Math.max(0, (document.scrollingElement || root).scrollHeight - innerHeight);
                let desired: number | null = null;
                if (position.anchor) {
                    for (const element of matchingAnchors()) {
                        const rect = element.getBoundingClientRect();
                        if (!rect.height) continue;
                        const top = window.scrollY + rect.top - position.anchorOffset;
                        if (desired === null || Math.abs(top - position.scrollY) < Math.abs(desired - position.scrollY))
                            desired = top;
                    }
                } else if (position.scrollY <= maxY) {
                    desired = position.scrollY;
                }
                if (desired !== null && maxY > 0) {
                    window.scrollTo({ top: Math.min(maxY, Math.max(0, desired)), behavior: 'instant' });
                    finish(true);
                    return;
                }
            }
            restoreTimer = setTimeout(step, 150);
        }
        // Give the SPA a rendering turn before inspecting its list.
        restoreTimer = setTimeout(step, 180);
    }

    function changedRoute(traversal = false) {
        const nextRoute = route();
        if (nextRoute === currentRoute) {
            currentHref = location.href;
            return;
        }
        // popstate fires after the URL changes: use the last outgoing sample, not the incoming DOM.
        if (lastPosition && !restoring) api!.savePagePosition(lastPosition);
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = null;
        currentRoute = nextRoute;
        currentHref = location.href;
        lastPosition = null;
        ignoreScrollUntil = 0;
        preserveBookmark = false;
        outgoingContent = activeFirst;
        if (traversal && !location.hash) void restore(outgoingContent);
        else stopRestore();
    }

    for (const method of ['pushState', 'replaceState'] as const) {
        const original = history[method];
        history[method] = function (...args: Parameters<History['pushState']>) {
            flush();
            const result = original.apply(history, args);
            changedRoute();
            return result;
        };
    }
    addEventListener('popstate', (event) => changedRoute(event.isTrusted), true);
    addEventListener('hashchange', () => changedRoute());
    let contentTimer: ReturnType<typeof setTimeout> | null = null;
    new MutationObserver(() => {
        if (document.hidden || contentTimer || currentRoute !== route()) return;
        contentTimer = setTimeout(() => {
            contentTimer = null;
            if (document.hidden) return;
            const first = document.querySelector(selectors);
            if (!outgoingContent?.isConnected || first !== outgoingContent) activeFirst = first;
        }, 150);
    }).observe(document.body, { childList: true, subtree: true });
    addEventListener('pagehide', () => {
        flush();
        stopRestore();
    });
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) flush();
    });
    addEventListener(
        'scroll',
        () => {
            if (restoring || Date.now() < ignoreScrollUntil || saveTimer) return;
            saveTimer = setTimeout(() => {
                saveTimer = null;
                capture();
            }, 250);
        },
        { passive: true },
    );
    const cancelForUser = (event: Event) => {
        if (!event.isTrusted) return;
        if (
            event instanceof KeyboardEvent &&
            (!['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key) ||
                /INPUT|TEXTAREA|SELECT/.test((event.target as Element)?.tagName))
        )
            return;
        if (restoring) preserveBookmark = true;
        stopRestore();
        const scrollbarDrag = event instanceof PointerEvent && event.clientX >= document.documentElement.clientWidth;
        if (event.type === 'wheel' || event.type === 'touchmove' || event.type === 'keydown' || scrollbarDrag)
            preserveBookmark = false;
        ignoreScrollUntil = 0;
    };
    for (const event of ['wheel', 'touchstart', 'touchmove', 'pointerdown', 'keydown']) {
        addEventListener(event, cancelForUser, { passive: true, capture: true });
    }
    const applyPreferences = (value: { restorePagePositionEnabled?: boolean } | null) => {
        if (!value) return;
        const next = value.restorePagePositionEnabled !== false;
        if (next === enabled) return;
        enabled = next;
        if (!enabled) {
            stopRestore();
            preserveBookmark = true;
        } else preserveBookmark = true; // Keep the previous bookmark until deliberate scrolling or a new route.
    };
    let preferencesChanged = false;
    addEventListener('sc-page-cache-preferences', (event) => {
        preferencesChanged = true;
        applyPreferences((event as CustomEvent).detail);
    });
    void api
        .getPageCachePreferences?.()
        .then((value) => {
            if (!preferencesChanged) applyPreferences(value);
        })
        .catch(() => undefined);
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    // Own history traversal so Chromium cannot independently scroll to an old offset.
    history.scrollRestoration = 'manual';
    if (navigation?.type === 'back_forward' && !location.hash) void restore();
    else if (navigation?.type === 'reload' && !location.hash) {
        window.scrollTo({ top: 0, behavior: 'instant' });
        ignoreScrollUntil = Date.now() + 300;
    } else if (api.getStartupPagePosition && !location.hash) {
        restoring = true;
        const ticket = generation;
        void api
            .getStartupPagePosition(currentHref)
            .then((saved) => {
                if (ticket !== generation) return;
                if (saved) void restore(null, saved);
                else restoring = false;
            })
            .catch(() => {
                if (ticket === generation) restoring = false;
            });
    }
}

export const pageResumeScript = `(${installPageResume.toString()})();`;
