/** Main-world installer. Uses the native queue; it never creates an audio player. */
export function installPlaybackDirection(): void {
    type Item = { sound?: unknown };
    type Options = { userInitiated?: boolean; seek?: number; [key: string]: unknown };
    type Queue = {
        length: number;
        indexOf(item: Item): number;
        at(index: number): Item | undefined;
        on(name: string, callback: () => void): void;
        off(name: string, callback: () => void): void;
    };
    type Player = {
        playNext(options?: Options): unknown;
        playPrev(options?: Options): unknown;
        getQueue(): Queue;
        getCurrentQueueItem(): Item | null;
        getCurrentSound?(): unknown;
        setCurrentItem(item: Item, options?: Options): unknown;
        hasMoreBehind?(): boolean;
        hasMoreAhead?(): boolean;
        pullPrev?(count: number): void;
        getQueueState?(): { repeatMode?: string };
        getState?(name: string): boolean;
        toggleShuffle?(): void;
    };
    type Preferences = { direction?: string; language?: string };
    const page = window as unknown as Window & {
        webpackJsonp?: unknown[][];
        soundcloudAPI?: {
            getPlaybackDirectionPreferences?(): Promise<Preferences>;
            setPlaybackDirection?(direction: string): Promise<boolean>;
        };
        __scPlaybackDirection?: {
            setDirection(direction: string): void;
            status(): { direction: string; ready: boolean };
            dispose(): void;
        };
    };
    if (page.__scPlaybackDirection) return;
    let direction: 'up' | 'down' = 'down';
    let language = 'en';
    let player: Player | null = null;
    let originalNext: Player['playNext'] | null = null;
    let originalPrev: Player['playPrev'] | null = null;
    let ads: { isAdBreakActive(): boolean } | null = null;
    let pending: (() => void) | null = null;
    let toolbar: HTMLElement | null = null;
    let button: HTMLButtonElement | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let retry: ReturnType<typeof setInterval> | null = null;
    let revision = 0;
    let disposed = false;

    function upward(options: Options = {}): unknown {
        if (!player || !originalNext) return;
        const state = player.getQueueState?.();
        // Repeat-one and advertisements keep their native behavior.
        const current = player.getCurrentQueueItem();
        if (
            ads?.isAdBreakActive() ||
            (state?.repeatMode === 'one' && !options.userInitiated) ||
            !current ||
            (player.getCurrentSound && player.getCurrentSound() !== current.sound) ||
            player.getState?.('shuffle')
        ) {
            return originalNext.call(player, options);
        }
        pending?.();
        const queue = player.getQueue();
        const index = queue.indexOf(current);
        if (index > 0) return player.setCurrentItem(queue.at(index - 1)!, { ...options, seek: 0 });
        if (index < 0) return;
        if (player.hasMoreBehind?.() && player.pullPrev) {
            // Native playPrev restarts a track after a few seconds. Request the
            // preceding queue entry instead, so automatic completion moves upward.
            const active = player;
            const cleanup = () => {
                queue.off('add', added);
                clearTimeout(timeout);
                if (pending === cleanup) pending = null;
            };
            const added = () => {
                if (direction !== 'up' || active.getCurrentQueueItem() !== current) {
                    cleanup();
                    return;
                }
                const at = queue.indexOf(current);
                if (at > 0) {
                    const item = queue.at(at - 1)!;
                    cleanup();
                    active.setCurrentItem(item, { ...options, seek: 0 });
                }
            };
            const timeout = setTimeout(cleanup, 10000);
            pending = cleanup;
            queue.on('add', added);
            try {
                active.pullPrev!(1);
            } catch {
                cleanup();
            }
            return;
        }
        if (state?.repeatMode === 'all' && !player.hasMoreAhead?.() && queue.length > 1) {
            return player.setCurrentItem(queue.at(queue.length - 1)!, { ...options, seek: 0 });
        }
        // At the top, stop rather than restarting the completed track or wrapping
        // into an unrelated recommendation.
        return undefined;
    }
    const next = function (options?: Options) {
        return direction === 'up' ? upward(options) : originalNext?.call(player, options);
    };
    const previous = function (options?: Options) {
        return direction === 'up'
            ? originalNext?.call(player, { ...options, userInitiated: true })
            : originalPrev?.call(player, options);
    };
    function discoverPlayer(): void {
        if (player || disposed || !Array.isArray(page.webpackJsonp)) return;
        let runtime: { c: Record<string, { exports: unknown }> } | null = null;
        const id = 'sc_direction_' + Date.now();
        const receive: any = (value: typeof runtime) => {
            runtime = value;
        };
        Object.defineProperty(receive, 'length', { value: 1 });
        receive[0] = [id];
        try {
            page.webpackJsonp.push([
                [id],
                {
                    [id]: (_m: unknown, _e: unknown, value: typeof runtime) => {
                        runtime = value;
                    },
                },
                receive,
            ]);
            const loaded = runtime as { c: Record<string, { exports: unknown }> } | null;
            if (!loaded?.c) return;
            const modules = Object.values(loaded.c);
            for (const module of modules) {
                try {
                    const candidate = module.exports as typeof ads;
                    if (typeof candidate?.isAdBreakActive === 'function') {
                        ads = candidate;
                        break;
                    }
                } catch {
                    /* Optional guard discovery. */
                }
            }
            for (const module of modules) {
                try {
                    const candidate = module.exports as Player | null;
                    if (
                        !candidate ||
                        typeof candidate.getQueue !== 'function' ||
                        typeof candidate.getCurrentQueueItem !== 'function' ||
                        typeof candidate.playNext !== 'function' ||
                        typeof candidate.playPrev !== 'function' ||
                        typeof candidate.setCurrentItem !== 'function'
                    )
                        continue;
                    const queue = candidate.getQueue();
                    if (!queue || typeof queue.indexOf !== 'function' || typeof queue.at !== 'function') continue;
                    originalNext = candidate.playNext;
                    originalPrev = candidate.playPrev;
                    candidate.playNext = next;
                    candidate.playPrev = previous;
                    player = candidate;
                    if (retry) clearInterval(retry);
                    retry = null;
                    return;
                } catch {
                    /* An unrelated restricted export is not the player. */
                }
            }
        } catch {
            /* Changed native runtime keeps normal playback intact. */
        }
    }
    function updateButton(): void {
        if (!button) return;
        const ru = language === 'ru';
        const path = direction === 'up' ? 'M12 19V5m-5 5 5-5 5 5' : 'M12 5v14m-5-5 5 5 5-5';
        button.innerHTML =
            '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
            path +
            '"/></svg>';
        button.title = ru
            ? direction === 'up'
                ? '\u0412\u0432\u0435\u0440\u0445 \u043f\u043e \u0441\u043f\u0438\u0441\u043a\u0443'
                : '\u0412\u043d\u0438\u0437 \u043f\u043e \u0441\u043f\u0438\u0441\u043a\u0443'
            : direction === 'up'
              ? 'Play upward'
              : 'Play downward';
        button.setAttribute('aria-label', button.title);
        button.setAttribute('aria-pressed', String(direction === 'up'));
        button.disabled = !player;
    }
    function setDirection(value: string, persist = true): void {
        if (disposed || !['up', 'down'].includes(value)) return;
        const previousDirection = direction;
        direction = value as 'up' | 'down';
        const ticket = ++revision;
        pending?.();
        if (direction === 'up' && player?.getState?.('shuffle')) player.toggleShuffle?.();
        updateButton();
        if (persist)
            void page.soundcloudAPI
                ?.setPlaybackDirection?.(direction)
                .then((saved) => {
                    if (!saved && revision === ticket) {
                        direction = previousDirection;
                        updateButton();
                    }
                })
                .catch(() => {
                    if (revision === ticket) {
                        direction = previousDirection;
                        updateButton();
                    }
                });
    }
    function mount(): void {
        timer = null;
        if (disposed || !document.body || document.hidden) return;
        discoverPlayer();
        if (!player) return;
        const root = document.querySelector('.playControls__elements');
        if (!root) return;
        if (toolbar?.isConnected && toolbar.parentElement === root) {
            positionToolbar(root);
            updateButton();
            return;
        }
        if (!document.getElementById('sc-playback-direction-style')) {
            const style = document.createElement('style');
            style.id = 'sc-playback-direction-style';
            style.textContent =
                '#sc-playback-direction{position:absolute;left:-40px;top:50%;transform:translateY(-50%);display:flex;align-items:center;justify-content:center;width:28px;height:32px;flex-shrink:0;user-select:none}#sc-playback-direction[data-inline=true]{position:static;transform:none;align-self:center;flex:0 0 28px;margin-right:12px}#sc-playback-direction button{display:flex;align-items:center;justify-content:center;width:28px;height:32px;padding:0;border:0;border-radius:4px;background:transparent;color:inherit;cursor:pointer}#sc-playback-direction button:hover{background:rgba(255,255,255,.09)}#sc-playback-direction button[aria-pressed=true]{color:#ff965b}#sc-playback-direction button:disabled{opacity:.5;cursor:default}#sc-playback-direction svg{display:block;pointer-events:none}';
            document.head?.append(style);
        }
        toolbar = document.createElement('div');
        toolbar.id = 'sc-playback-direction';
        button = document.createElement('button');
        button.type = 'button';
        button.addEventListener('click', () => setDirection(direction === 'up' ? 'down' : 'up'));
        toolbar.append(button);
        root.prepend(toolbar);
        positionToolbar(root);
        updateButton();
    }
    function positionToolbar(root: Element): void {
        toolbar?.setAttribute('data-inline', String(root.getBoundingClientRect().left < 44));
    }
    function schedule(): void {
        if (!timer && !disposed) timer = setTimeout(mount, 150);
    }
    const observer = new MutationObserver(() => {
        if (!toolbar?.isConnected) schedule();
    });
    function watch(): void {
        if (document.body) {
            observer.observe(document.body, { childList: true, subtree: true });
            schedule();
        }
    }
    const visible = () => {
        if (!document.hidden) schedule();
    };
    function dispose(): void {
        if (disposed) return;
        disposed = true;
        pending?.();
        observer.disconnect();
        if (timer) clearTimeout(timer);
        if (retry) clearInterval(retry);
        if (player?.playNext === next && originalNext) player.playNext = originalNext;
        if (player?.playPrev === previous && originalPrev) player.playPrev = originalPrev;
        toolbar?.remove();
        document.getElementById('sc-playback-direction-style')?.remove();
        document.removeEventListener('visibilitychange', visible);
        removeEventListener('popstate', schedule);
        removeEventListener('resize', schedule);
        removeEventListener('sc-playback-direction-preferences', preferences);
        delete page.__scPlaybackDirection;
    }
    page.__scPlaybackDirection = { setDirection, status: () => ({ direction, ready: !!player }), dispose };
    discoverPlayer();
    if (!player) {
        const deadline = Date.now() + 20000;
        retry = setInterval(() => {
            discoverPlayer();
            schedule();
            if (Date.now() > deadline && retry) {
                clearInterval(retry);
                retry = null;
            }
        }, 750);
    }
    const ticket = revision;
    void page.soundcloudAPI
        ?.getPlaybackDirectionPreferences?.()
        .then((value) => {
            if (disposed || ticket !== revision) return;
            language = value.language === 'ru' ? 'ru' : 'en';
            setDirection(value.direction === 'up' ? 'up' : 'down', false);
            schedule();
        })
        .catch(() => undefined);
    const preferences = (event: Event) => {
        const value = (event as CustomEvent<Preferences>).detail;
        if (value) {
            language = value.language === 'ru' ? 'ru' : 'en';
            setDirection(value.direction === 'up' ? 'up' : 'down', false);
        }
    };
    addEventListener('sc-playback-direction-preferences', preferences);
    addEventListener('resize', schedule);
    addEventListener('popstate', schedule);
    addEventListener('pagehide', dispose, { once: true });
    document.addEventListener('visibilitychange', visible);
    if (document.body) watch();
    else document.addEventListener('DOMContentLoaded', watch, { once: true });
}
