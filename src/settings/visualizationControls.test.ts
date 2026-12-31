import { describe, expect, it } from 'vitest';
import { normalizeVisualizationControls, normalizeVisualizationPreferences } from './visualizationControls';
import { visualizationValues } from './visualizationOptions';

describe('visual preferences boundaries', () => {
    it('keeps current defaults, including liquid transparency', () => {
        expect(normalizeVisualizationControls(null, 'liquid')).toEqual({
            speed: 1,
            scale: 1,
            sensitivity: 1,
            opacity: 0.85,
        });
        expect(normalizeVisualizationControls([], 'blur').opacity).toBe(1);
    });
    it('rejects nonfinite/string values and bounds expensive settings', () => {
        expect(
            normalizeVisualizationControls({ speed: Infinity, scale: 20, sensitivity: -2, opacity: '1' }, 'spectrum'),
        ).toEqual({ speed: 1, scale: 2, sensitivity: 0.25, opacity: 1 });
        expect(normalizeVisualizationControls({ speed: -1, scale: -1, sensitivity: 99, opacity: 0 }, 'smoke')).toEqual({
            speed: 0.25,
            scale: 0.5,
            sensitivity: 4,
            opacity: 0.1,
        });
    });
    it('uses only known own effect keys and strictly boolean layout values', () => {
        const effects = Object.assign(Object.create({ spectrum: { speed: 3 } }), {
            smoke: { speed: 2 },
            unknown: { speed: 3 },
            off: { speed: 2 },
        });
        expect(normalizeVisualizationPreferences({ fullPage: 'true', effects }, visualizationValues)).toEqual({
            fullPage: false,
            effects: { smoke: { speed: 2, scale: 1, sensitivity: 1, opacity: 1 } },
        });
    });
    it('keeps settings independent between effects and does not mutate stored input', () => {
        const input = { fullPage: true, effects: { liquid: { speed: 2 }, blur: { scale: 0.5 } } };
        const output = normalizeVisualizationPreferences(input, visualizationValues);
        output.effects.liquid.speed = 0.25;
        expect(input.effects.liquid.speed).toBe(2);
        expect(output.effects.blur.scale).toBe(0.5);
        expect(output.fullPage).toBe(true);
    });
    it('validates custom colors and preserves them when using artwork again', () => {
        const result = normalizeVisualizationControls(
            { colorMode: 'custom', colors: ['#FF0000', 'bad', '#0000ff'] },
            'opal',
        );
        expect(result.colors).toEqual(['#ff0000', '#8f5fba', '#0000ff']);
        expect(normalizeVisualizationControls({ ...result, colorMode: 'cover' }, 'opal').colors).toEqual(result.colors);
        expect(normalizeVisualizationControls({ colorMode: 'custom', colors: ['red'] }, 'opal').colors).toBeUndefined();
    });
    it('serializes the exact menu normalization without a module closure', () => {
        const fn = new Function('return (' + normalizeVisualizationControls.toString() + ')')();
        expect(fn({ speed: 9 }, 'liquid')).toEqual(normalizeVisualizationControls({ speed: 9 }, 'liquid'));
    });
});
