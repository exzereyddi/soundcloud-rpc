/** Starts cover requests as soon as list metadata is available, without waiting for the site's lazy image lifecycle. */
export function installLikesArtwork(): void {
    type ArtworkPage = Window & {
        __scLikesArtworkInstalled?: boolean;
        __scConsumeArtworkResponse?: (url: string, text: string) => void;
        __scLikesArtworkStats?: Record<string, number | null>;
        __scNearbyTrackLinks?: () => Element[];
    };
    const page = window as ArtworkPage;
    if (page.__scLikesArtworkInstalled) return;
    page.__scLikesArtworkInstalled = true;
    const artworks = new Map<string, string>();
    const knownPaths = new Set<string>();
    const pending = new Map<string, Promise<boolean>>();
    const loaded = new Set<string>();
    const failed = new Map<string, number>();
    const applied = new WeakMap<Element, string>();
    const fades = new WeakMap<Element, Animation>();
    const queue: { url: string; resolve: (value: boolean) => void; priority: number }[] = [];
    const stats = {
        loaded: 0,
        failed: 0,
        active: 0,
        queued: 0,
        scans: 0,
        painted: 0,
        stale: 0,
        firstCardsMs: null as number | null,
        firstViewportReadyMs: null as number | null,
        availableVisible: 0,
        readyVisible: 0,
    };
    page.__scLikesArtworkStats = stats;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const headingSelector = 'a.playableTile__heading,a.audibleTile__heading,a.soundTitle__title';
    const tileSelector = '.playableTile,.audibleTile,.soundList__item,.userStreamItem';
    const tiles = new WeakMap<Element, { link: HTMLAnchorElement; art: HTMLElement }>();
    const observed = new Set<Element>();
    const nearby = new Set<Element>();
    const intersection = new IntersectionObserver(
        (entries) => {
            for (const entry of entries) {
                if (entry.isIntersecting) nearby.add(entry.target);
                else nearby.delete(entry.target);
            }
            schedule();
        },
        { rootMargin: `${innerHeight * 2}px 0px` },
    );
    function register(tile: Element): void {
        const link = tile.querySelector<HTMLAnchorElement>(headingSelector);
        // Feed rows contain the reposter's avatar before the track's artwork.
        // Always prefer the explicit cover slot rather than that first image.
        const art =
            tile.querySelector<HTMLElement>(
                '.sound__artwork .image__full,.playableTile__artwork .image__full,.audibleTile__artwork .image__full',
            ) ?? tile.querySelector<HTMLElement>('.image__full');
        if (!link || !art) return;
        tiles.set(tile, { link, art });
        if (stats.firstCardsMs === null) stats.firstCardsMs = Math.round(performance.now());
        if (!observed.has(tile)) {
            observed.add(tile);
            intersection.observe(tile);
            // A rebuilt grid may wait a full frame cycle for intersection callbacks.
            // Prime at most one screen of cached tiles. scan() still validates geometry and identity.
            if (loaded.size && nearby.size < 36 && artworks.has(new URL(link.href, location.href).pathname)) {
                nearby.add(tile);
                schedule();
            }
        }
    }
    function discover(root: ParentNode): void {
        if (root instanceof Element) {
            const tile = root.closest(tileSelector);
            if (tile) register(tile);
        }
        for (const link of root.querySelectorAll(headingSelector)) {
            const tile = link.closest(tileSelector);
            if (tile) register(tile);
        }
    }
    function forget(root: Node): void {
        if (!(root instanceof Element)) return;
        const removed = [root, ...root.querySelectorAll(tileSelector)];
        for (const tile of removed) {
            if (!observed.has(tile) || tile.isConnected) continue;
            intersection.unobserve(tile);
            observed.delete(tile);
            nearby.delete(tile);
            tiles.delete(tile);
        }
    }

    function validArtwork(raw: unknown): raw is string {
        if (typeof raw !== 'string' || raw.length > 2048) return false;
        try {
            const url = new URL(raw);
            return (
                url.protocol === 'https:' &&
                !url.username &&
                !url.password &&
                !url.port &&
                /(^|\.)sndcdn\.com$/.test(url.hostname) &&
                /\/(artworks|avatars)-/.test(url.pathname)
            );
        } catch {
            return false;
        }
    }

    function drain() {
        while (!document.hidden && stats.active < 6 && queue.length) {
            queue.sort((a, b) => a.priority - b.priority);
            const job = queue.shift()!;
            stats.queued = queue.length;
            stats.active++;
            const image = new Image();
            let done = false;
            function finish(ok: boolean) {
                if (done) return;
                done = true;
                image.onload = null;
                image.onerror = null;
                stats.active--;
                if (ok) {
                    loaded.add(job.url);
                    stats.loaded++;
                } else {
                    failed.set(job.url, Date.now() + 30_000);
                    stats.failed++;
                }
                while (loaded.size > 20000) loaded.delete(loaded.values().next().value!);
                while (failed.size > 20000) failed.delete(failed.keys().next().value!);
                pending.delete(job.url);
                job.resolve(ok);
                drain();
            }
            image.onload = () => finish(true);
            image.onerror = () => finish(false);
            image.src = job.url;
        }
    }

    function preload(url: string, priority: number): Promise<boolean> {
        if (loaded.has(url)) return Promise.resolve(true);
        if ((failed.get(url) ?? 0) > Date.now()) return Promise.resolve(false);
        failed.delete(url);
        const existing = pending.get(url);
        if (existing) return existing;
        const request = new Promise<boolean>((resolve) => {
            queue.push({ url, resolve, priority });
        });
        pending.set(url, request);
        stats.queued = queue.length;
        drain();
        return request;
    }

    function contentPage() {
        return new URL(location.href).origin === 'https://soundcloud.com';
    }

    function scan() {
        timer = null;
        stats.scans++;
        if (document.hidden || !contentPage()) return;
        if (!artworks.size) return;
        const candidates: { art: HTMLElement; url: string; path: string; top: number; link: HTMLAnchorElement }[] = [];
        const priorities = new Map<string, number>();
        let visible = 0,
            knownVisible = 0,
            availableVisible = 0,
            readyVisible = 0;
        for (const tile of nearby) {
            if (!tile.isConnected) {
                nearby.delete(tile);
                observed.delete(tile);
                intersection.unobserve(tile);
                continue;
            }
            const entry = tiles.get(tile);
            if (!entry || !entry.link.isConnected || !entry.art.isConnected) continue;
            const { link, art } = entry;
            const path = new URL(link.href, location.href).pathname;
            const rect = art.getBoundingClientRect();
            if (!rect.width || rect.bottom < -innerHeight || rect.top > innerHeight * 3) continue;
            const inViewport = rect.width > 60 && rect.bottom > 80 && rect.top < innerHeight - 60;
            if (inViewport) {
                visible++;
                if (knownPaths.has(path)) knownVisible++;
            }
            const source = artworks.get(path);
            if (!source) continue;
            const size = rect.width * Math.min(devicePixelRatio || 1, 2) > 240 ? 500 : 200;
            const url = source.replace(
                /-(?:large|small|tiny|t\d+x\d+)\.(jpe?g|png|webp)(?=$|\?)/i,
                `-t${size}x${size}.$1`,
            );
            const ready = art.style.backgroundImage.includes(url) && art.style.opacity === '1';
            if (inViewport) {
                availableVisible++;
                if (ready) readyVisible++;
            }
            if (ready) continue;
            const priority = inViewport ? 0 : 1000 + Math.max(0, rect.top - innerHeight, -rect.bottom);
            priorities.set(url, Math.min(priorities.get(url) ?? Infinity, priority));
            if (applied.get(art) === url && pending.has(url)) continue;
            applied.set(art, url);
            candidates.push({ art, url, path, top: Math.max(0, rect.top), link });
        }
        stats.availableVisible = availableVisible;
        stats.readyVisible = readyVisible;
        // A fast scroll must not leave new visible covers behind an old prefetch backlog.
        for (let index = queue.length - 1; index >= 0; index--) {
            const job = queue[index];
            const priority = priorities.get(job.url);
            if (priority !== undefined) {
                job.priority = priority;
                continue;
            }
            queue.splice(index, 1);
            pending.delete(job.url);
            job.resolve(false);
        }
        stats.queued = queue.length;
        if (
            stats.firstViewportReadyMs === null &&
            visible > 0 &&
            knownVisible === visible &&
            availableVisible > 0 &&
            readyVisible === availableVisible
        )
            stats.firstViewportReadyMs = Math.round(performance.now());
        candidates.sort((a, b) => a.top - b.top);
        for (const { art, url, path, link } of candidates) {
            const cached = loaded.has(url);
            void preload(url, priorities.get(url) ?? Infinity).then((ok) => {
                const tile = art.closest('.playableTile,.audibleTile,.soundList__item,.userStreamItem');
                if (
                    !ok ||
                    !art.isConnected ||
                    !link.isConnected ||
                    !tile?.contains(link) ||
                    !contentPage() ||
                    new URL(link.href, location.href).pathname !== path ||
                    applied.get(art) !== url
                ) {
                    stats.stale++;
                    return;
                }
                fades.get(art)?.cancel();
                art.style.backgroundImage = `url(${JSON.stringify(url)})`;
                art.style.opacity = '1';
                art.parentElement?.classList.add('m-loaded');
                // Animate only newly fetched artwork. Cached grids stay immediately ready,
                // and the compositor handles the fade without layout or extra timers.
                if (
                    !cached &&
                    typeof art.animate === 'function' &&
                    !window.matchMedia('(prefers-reduced-motion: reduce)').matches
                ) {
                    const fade = art.animate([{ opacity: 0 }, { opacity: 1 }], {
                        duration: 180,
                        easing: 'ease-out',
                    });
                    fades.set(art, fade);
                }
                stats.painted++;
            });
        }
    }

    function schedule() {
        if (!document.hidden && !timer) timer = setTimeout(scan, 20);
    }

    // Reuse the existing intersection index for bookmarking deep track lists.
    // This avoids measuring thousands of offscreen links on every scroll sample.
    page.__scNearbyTrackLinks = () =>
        [
            ...new Set(
                [...nearby].flatMap((tile) => {
                    const link = tiles.get(tile)?.link;
                    return link?.isConnected && !link.closest('.l-sidebar,.sidebar,aside') ? [link] : [];
                }),
            ),
        ].sort((a, b) => (a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));

    page.__scConsumeArtworkResponse = (rawUrl, text) => {
        try {
            const url = new URL(rawUrl);
            const collectionEndpoint =
                /^\/users\/\d+\/(?:track_likes|likes|tracks|playlists|playlists_without_albums|albums|reposts|track_and_playlist_reposts|popular-tracks)\/?$/.test(
                    url.pathname,
                ) ||
                /^\/stream(?:\/|$)/.test(url.pathname) ||
                /^\/tracks\/\d+\/related\/?$/.test(url.pathname);
            if (
                url.origin !== 'https://api-v2.soundcloud.com' ||
                !collectionEndpoint ||
                text.length > 128 * 1024 * 1024
            )
                return;
            const data = JSON.parse(text);
            if (!Array.isArray(data.collection)) return;
            for (const item of data.collection.slice(0, 20000)) {
                const track = item?.track ?? item?.playlist ?? item;
                const source = validArtwork(track?.artwork_url) ? track.artwork_url : track?.user?.avatar_url;
                if (typeof track?.permalink_url !== 'string') continue;
                const permalink = new URL(track.permalink_url);
                if (permalink.origin !== 'https://soundcloud.com') continue;
                knownPaths.add(permalink.pathname);
                if (!validArtwork(source)) continue;
                artworks.set(permalink.pathname, source);
            }
            while (artworks.size > 20000) artworks.delete(artworks.keys().next().value!);
            while (knownPaths.size > 20000) knownPaths.delete(knownPaths.values().next().value!);
            schedule();
        } catch {
            /* Optional acceleration must not affect list data or playback. */
        }
    };
    new MutationObserver((records) => {
        let changed = false;
        for (const record of records) {
            if (record.type === 'childList') {
                for (const node of record.removedNodes) forget(node);
                for (const node of record.addedNodes) if (node instanceof Element) discover(node);
                const target = record.target instanceof Element ? record.target.closest(tileSelector) : null;
                if (target) {
                    register(target);
                    changed ||= nearby.has(target);
                }
            } else if (record.target instanceof Element) {
                const tile = observed.has(record.target) ? record.target : record.target.closest(tileSelector);
                if (tile) {
                    if (record.attributeName !== 'style') register(tile);
                    changed ||= nearby.has(tile);
                }
            }
        }
        if (changed) schedule();
    }).observe(document, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'class', 'href'],
    });
    discover(document);
    addEventListener('scroll', schedule, { passive: true });
    addEventListener('resize', schedule, { passive: true });
    addEventListener('popstate', schedule);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            if (timer) clearTimeout(timer);
            timer = null;
        } else schedule();
    });
    document.addEventListener(
        'DOMContentLoaded',
        () => {
            discover(document);
            schedule();
        },
        { once: true },
    );
}
