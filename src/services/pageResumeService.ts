import * as fs from 'fs';
import * as path from 'path';

export interface PagePosition {
    href: string;
    anchor: string | null;
    anchorOffset: number;
    scrollY: number;
    savedAt: number;
}

const MAX_ENTRIES = 500;
const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

export function normalizePageUrl(href: unknown): string | null {
    if (typeof href !== 'string' || href.length > 4096) return null;
    try {
        const url = new URL(href);
        if (
            url.protocol !== 'https:' ||
            !['soundcloud.com', 'www.soundcloud.com'].includes(url.hostname) ||
            url.port ||
            url.username ||
            url.password
        )
            return null;
        for (const key of [...url.searchParams.keys()]) {
            if (/^(utm_|ref$|referrer$|si$|s$)/i.test(key)) url.searchParams.delete(key);
        }
        url.searchParams.sort();
        return url.pathname + url.search;
    } catch {
        return null;
    }
}

function parsePosition(value: unknown): PagePosition | null {
    if (!value || typeof value !== 'object') return null;
    const p = value as Record<string, unknown>;
    if (!normalizePageUrl(p.href) || typeof p.href !== 'string') return null;
    if (
        p.anchor !== null &&
        (typeof p.anchor !== 'string' ||
            p.anchor.length > 2048 ||
            !p.anchor.startsWith('/') ||
            p.anchor.startsWith('//'))
    )
        return null;
    if (typeof p.scrollY !== 'number' || !Number.isFinite(p.scrollY) || p.scrollY < 0 || p.scrollY > 100_000_000)
        return null;
    if (typeof p.anchorOffset !== 'number' || !Number.isFinite(p.anchorOffset) || Math.abs(p.anchorOffset) > 100_000)
        return null;
    if (typeof p.savedAt !== 'number' || !Number.isFinite(p.savedAt)) return null;
    return {
        href: p.href,
        anchor: p.anchor as string | null,
        anchorOffset: p.anchorOffset,
        scrollY: p.scrollY,
        savedAt: p.savedAt,
    };
}

/** Only position metadata is persisted; SoundCloud retains ownership of its DOM and player. */
export class PageResumeService {
    private positions = new Map<string, PagePosition>();
    private timer: ReturnType<typeof setTimeout> | null = null;
    private dirty = false;

    constructor(private filePath: string) {
        try {
            if (fs.statSync(filePath).size > 2 * 1024 * 1024) return;
            const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            if (!data || typeof data !== 'object' || Array.isArray(data)) return;
            for (const [key, value] of Object.entries(data)) {
                try {
                    const scope = JSON.parse(key);
                    const record = parsePosition(value);
                    if (!Array.isArray(scope) || scope.length !== 2 || !this.validAccount(scope[0]) || !record)
                        continue;
                    if (normalizePageUrl(record.href) !== scope[1] || !this.fresh(record)) continue;
                    this.positions.set(key, record);
                } catch {
                    /* Ignore individual malformed records. */
                }
            }
            this.trim();
        } catch {
            /* Missing or corrupt state must not prevent startup. */
        }
    }

    private validAccount(account: unknown): account is string {
        return typeof account === 'string' && account.length > 0 && account.length <= 128;
    }

    private fresh(record: PagePosition): boolean {
        const age = Date.now() - record.savedAt;
        return age >= -60_000 && age <= MAX_AGE_MS;
    }

    get(account: string, href: unknown): PagePosition | null {
        const route = normalizePageUrl(href);
        if (!this.validAccount(account) || !route) return null;
        const value = this.positions.get(JSON.stringify([account, route]));
        return value && this.fresh(value) ? { ...value } : null;
    }

    latest(account: string): PagePosition | null {
        if (!this.validAccount(account)) return null;
        let latest: PagePosition | null = null;
        for (const [key, record] of this.positions) {
            if (JSON.parse(key)[0] === account && this.fresh(record) && (!latest || record.savedAt > latest.savedAt))
                latest = record;
        }
        return latest ? { ...latest } : null;
    }

    save(account: string, payload: unknown): boolean {
        if (!this.validAccount(account)) return false;
        const record = parsePosition(payload);
        if (!record) return false;
        record.savedAt = Date.now(); // The renderer cannot choose retention timestamps.
        const key = JSON.stringify([account, normalizePageUrl(record.href)]);
        this.positions.delete(key);
        this.positions.set(key, record);
        this.trim();
        this.dirty = true;
        // Fixed write window, rather than a debounce that never fires while continuously scrolling.
        if (!this.timer) {
            this.timer = setTimeout(() => this.flush(), 1000);
            this.timer.unref();
        }
        return true;
    }

    private trim() {
        if (this.positions.size <= MAX_ENTRIES) return;
        const oldest = [...this.positions.entries()].sort((a, b) => a[1].savedAt - b[1].savedAt);
        for (const [key] of oldest.slice(0, this.positions.size - MAX_ENTRIES)) this.positions.delete(key);
    }

    flush() {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        if (!this.dirty) return;
        try {
            fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
            const temporary = this.filePath + '.tmp';
            fs.writeFileSync(temporary, JSON.stringify(Object.fromEntries(this.positions)));
            fs.renameSync(temporary, this.filePath);
            this.dirty = false;
        } catch (error) {
            console.warn('[page-resume] Could not save positions:', String(error));
        }
    }
}
