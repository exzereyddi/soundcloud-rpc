import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';

interface SavedPosition {
    href: string;
    savedAt: number;
}

/**
 * Remembers how far the user scrolled in every SoundCloud list
 * (likes, playlists, profiles, feed) by tracking the first visible
 * track anchor. On the next visit the app auto-scrolls back to it.
 */
export class ScrollResumeService {
    private scrollFile: string;
    private positions: Record<string, SavedPosition> = {};
    private saveTimer: ReturnType<typeof setTimeout> | null = null;

    constructor() {
        this.scrollFile = path.join(app.getPath('userData'), 'scroll-positions.json');
        try {
            if (fs.existsSync(this.scrollFile)) {
                this.positions = JSON.parse(fs.readFileSync(this.scrollFile, 'utf-8'));
            }
        } catch (error) {
            console.error('[scroll] failed to load positions:', error);
            this.positions = {};
        }
    }

    save(key: string, href: string) {
        this.positions[key] = { href, savedAt: Date.now() };
        if (this.saveTimer) clearTimeout(this.saveTimer);
        this.saveTimer = setTimeout(() => this.flush(), 1500);
    }

    get(key: string): string | undefined {
        return this.positions[key]?.href;
    }

    flush() {
        try {
            fs.writeFileSync(this.scrollFile, JSON.stringify(this.positions, null, 1));
        } catch (error) {
            console.error('[scroll] failed to save positions:', error);
        }
    }

    /** Script that lives in the page and reports the first visible list item. */
    getContentScript(): string {
        return `
(function() {
    if (window.__scrollResumeActive) return;
    window.__scrollResumeActive = true;

    const SELECTORS = 'a.soundTitle__title, a.playableTile__heading, a.audibleTile__heading, a.soundTitle__usernameLink';
    let manualScroll = false;
    let timer = null;

    function firstVisibleHref() {
        const anchors = document.querySelectorAll(SELECTORS);
        let best = null;
        let bestTop = Infinity;
        for (const el of anchors) {
            const href = el.getAttribute('href');
            if (!href || !href.startsWith('/')) continue;
            const rect = el.getBoundingClientRect();
            if (rect.bottom < 60 || rect.top > window.innerHeight) continue;
            if (rect.top < bestTop) { bestTop = rect.top; best = href.split('?')[0]; }
        }
        return best;
    }

    function report() {
        // Don't overwrite the saved deep position just by opening the list:
        // only remember the top once the user physically scrolled there.
        const deep = window.scrollY >= 240;
        if (!deep && !manualScroll) return;
        manualScroll = false;
        const href = firstVisibleHref();
        if (href) {
            const key = location.pathname + location.search;
            window.soundcloudAPI && window.soundcloudAPI.sendScrollState && window.soundcloudAPI.sendScrollState(key, href);
        }
    }

    function schedule() {
        if (timer) return;
        timer = setTimeout(() => { timer = null; report(); }, 700);
    }

    window.addEventListener('wheel', () => { manualScroll = true; schedule(); }, { passive: true, capture: true });
    window.addEventListener('keydown', (e) => {
        if (['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '].indexOf(e.key) !== -1) {
            manualScroll = true;
            schedule();
        }
    }, true);

    // report periodically: virtualized lists recycle nodes without firing scroll
    setInterval(schedule, 4000);
    window.addEventListener('beforeunload', report);
})();
`;
    }

    /** Script that instantly warps the whole list (under a cover) then jumps to the saved spot. */
    getRestoreScript(href: string): string {
        const target = JSON.stringify(href);
        return `
(async function() {
    const target = ${target};
    const selector = 'a[href="' + target + '"], a[href^="' + target + '"]';
    let el = document.querySelector(selector);

    // Already in view? Just a tiny nudge, nothing visible.
    if (el && el.getBoundingClientRect().top < window.innerHeight * 1.5) {
        el.scrollIntoView({ block: 'start' });
        window.scrollBy(0, -48);
        return 'in-place:' + target;
    }

    // Far away: light cover over the view, pre-load the whole list with instant jumps, then reveal.
    const styleId = 'sc-warp-cover';
    const style = document.createElement('style');
    style.id = styleId;
    style.textContent =
        'html.sc-warp::after{content:"";position:fixed;inset:0;z-index:2147483647;background:rgba(10,10,12,0.28);' +
        'opacity:0;transition:opacity 150ms ease-out;pointer-events:none}' +
        'html.sc-warp.sc-warp-on::after{opacity:1}' +
        'html.sc-warp{overflow-y:hidden!important}';
    document.head.appendChild(style);
    document.documentElement.classList.add('sc-warp');
    requestAnimationFrame(() => document.documentElement.classList.add('sc-warp-on'));

    try {
        let still = 0;
        for (let i = 0; i < 4000; i++) {
            el = document.querySelector(selector);
            if (el) break;
            const height = document.body.scrollHeight;
            window.scrollTo(0, height);
            await new Promise(resolve => setTimeout(resolve, 50));
            if (document.body.scrollHeight === height) {
                still++;
                if (still >= 20) break;
            } else {
                still = 0;
            }
        }
    } finally {
        document.documentElement.classList.remove('sc-warp-on');
        await new Promise(resolve => setTimeout(resolve, 120));
        document.documentElement.classList.remove('sc-warp');
        style.remove();
    }
    if (el) {
        el.scrollIntoView({ block: 'start' });
        window.scrollBy(0, -48);
        return 'restored:' + target;
    }
    // Anchor vanished from the list (new likes shifted the feed):
    // go back to the top instead of leaving the user at the bottom.
    window.scrollTo(0, 0);
    return 'not-found:' + target;
})();
`;
    }

    remove(key: string): void {
        if (key in this.positions) {
            delete this.positions[key];
            this.flush();
        }
    }
}
