export const visualizationGroups = [
    {
        title: 'Размытие',
        titleKey: 'visualGroupBlur',
        modes: [
            { value: 'blur', title: 'Размытие', titleKey: 'visualBlur' },
            { value: 'blur-rotate', title: 'Живое размытие', titleKey: 'visualBlurLive' },
        ],
    },
    {
        title: 'Жидкие формы',
        titleKey: 'visualGroupLiquid',
        modes: [
            { value: 'liquid', title: 'Liquid', titleKey: 'visualLiquid' },
            { value: 'opal', title: 'Жидкий опал', titleKey: 'visualOpal' },
            { value: 'liquid-marble', title: 'Жидкий мрамор', titleKey: 'visualMarble' },
            { value: 'singularity', title: 'Мягкая сингулярность', titleKey: 'visualSingularity' },
        ],
    },
    {
        title: 'Дым и свет',
        titleKey: 'visualGroupAtmosphere',
        modes: [
            { value: 'cosmic-cloud', title: 'Космическое облако', titleKey: 'visualCosmicCloud' },
            { value: 'smoke', title: 'Объёмный дым', titleKey: 'visualSmoke' },
            { value: 'bioluminescence', title: 'Биолюминесценция', titleKey: 'visualBioluminescence' },
            { value: 'moon-veil', title: 'Лунная вуаль', titleKey: 'visualMoonVeil' },
            { value: 'mist-crown', title: 'Туманная корона', titleKey: 'visualMistCrown' },
        ],
    },
    {
        title: 'Материалы',
        titleKey: 'visualGroupMaterials',
        modes: [
            { value: 'iridescent-metal', title: 'Радужный металл', titleKey: 'visualMetal' },
            { value: 'pearl-glass', title: 'Перламутровое стекло', titleKey: 'visualGlass' },
        ],
    },
    {
        title: 'Спектр',
        titleKey: 'visualGroupSpectrum',
        modes: [{ value: 'spectrum', title: 'Спектр', titleKey: 'visualSpectrum' }],
    },
] as const;

export const visualizationValues: readonly string[] = [
    'off',
    ...visualizationGroups.flatMap((group) => group.modes.map((mode) => mode.value)),
];

/** Keep older saved choices functional after merging visually equivalent presets. */
export function normalizeVisualizationMode(value: unknown): string {
    if (typeof value !== 'string') return 'off';
    const canonical = value === 'ink' ? 'smoke' : value === 'chromatic-oil' ? 'iridescent-metal' : value;
    return visualizationValues.includes(canonical) ? canonical : 'off';
}
