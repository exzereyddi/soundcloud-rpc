/** Capture native list models already in memory. Performs no requests or scrolling. */
export function collectNativeLists(): { url: string; text: string }[] {
    const page = window as unknown as { webpackJsonp?: unknown[][] };
    let runtime: any;
    const id = 'sc_checkpoint_' + Date.now();
    const receive = (value: unknown) => {
        runtime = value;
    };
    Object.defineProperty(receive, 'length', { value: 1 });
    (receive as any)[0] = [id];
    page.webpackJsonp?.push([
        [id],
        {
            [id]: (_m: unknown, _e: unknown, r: unknown) => {
                runtime = r;
            },
        },
        receive,
    ] as any);
    if (!runtime?.c) return [];
    const result: { url: string; text: string }[] = [],
        seen = new Set();
    for (const module of Object.values(runtime.c) as any[]) {
        try {
            const ex = module.exports;
            for (const bus of [
                ex,
                ...Object.values(Object.getOwnPropertyDescriptors(ex || {}))
                    .filter((d) => 'value' in d)
                    .map((d) => d.value),
            ]) {
                const events = Object.getOwnPropertyDescriptor(bus || {}, '_events')?.value;
                if (!events) continue;
                for (const list of Object.values(events))
                    for (const handler of Array.isArray(list) ? list : [list]) {
                        const view = handler?.context ?? handler?.ctx;
                        if (
                            !view?.el?.isConnected ||
                            !view.getModelsToRender ||
                            seen.has(view) ||
                            view.el.closest('.l-sidebar,.sidebar,aside')
                        )
                            continue;
                        seen.add(view);
                        const collection = view.collection;
                        if (!collection?.toJSON) continue;
                        const rows = collection.toJSON();
                        if (!Array.isArray(rows) || !rows.length || rows.length > 20000) continue;
                        const raw = typeof collection.url === 'function' ? collection.url() : collection.url;
                        if (typeof raw !== 'string') continue;
                        const url = new URL(raw, 'https://api-v2.soundcloud.com');
                        if (url.origin !== 'https://api-v2.soundcloud.com') continue;
                        const next = collection.next_href
                            ? new URL(collection.next_href, 'https://api-v2.soundcloud.com').href
                            : null;
                        for (const key of [
                            'offset',
                            'cursor',
                            'before',
                            'after',
                            'page',
                            'last_id',
                            'linked_partitioning_cursor',
                        ])
                            url.searchParams.delete(key);
                        result.push({ url: url.href, text: JSON.stringify({ collection: rows, next_href: next }) });
                    }
            }
        } catch {
            /* Optional checkpoint must never disrupt shutdown. */
        }
    }
    return result;
}
