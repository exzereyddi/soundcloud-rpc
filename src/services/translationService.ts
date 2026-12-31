import * as en from '../i18n/en.json';
import * as ru from '../i18n/ru.json';

const translations = {
    en,
    ru,
} as const;

type Lang = keyof typeof translations;

type TranslationKeys = keyof typeof en;

export class TranslationService {
    private currentLang: Lang = 'en';

    constructor(initialLang: string = 'en') {
        this.setLanguage(initialLang);
    }

    setLanguage(lang: string) {
        this.currentLang = lang === 'ru' ? 'ru' : 'en';
    }

    getLanguage(): Lang {
        return this.currentLang;
    }

    getTranslations(): Record<string, string> {
        return { ...en, ...translations[this.currentLang] };
    }

    translate(key: TranslationKeys): string {
        const dict = translations[this.currentLang] as Record<string, string>;
        return dict[key as string] ?? (en as Record<string, string>)[key as string] ?? (key as string);
    }
}
