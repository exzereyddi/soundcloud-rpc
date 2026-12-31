export const DEFAULT_LYRICS_PALETTE = ['#78628f', '#356374', '#525477'];

/** Small local BGRA bitmap from Electron nativeImage; no network or renderer canvas. */
export function lyricsPalette(bitmap: Uint8Array): string[] {
    const bins = new Map<number, { count: number; r: number; g: number; b: number }>();
    let total = 0,
        sumR = 0,
        sumG = 0,
        sumB = 0;
    for (let i = 0; i + 3 < Math.min(bitmap.length, 16384); i += 4) {
        const [b, g, r, a] = bitmap.subarray(i, i + 4);
        if (a < 96) continue;
        total++;
        sumR += r;
        sumG += g;
        sumB += b;
        if (Math.max(r, g, b) < 24 || Math.min(r, g, b) > 240) continue;
        const key = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
        const bin = bins.get(key) ?? { count: 0, r: 0, g: 0, b: 0 };
        bin.count++;
        bin.r += r;
        bin.g += g;
        bin.b += b;
        bins.set(key, bin);
    }
    if (!total) return [...DEFAULT_LYRICS_PALETTE];
    const colors: number[][] = [];
    for (const bin of [...bins.values()].sort((a, b) => b.count - a.count)) {
        const color = [bin.r / bin.count, bin.g / bin.count, bin.b / bin.count];
        if (colors.every((previous) => color.reduce((sum, c, i) => sum + (c - previous[i]) ** 2, 0) > 1600))
            colors.push(color);
        if (colors.length === 3) break;
    }
    if (!colors.length) colors.push([sumR / total, sumG / total, sumB / total]);
    const base = colors[0];
    while (colors.length < 3) colors.push(base.map((channel) => channel * (colors.length === 1 ? 0.7 : 0.9)));
    return colors.map(
        (color) =>
            '#' +
            color
                .map((c) =>
                    Math.round(Math.max(0, Math.min(255, c)))
                        .toString(16)
                        .padStart(2, '0'),
                )
                .join(''),
    );
}
