import { describe, expect, it } from 'vitest';
import * as en from '../i18n/en.json';
import * as ru from '../i18n/ru.json';
import { TranslationService } from './translationService';
import { visualizationGroups } from '../settings/visualizationOptions';

type TranslationKey = Parameters<TranslationService['translate']>[0];

describe('TranslationService', () => {
    it('provides complete settings dictionaries and translated visual labels for every supported language', () => {
        for (const [language, dictionary] of Object.entries({ en, ru })) {
            const service = new TranslationService(language);
            const merged = service.getTranslations();
            expect(merged.settingsTitle).toBe(dictionary.settingsTitle);
            expect(merged.settingsSearchPlaceholder).toBe(dictionary.settingsSearchPlaceholder);
            for (const group of visualizationGroups) {
                expect(dictionary).toHaveProperty(group.titleKey);
                for (const mode of group.modes) {
                    expect(dictionary).toHaveProperty(mode.titleKey);
                    expect(service.translate(mode.titleKey)).not.toBe(mode.titleKey);
                }
            }
        }
        expect(new TranslationService('ru').translate('visualSpectrum')).toBe('Спектр');
    });
    it('returns a detached renderer dictionary that cannot change shared translations', () => {
        const service = new TranslationService('ru');
        const renderer = service.getTranslations();
        renderer.settingsTitle = 'changed';
        expect(service.translate('settingsTitle')).toBe(ru.settingsTitle);
    });
    it('defaults to english', () => {
        const service = new TranslationService();
        expect(service.getLanguage()).toBe('en');
        expect(service.translate('play')).toBe(en.play);
    });

    it('accepts the initial language via the constructor', () => {
        const service = new TranslationService('ru');
        expect(service.getLanguage()).toBe('ru');
    });

    it("returns russian translations after setLanguage('ru')", () => {
        const service = new TranslationService();
        service.setLanguage('ru');
        expect(service.getLanguage()).toBe('ru');
        expect(service.translate('listenOnSoundcloud')).toBe(ru.listenOnSoundcloud);
        expect(service.translate('play')).toBe(ru.play);
    });

    it('switches languages and back', () => {
        const service = new TranslationService();
        service.setLanguage('ru');
        expect(service.translate('play')).toBe(ru.play);
        service.setLanguage('en');
        expect(service.translate('play')).toBe(en.play);
    });

    it('falls back to english for an unknown language', () => {
        const service = new TranslationService();
        service.setLanguage('de' as unknown as 'en');
        expect(service.getLanguage()).toBe('en');
        expect(service.translate('play')).toBe(en.play);
    });

    it.each(['es', 'pt-BR', 'de'])(
        'normalizes removed or unknown language %s in both constructor and setter',
        (language) => {
            const service = new TranslationService(language);
            expect(service.getLanguage()).toBe('en');
            expect(service.translate('play')).toBe(en.play);
            service.setLanguage('ru');
            service.setLanguage(language);
            expect(service.getLanguage()).toBe('en');
        },
    );

    it('localizes Discord in Russian while preserving its English name', () => {
        expect(new TranslationService('ru').translate('discord')).toBe('\u0414\u0438\u0441\u043a\u043e\u0440\u0434');
        expect(new TranslationService('en').translate('discord')).toBe('Discord');
        expect(Object.values(ru).some((value) => typeof value === 'string' && value.includes('Discord'))).toBe(false);
    });

    it('returns the key itself for an unknown key', () => {
        const service = new TranslationService();
        expect(service.translate('definitelyNotAKey' as unknown as TranslationKey)).toBe('definitelyNotAKey');
    });

    it('returns the key itself for an unknown key in a non-english language too', () => {
        const service = new TranslationService('ru');
        expect(service.translate('definitelyNotAKey' as unknown as TranslationKey)).toBe('definitelyNotAKey');
    });
});
