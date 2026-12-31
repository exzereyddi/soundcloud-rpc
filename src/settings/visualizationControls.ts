export type VisualizationControls = {
    speed: number;
    scale: number;
    sensitivity: number;
    opacity: number;
    colorMode?: 'cover' | 'custom';
    colors?: string[];
};
export type VisualizationPreferences = { fullPage: boolean; effects: Record<string, VisualizationControls> };

/** Closure-free so the exact same bounds/defaults run in main, page and menu. */
export function normalizeVisualizationControls(raw: unknown, mode: string): VisualizationControls {
    const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Partial<VisualizationControls>) : {};
    const clamp = (value: unknown, min: number, max: number, fallback: number): number =>
        typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
    const palette =
        Array.isArray(input.colors) && input.colors.length === 3
            ? {
                  colorMode: input.colorMode === 'custom' ? ('custom' as const) : ('cover' as const),
                  colors: input.colors.map((color, i) =>
                      typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)
                          ? color.toLowerCase()
                          : ['#2b8abf', '#8f5fba', '#dea86b'][i],
                  ),
              }
            : {};
    return {
        ...palette,
        speed: clamp(input.speed, 0.25, 3, 1),
        scale: clamp(input.scale, 0.5, 2, 1),
        sensitivity: clamp(input.sensitivity, 0.25, 4, 1),
        opacity: clamp(input.opacity, 0.1, 1, mode === 'liquid' ? 0.85 : 1),
    };
}

export function normalizeVisualizationPreferences(raw: unknown, modes: readonly string[]): VisualizationPreferences {
    const input =
        raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Partial<VisualizationPreferences>) : {};
    const entries =
        input.effects && typeof input.effects === 'object' && !Array.isArray(input.effects) ? input.effects : {};
    const effects: Record<string, VisualizationControls> = {};
    for (const mode of modes)
        if (mode !== 'off' && Object.hasOwn(entries, mode))
            effects[mode] = normalizeVisualizationControls(entries[mode], mode);
    return { fullPage: input.fullPage === true, effects };
}
