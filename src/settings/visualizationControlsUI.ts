import type { VisualizationPreferences, VisualizationControls } from './visualizationControls';

/** Serialized only into the local F1 window. */
export function installVisualizationControls(
    initial: VisualizationPreferences,
    normalize: (raw: unknown, mode: string) => VisualizationControls,
): void {
    const selector = document.querySelector<HTMLSelectElement>('#visualizerMode');
    const section = document.querySelector('#visualization-settings');
    if (!selector || !section) return;
    const preferences = initial;
    const ipc = (window as unknown as Window & { settingsAPI: { send(channel: string, value: unknown): void } })
        .settingsAPI;
    const root = document.createElement('div');
    root.className = 'visual-controls';
    const tr = (key: string) => (window as Window & { __t?: Record<string, string> }).__t?.[key] ?? key;
    const keys = ['speed', 'scale', 'sensitivity', 'opacity'] as const;
    const limits = { speed: [0.25, 3], scale: [0.5, 2], sensitivity: [0.25, 4], opacity: [0.1, 1] };
    const labelKeys = {
        speed: 'visualSpeed',
        scale: 'visualScale',
        sensitivity: 'visualSensitivity',
        opacity: 'visualOpacity',
    };
    const inputs = new Map<string, HTMLInputElement>();
    const outputs = new Map<string, HTMLOutputElement>();
    const row = (key: string): HTMLDivElement => {
        const element = document.createElement('div');
        element.className = 'setting-item';
        const label = document.createElement('label');
        label.htmlFor = 'visual-' + key;
        label.dataset.i18n = key;
        label.textContent = tr(key);
        element.append(label);
        root.append(element);
        return element;
    };
    const fullRow = row('visualFullPage');
    const fullLabel = document.createElement('label');
    fullLabel.className = 'toggle';
    const full = document.createElement('input');
    full.type = 'checkbox';
    full.id = 'visual-visualFullPage';
    full.checked = preferences.fullPage;
    const handle = document.createElement('span');
    handle.className = 'slider';
    fullLabel.append(full, handle);
    fullRow.append(fullLabel);
    const note = document.createElement('div');
    note.className = 'description';
    note.dataset.i18n = 'visualControlsDescription';
    note.textContent = tr('visualControlsDescription');
    root.append(note);
    let timer: ReturnType<typeof setTimeout> | null = null;
    function preview(): void {
        window.dispatchEvent(new CustomEvent('sc-visual-preview-preferences', { detail: preferences }));
    }
    function save(): void {
        timer = null;
        ipc.send('setting-changed', { key: 'visualizerPreferences', value: preferences });
    }
    function schedule(): void {
        preview();
        if (timer) clearTimeout(timer);
        timer = setTimeout(save, 120);
    }
    function refresh(): void {
        const mode = selector!.value;
        const values = normalize(preferences.effects[mode], mode);
        for (const key of keys) {
            const input = inputs.get(key)!;
            input.value = String(values[key]);
            input.disabled =
                mode === 'off' ||
                (key === 'speed' && mode === 'blur') ||
                (key === 'sensitivity' && /^(?:blur|blur-rotate)$/.test(mode));
            outputs.get(key)!.value =
                key === 'opacity' ? Math.round(values[key] * 100) + '%' : values[key].toFixed(2) + '×';
        }
        source.value = values.colorMode || 'cover';
        source.disabled = mode === 'off';
        swatches.hidden = source.value !== 'custom';
        colorPickers.forEach((picker, i) => {
            picker.value = values.colors?.[i] || ['#2b8abf', '#8f5fba', '#dea86b'][i];
            picker.disabled = mode === 'off';
        });
        reset.disabled = mode === 'off';
        preview();
    }
    for (const key of keys) {
        const element = row(labelKeys[key]);
        const input = document.createElement('input');
        input.type = 'range';
        input.id = 'visual-' + labelKeys[key];
        input.min = String(limits[key][0]);
        input.max = String(limits[key][1]);
        input.step = '.05';
        input.style.width = '150px';
        input.setAttribute('aria-label', tr(labelKeys[key]));
        input.dataset.i18nAriaLabel = labelKeys[key];
        const output = document.createElement('output');
        output.htmlFor = input.id;
        output.style.minWidth = '52px';
        const group = document.createElement('div');
        group.className = 'input-with-unit';
        group.append(input, output);
        element.append(group);
        inputs.set(key, input);
        outputs.set(key, output);
        input.addEventListener('input', () => {
            preferences.effects[selector!.value] = normalize(
                { ...normalize(preferences.effects[selector!.value], selector!.value), [key]: Number(input.value) },
                selector!.value,
            );
            refresh();
            schedule();
        });
        input.addEventListener('change', () => {
            if (timer) clearTimeout(timer);
            save();
        });
    }
    const colorRow = row('visualColorSource');
    const source = document.createElement('select');
    source.id = 'visual-colorMode';
    source.className = 'theme-selector';
    for (const [value, key] of [
        ['cover', 'visualColorCover'],
        ['custom', 'visualColorCustom'],
    ]) {
        const option = document.createElement('option');
        option.value = value;
        option.dataset.i18n = key;
        option.textContent = tr(key);
        source.append(option);
    }
    colorRow.append(source);
    const colorPickers: HTMLInputElement[] = [];
    const swatches = row('visualColors');
    for (let i = 0; i < 3; i++) {
        const color = document.createElement('input');
        color.type = 'color';
        color.id = 'visual-color' + i;
        color.style.cssText = 'width:54px;height:34px;padding:2px;cursor:pointer';
        color.setAttribute('aria-label', tr('visualColors') + ' ' + (i + 1));
        swatches.append(color);
        colorPickers.push(color);
        color.addEventListener('input', () => {
            const mode = selector!.value;
            preferences.effects[mode] = normalize(
                {
                    ...normalize(preferences.effects[mode], mode),
                    colorMode: 'custom',
                    colors: colorPickers.map((p) => p.value),
                },
                mode,
            );
            preview();
            schedule();
        });
        color.addEventListener('change', () => {
            if (timer) clearTimeout(timer);
            save();
        });
    }
    source.addEventListener('change', () => {
        const mode = selector!.value;
        preferences.effects[mode] = normalize(
            {
                ...normalize(preferences.effects[mode], mode),
                colorMode: source.value,
                colors: colorPickers.map((p) => p.value),
            },
            mode,
        );
        refresh();
        if (timer) clearTimeout(timer);
        save();
    });
    const resetRow = row('visualReset');
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'button';
    reset.dataset.i18n = 'reset';
    reset.textContent = tr('reset');
    resetRow.append(reset);
    reset.addEventListener('click', () => {
        delete preferences.effects[selector!.value];
        refresh();
        if (timer) clearTimeout(timer);
        save();
    });
    full.addEventListener('change', () => {
        preferences.fullPage = full.checked;
        preview();
        if (timer) clearTimeout(timer);
        save();
    });
    selector.addEventListener('change', refresh);
    section.insertBefore(root, section.querySelector('.visual-categories'));
    addEventListener(
        'pagehide',
        () => {
            if (timer) {
                clearTimeout(timer);
                save();
            }
        },
        { once: true },
    );
    addEventListener('settings-flush', () => {
        if (timer) {
            clearTimeout(timer);
            save();
        }
    });
    refresh();
}
