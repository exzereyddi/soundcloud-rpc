import { describe, expect, it, vi } from 'vitest';
import { escapeSettingsAttribute } from './settingsPersistence';
import { SettingsManager } from './settingsManager';
import { TranslationService } from '../services/translationService';

const fixtures = vi.hoisted(() => ({ views: [] as any[] }));
vi.mock('electron', () => ({
    BrowserView: class {
        webContents = { on: vi.fn(), loadURL: vi.fn(), executeJavaScript: vi.fn(async () => undefined), send: vi.fn() };
        setBackgroundColor = vi.fn();
        setBounds = vi.fn();
        constructor() {
            fixtures.views.push(this);
        }
    },
}));

describe('persisted settings rendering', () => {
    it('escapes attributes without interpreting text that looks like an HTML entity', () => {
        expect(escapeSettingsAttribute('Fixture &quot; <tag> " \'')).toBe(
            'Fixture &amp;quot; &lt;tag&gt; &quot; &#39;',
        );
    });
    it('reads one fresh store snapshot per renderer build instead of one disk read per field', () => {
        const values: Record<string, unknown> = { theme: 'dark', uiScale: 1.2, rpcDetailsTemplate: 'Fixture &quot;' };
        const slow = {
            get: vi.fn((key: string, fallback: unknown) => (Object.hasOwn(values, key) ? values[key] : fallback)),
        };
        const parent: any = { on: vi.fn(), addBrowserView: vi.fn() };
        new SettingsManager(parent, slow as any, new TranslationService('en'));
        const legacyHtml = decodeURIComponent(fixtures.views.at(-1).webContents.loadURL.mock.calls[0][0]);
        const calls = slow.get.mock.calls.length;
        expect(calls).toBeGreaterThan(50);
        let snapshots = 0;
        const store = {
            get: vi.fn(slow.get),
            get store() {
                snapshots++;
                return { ...values };
            },
        };
        const manager = new SettingsManager(parent, store as any, new TranslationService('en'));
        const view = fixtures.views.at(-1);
        expect(store.get).not.toHaveBeenCalled();
        expect(snapshots).toBe(1);
        expect(decodeURIComponent(view.webContents.loadURL.mock.calls[0][0])).toBe(legacyHtml);
        values.theme = 'light';
        values.uiScale = 1.4;
        manager.reloadContent();
        const nextHtml = decodeURIComponent(view.webContents.loadURL.mock.calls[1][0]);
        expect(nextHtml).toContain('value="1.4"');
        expect(nextHtml).not.toBe(legacyHtml);
        expect(snapshots).toBe(2);
    });
});
