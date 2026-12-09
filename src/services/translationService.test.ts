import { describe, expect, it } from 'vitest';
import * as en from '../i18n/en.json';
import * as es from '../i18n/es.json';
import * as ru from '../i18n/ru.json';
import { TranslationService } from './translationService';

type TranslationKey = Parameters<TranslationService['translate']>[0];

describe('TranslationService', () => {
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
        service.setLanguage('es');
        expect(service.translate('play')).toBe(es.play);
        service.setLanguage('en');
        expect(service.translate('play')).toBe(en.play);
    });

    it('falls back to english for an unknown language', () => {
        const service = new TranslationService();
        service.setLanguage('de' as unknown as 'en');
        expect(service.getLanguage()).toBe('en');
        expect(service.translate('play')).toBe(en.play);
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
