import { describe, expect, it } from 'vitest';
import { lyricsPalette, DEFAULT_LYRICS_PALETTE } from './lyricsPalette';
describe('local lyrics artwork palette', () => {
    it('uses the artwork colors and decodes BGRA channels correctly', () => {
        expect(lyricsPalette(Uint8Array.from([0, 0, 220, 255, 0, 0, 220, 255, 200, 40, 0, 255]))[0]).toBe('#dc0000');
    });
    it('ignores transparent pixels and incomplete bitmap bytes', () => {
        expect(lyricsPalette(Uint8Array.from([255, 0, 0, 0, 1, 2]))).toEqual(DEFAULT_LYRICS_PALETTE);
    });
    it('provides three valid neutral colors for monochrome artwork', () => {
        const result = lyricsPalette(Uint8Array.from([255, 255, 255, 255, 255, 255, 255, 255]));
        expect(result).toHaveLength(3);
        for (const c of result) expect(c).toMatch(/^#[a-f0-9]{6}$/);
    });
});
