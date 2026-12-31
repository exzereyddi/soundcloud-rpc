import { describe, expect, it } from 'vitest';
import { nativeVisualizerModes } from '../services/nativeVisualizer';
import { normalizeVisualizationMode, visualizationGroups, visualizationValues } from './visualizationOptions';

describe('settings and native visualization compatibility', () => {
    it('offers exactly the modes the native renderer accepts', () => {
        expect([...visualizationValues].sort()).toEqual([...nativeVisualizerModes].sort());
        expect(new Set(visualizationValues).size).toBe(visualizationValues.length);
    });
    it('preserves older saved choices while hiding merged duplicates', () => {
        expect(normalizeVisualizationMode('ink')).toBe('smoke');
        expect(normalizeVisualizationMode('chromatic-oil')).toBe('iridescent-metal');
        expect(visualizationValues).not.toContain('ink');
        expect(visualizationValues).not.toContain('chromatic-oil');
        expect(normalizeVisualizationMode({})).toBe('off');
        expect(normalizeVisualizationMode('unknown')).toBe('off');
    });
    it('keeps interface labels readable and unnumbered', () => {
        for (const group of visualizationGroups)
            for (const mode of group.modes) {
                expect(mode.title).not.toMatch(/[?\uFFFD]/);
                expect(mode.title).not.toMatch(/^\d/);
            }
    });
});
