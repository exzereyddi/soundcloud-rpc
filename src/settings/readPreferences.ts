import type Store = require('electron-store');

/** One disk read per synchronous group of flat preference lookups. Never cache across updates. */
export function readPreferences(store: Store) {
    const values = store.store;
    return (key: string, fallback?: unknown): unknown => {
        if (!values) return store.get(key, fallback);
        return Object.hasOwn(values, key) ? values[key] : fallback;
    };
}
