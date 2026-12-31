/** Escape a persisted value without interpreting entity-looking user text on reload. */
export function escapeSettingsAttribute(value: unknown): string {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/'/g, '&#39;');
}

/** Flush controls whose native change event has not fired before F1/window teardown. */
export function installSettingsPersistence(): void {
    const textIds = [
        'proxyHost',
        'proxyPort',
        'webhookUrl',
        'rpcDetailsTemplate',
        'rpcStateTemplate',
        'rpcIdleText',
        'rpcHeaderText',
        'rpcCustomButtonLabel',
        'rpcCustomButtonUrl',
    ];
    const numberIds = ['cacheMaxMB', 'cacheApiTtl', 'lanApiPort'];
    const tracked = [...textIds, ...numberIds];
    const initial = new Map<string, string>();
    for (const id of tracked) {
        const element = document.getElementById(id) as HTMLInputElement | null;
        if (!element) continue;
        initial.set(id, element.value);
        if (numberIds.includes(id))
            element.addEventListener(
                'change',
                () => {
                    const value = Number(element.value);
                    if (!element.value.trim() || !Number.isFinite(value)) {
                        element.value = initial.get(id) ?? '';
                        return;
                    }
                    const min = element.min ? Number(element.min) : -Infinity;
                    const max = element.max ? Number(element.max) : Infinity;
                    element.value = String(Math.min(max, Math.max(min, Math.round(value))));
                },
                true,
            );
        element.addEventListener('change', () => initial.set(id, element.value));
        element.addEventListener('input', () => {
            // Limits/ports apply only after editing or flush: intermediate digits must
            // not repeatedly evict the cache or restart the LAN listener.
            if (numberIds.includes(id)) return;
            element.dispatchEvent(new Event('change', { bubbles: true }));
        });
    }
    const flush = () => {
        for (const id of tracked) {
            const element = document.getElementById(id) as HTMLInputElement | null;
            if (element && element.value !== initial.get(id))
                element.dispatchEvent(new Event('change', { bubbles: true }));
        }
        window.dispatchEvent(new Event('settings-flush'));
    };
    window.addEventListener('settings-flush-request', flush);
    window.addEventListener('beforeunload', flush);
    // Capture before the existing close/F1 handlers send toggle-settings to main.
    document.addEventListener(
        'keydown',
        (event) => {
            if (event.key === 'F1' || event.key === 'Escape') flush();
        },
        true,
    );
    document.getElementById('close-settings')?.addEventListener('click', flush, true);
    document.getElementById('applyChanges')?.addEventListener('click', flush, true);
}
