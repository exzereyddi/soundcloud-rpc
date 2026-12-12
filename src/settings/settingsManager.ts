import { BrowserView, BrowserWindow } from 'electron';
import type ElectronStore = require('electron-store');
import { TranslationService } from '../services/translationService';
import type { ThemeColors } from '../utils/colorExtractor';
import { join } from 'path';

const isMac = process.platform === 'darwin';

export class SettingsManager {
    private view: BrowserView | null = null;
    private isVisible = false;
    private parentWindow: BrowserWindow;
    private store: ElectronStore;
    private translationService: TranslationService;
    private devMode = process.argv.includes('--dev');
    private useMacOptimizations = process.platform === 'darwin';

    constructor(parentWindow: BrowserWindow, store: ElectronStore, translationService: TranslationService) {
        this.parentWindow = parentWindow;
        this.store = store;
        this.translationService = translationService;

        // add resize listener
        this.parentWindow.on('resize', () => {
            if (this.isVisible) {
                this.updateBounds();
            }
        });
        if (!this.useMacOptimizations) {
            this.createView();
        }
    }

    public toggle(): void {
        if (this.isVisible) {
            this.hide();
        } else {
            this.show();
        }
    }

    private createView(): BrowserView {
        if (this.view) return this.view;

        this.view = new BrowserView({
            webPreferences: {
                nodeIntegration: false,
                contextIsolation: true,
                sandbox: true,
                webSecurity: true,
                allowRunningInsecureContent: false,
                nodeIntegrationInSubFrames: false,
                nodeIntegrationInWorker: false,
                preload: join(__dirname, 'settingsPreload.js'),
                devTools: this.devMode,
                ...(isMac ? { spellcheck: false } : {}),
            },
        });

        // add view immediately but keep off-screen until shown
        this.parentWindow.addBrowserView(this.view);
        this.view.setBounds({ x: 0, y: -10000, width: 0, height: 0 });

        // preload content
        this.view.webContents.loadURL(`data:text/html,${encodeURIComponent(this.getHtml())}`);

        // listen for hide message from panel
        this.view.webContents.on('console-message', (_, __, message) => {
            if (message === 'hidePanel') {
                this.isVisible = false;
                if (this.useMacOptimizations) {
                    this.teardownView();
                } else if (this.view) {
                    this.view.setBounds({ x: 0, y: -10000, width: 0, height: 0 });
                }
            }
        });

        return this.view;
    }

    private teardownView(): void {
        if (!this.view) return;
        try {
            this.parentWindow.removeBrowserView(this.view);
        } catch {}
        try {
            (this.view.webContents as any).destroy();
        } catch {}
        this.view = null;
    }

    private updateBounds(): void {
        if (!this.view) return;
        const bounds = this.parentWindow.getBounds();
        const width = Math.min(500, Math.floor(bounds.width * 0.4));
        const HEADER_HEIGHT = 32;

        this.view.setBounds({
            x: bounds.width - width,
            y: HEADER_HEIGHT,
            width,
            height: bounds.height - HEADER_HEIGHT,
        });
    }

    private getHtml(): string {
        const theme = this.store.get('theme', 'dark');
        return `
        <!DOCTYPE html>
        <html>
        <head>
            <meta charset="utf-8">
        </head>
        <style>
            @font-face {
                font-family: 'SC-Font';
                src: url('https://assets.web.soundcloud.cloud/_next/static/media/a34f9d1faa5f3315-s.p.woff2') format('woff2');
                font-weight: bold;
                font-style: normal;
                font-display: swap;
            }
            * {
                margin: 0;
                padding: 0;
                box-sizing: border-box;
                font-family: 'SC-Font', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
                -webkit-font-smoothing: antialiased;
            }
            body {
                background-color: rgba(var(--bg-primary-rgb), 0.1);
                backdrop-filter: blur(10px);
                -webkit-backdrop-filter: blur(10px);
                color: var(--text-primary);
                padding: 20px;
                padding-right: 28px;
                overflow-y: scroll !important;
                letter-spacing: 0.01em;
                position: relative;
                opacity: 0;
                transform: translateX(20px);
                transition: 
                    opacity 0.3s cubic-bezier(0.4, 0, 0.2, 1),
                    transform 0.3s cubic-bezier(0.4, 0, 0.2, 1),
                    backdrop-filter 0.3s cubic-bezier(0.4, 0, 0.2, 1);
                will-change: transform, opacity;
            }
            body.visible {
                opacity: 1;
                transform: translateX(0);
            }
            body.is-scrollable {
                padding-right: 20px;
            }
            ::-webkit-scrollbar {
                -webkit-appearance: none;
                width: 8px;
                height: 8px;
                background-color: var(--scrollbar-bg);
                display: block !important;
                opacity: 1 !important;
                visibility: visible !important;
            }
            
            ::-webkit-scrollbar-track {
                background-color: transparent;
                opacity: 1 !important;
                visibility: visible !important;
            }
            
            ::-webkit-scrollbar-thumb {
                background-color: var(--scrollbar-thumb);
                border-radius: 4px;
                transition: background-color 0.3s;
                min-height: 40px;
                opacity: 1 !important;
                visibility: visible !important;
            }
            
            ::-webkit-scrollbar-thumb:hover {
                background-color: var(--scrollbar-thumb-hover);
            }
            
            ::-webkit-scrollbar-corner {
                background-color: transparent;
            }
            ::-webkit-scrollbar-button {
                display: none;
            }
            .close-btn {
                position: absolute;
                top: 5px;
                right: 28px;
                width: 32px;
                height: 32px;
                border-radius: 4px;
                border: none;
                background: transparent;
                color: var(--text-primary);
                cursor: pointer;
                display: flex;
                align-items: center;
                justify-content: center;
                transition: background-color 0.2s;
            }
            body.is-scrollable .close-btn {
                right: 20px;
            }
            .close-btn:hover {
                background-color: var(--bg-hover);
            }
            .close-btn svg {
                width: 16px;
                height: 16px;
                fill: currentColor;
            }
            :root {
                --bg-primary: #303030;
                --bg-primary-rgb: 48, 48, 48;
                --bg-secondary: rgba(43, 43, 43, 0.7);
                --bg-hover: rgba(64, 64, 64, 0.8);
                --text-primary: #ffffff;
                --text-secondary: rgba(255, 255, 255, 0.7);
                --accent: rgba(255, 255, 255, 0.9);
                --accent-hover: #ffffff;
                --accent-muted: rgba(255, 255, 255, 0.6);
                --link-color: #5bb7ff;
                --link-hover: #7cc5ff;
                --border: rgba(255, 255, 255, 0.1);
                --scrollbar-bg: rgba(255, 255, 255, 0.05);
                --scrollbar-thumb: rgba(255, 255, 255, 0.2);
                --scrollbar-thumb-hover: rgba(255, 255, 255, 0.3);
            }
            html.theme-light {
                --bg-primary: #ffffff;
                --bg-primary-rgb: 255, 255, 255;
                --bg-secondary: rgba(245, 245, 245, 0.7);
                --bg-hover: rgba(234, 234, 234, 0.8);
                --text-primary: #333333;
                --text-secondary: rgba(0, 0, 0, 0.7);
                --accent: rgba(0, 0, 0, 0.9);
                --accent-hover: #000000;
                --accent-muted: rgba(0, 0, 0, 0.6);
                --link-color: #0088ff;
                --link-hover: #0066cc;
                --border: rgba(0, 0, 0, 0.1);
                --scrollbar-bg: rgba(0, 0, 0, 0.05);
                --scrollbar-thumb: rgba(0, 0, 0, 0.2);
                --scrollbar-thumb-hover: rgba(0, 0, 0, 0.3);
            }
            .settings-panel {
                padding-top: 32px;
                max-width: 100%;
                display: flex;
                flex-direction: column;
                gap: 14px;
            }
            .setting-group {
                background: var(--bg-secondary);
                border-radius: 8px;
                padding: 15px;
                transition: background 0.2s;
            }
            .setting-group:hover {
                background: var(--bg-hover);
            }
            h2 {
                font-size: 16px;
                font-weight: 600;
                color: var(--text-primary);
                margin-bottom: 10px;
                display: flex;
                align-items: center;
                gap: 8px;
                line-height: 1;
            }
            h2 svg {
                width: 18px;
                height: 18px;
                fill: var(--text-primary);
                display: block;
                flex-shrink: 0;
            }
            .setting-item {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 5px 0;
            }
            .setting-item span {
                color: var(--text-primary);
                font-size: 14px;
            }
            .description {
                font-size: 12px;
                color: var(--text-secondary);
                margin-top: 10px;
            }
            .input-group {
                display: flex;
                flex-direction: column;
                margin-top: 10px;
            }
            .input-group .textInput {
                margin-bottom: 10px;
            }
            .input-group .textInput:last-child {
                margin-bottom: 0;
            }
            .toggle {
                position: relative;
                width: 44px;
                height: 24px;
                flex-shrink: 0;
            }
            .toggle input {
                opacity: 0;
                width: 0;
                height: 0;
            }
            .slider {
                position: absolute;
                cursor: pointer;
                inset: 0;
                background: var(--bg-primary);
                border: 1px solid var(--border);
                transition: .2s;
                border-radius: 24px;
            }
            .slider:before {
                content: "";
                position: absolute;
                height: 18px;
                width: 18px;
                left: 2px;
                bottom: 2px;
                background: var(--text-secondary);
                transition: .2s;
                border-radius: 50%;
            }
            input:checked + .slider {
                background: var(--accent);
                border-color: var(--accent);
            }
            input:checked + .slider:before {
                transform: translateX(20px);
                background: var(--bg-primary);
            }
            .input-with-unit {
                display: flex;
                align-items: center;
                gap: 8px;
            }
            input[type='range'] {
                -webkit-appearance: none;
                appearance: none;
                height: 4px;
                border: none;
                border-radius: 2px;
                outline: none;
                cursor: pointer;
                background: var(--accent-muted);
                opacity: 0.55;
            }
            input[type='range']::-webkit-slider-thumb {
                -webkit-appearance: none;
                appearance: none;
                width: 14px;
                height: 14px;
                border-radius: 50%;
                background: var(--accent);
                cursor: pointer;
                border: none;
            }
            input[type='range']:focus {
                opacity: 0.8;
            }
            input[type='range']:focus::-webkit-slider-thumb {
                box-shadow: 0 0 0 3px rgba(var(--accent-rgb, 255 255 255), 0.25);
            }
            .input-with-unit .textInput {
                width: 80px;
                margin: 0;
            }
            .unit-symbol {
                color: var(--text-secondary);
                font-size: 14px;
                font-weight: 500;
                flex-shrink: 0;
            }
            .textInput {
                width: 100%;
                padding: 10px 12px;
                background: var(--bg-primary);
                border: 1px solid var(--border);
                border-radius: 4px;
                color: var(--text-primary);
                font-size: 14px;
                transition: border-color 0.2s;
            }
            .textInput:focus {
                outline: none;
                border-color: var(--accent-muted);
            }
            .button {
                width: 100%;
                padding: 12px;
                background: var(--accent);
                color: var(--bg-primary);
                border: none;
                border-radius: 4px;
                font-size: 14px;
                font-weight: 600;
                cursor: pointer;
                transition: background 0.2s;
            }
            .button:hover {
                background: var(--accent-hover);
            }
            .link {
                color: var(--accent-muted);
                text-decoration: none;
                font-size: 12px;
            }
            .link:hover {
                color: var(--accent);
                text-decoration: none;
            }
            #createLastFmApiKey {
                color: var(--link-color);
            }
            #createLastFmApiKey:hover {
                color: var(--link-hover);
            }
            body::-webkit-scrollbar {
                width: 8px;
            }
            
            @media screen and (min-width: 0\\0) {
                body {
                    overflow-y: auto;
                }
            }

            .webhook-example-container {
                margin-top: 8px;
            }
            .example-toggle {
                display: flex;
                align-items: center;
                cursor: pointer;
                padding: 8px 0;
                font-size: 12px;
                color: var(--accent);
                user-select: none;
            }
            .example-toggle:hover {
                color: var(--accent-hover);
            }
            .example-toggle-text {
                margin-right: 6px;
            }
            .example-toggle-icon {
                width: 16px;
                height: 16px;
                fill: currentColor;
                transition: transform 0.2s ease;
                transform: rotate(-90deg);
            }
            .example-toggle.expanded .example-toggle-icon {
                transform: rotate(0deg);
            }
            .example-content {
                margin-top: 8px;
                padding: 12px;
                background: var(--bg-secondary);
                border-radius: 6px;
                border: 1px solid var(--border);
            }
            .example-json {
                font-family: 'Consolas', 'Monaco', 'Courier New', monospace;
                font-size: 11px;
                color: var(--text-primary);
                margin: 0;
                white-space: pre-wrap;
                line-height: 1.4;
            }
            .theme-selector {
                min-width: 150px;
                padding: 8px 12px;
                background: var(--bg-primary);
                border: 1px solid var(--border);
                border-radius: 4px;
                color: var(--text-primary);
                font-size: 14px;
                cursor: pointer;
                transition: border-color 0.2s;
            }
            .theme-selector:focus {
                outline: none;
                border-color: var(--accent-muted);
            }
            .theme-controls {
                display: flex;
                gap: 8px;
                margin-top: 10px;
            }
            .theme-button {
                flex: 1;
                padding: 10px 12px;
                background: var(--bg-secondary);
                border: 1px solid var(--border);
                border-radius: 4px;
                color: var(--text-primary);
                font-size: 13px;
                cursor: pointer;
                transition: all 0.2s;
            }
            .theme-button:hover {
                background: var(--bg-hover);
                border-color: var(--accent-muted);
            }

            .plugin-list {
                display: flex;
                flex-direction: column;
                gap: 8px;
                margin-top: 10px;
            }
            .plugin-card {
                background: var(--bg-primary);
                border: 1px solid var(--border);
                border-radius: 6px;
                padding: 10px 12px;
                transition: border-color 0.2s;
            }
            .plugin-card:hover {
                border-color: var(--accent-muted);
            }
            .plugin-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
            }
            .plugin-header > span {
                display: flex;
                flex-direction: row;
                align-items: center;
                gap: 6px;
            }
            .plugin-name {
                font-size: 14px;
                font-weight: 600;
                color: var(--text-primary);
                line-height: 1;
            }
            .plugin-name.has-homepage {
                cursor: pointer;
                transition: color 0.2s;
            }
            .plugin-name.has-homepage:hover {
                color: var(--link-color);
                text-decoration: underline;
            }
            .plugin-version {
                font-size: 11px;
                color: var(--text-secondary);
                line-height: 1;
            }
            .plugin-desc {
                font-size: 12px;
                color: var(--text-secondary);
                margin-top: 4px;
            }
            .plugin-author {
                font-size: 11px;
                color: var(--text-secondary);
                margin-top: 2px;
            }
            .no-plugins {
                font-size: 13px;
                color: var(--text-secondary);
                text-align: center;
                padding: 12px 0;
            }

            .preview-container {
                margin-top: 12px;
                animation: slideIn 0.3s ease;
            }
            
            @keyframes slideIn {
                from {
                    opacity: 0;
                    transform: translateY(-10px);
                }
                to {
                    opacity: 1;
                    transform: translateY(0);
                }
            }

            .preview-panel {
                background: var(--bg-secondary);
                border: 1px solid var(--border);
                border-radius: 8px;
                padding: 16px;
                box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
            }

            .preview-header-inline {
                margin-bottom: 12px;
                padding-bottom: 8px;
                border-bottom: 1px solid var(--border);
            }

            .preview-title-inline {
                font-size: 14px;
                font-weight: 600;
                color: var(--accent);
            }

            .discord-preview {
                font-family: 'Whitney', 'Helvetica Neue', Helvetica, Arial, sans-serif;
                background: var(--bg-primary);
                border-radius: 8px;
                padding: 16px;
                border: 1px solid var(--border);
            }

            .user-info-preview {
                display: flex;
                align-items: center;
                margin-bottom: 12px;
            }

            .user-avatar-preview {
                width: 40px;
                height: 40px;
                border-radius: 50%;
                background: var(--bg-secondary);
                margin-right: 12px;
                position: relative;
                background-image: url('data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="gray"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>');
                background-size: 20px;
                background-position: center;
                background-repeat: no-repeat;
            }

            .status-indicator-preview {
                position: absolute;
                bottom: -2px;
                right: -2px;
                width: 16px;
                height: 16px;
                border-radius: 50%;
                background: #43b581;
                border: 2px solid var(--bg-primary);
            }

            .user-details-preview {
                flex: 1;
            }

            .username-preview {
                font-size: 16px;
                font-weight: 600;
                color: var(--text-primary);
                margin-bottom: 2px;
            }

            .user-tag-preview {
                font-size: 14px;
                color: var(--text-secondary);
            }

            .activity-section-preview {
                margin-top: 8px;
            }

            .activity-header-preview {
                font-size: 12px;
                font-weight: 700;
                text-transform: uppercase;
                color: var(--text-secondary);
                margin-bottom: 8px;
                letter-spacing: 0.025em;
                display: flex;
                align-items: center;
                gap: 4px;
            }

            .activity-content-preview {
                display: inline-block;
                width: 100%;
                animation: fadeInPreview 0.3s ease;
            }

            .activity-row-preview {
                display: flex;
                width: 100%;
                vertical-align: top;
            }

            .activity-image-preview {
                width: 60px;
                height: 60px;
                border-radius: 8px;
                background: var(--bg-secondary);
                position: relative;
                overflow: hidden;
                display: inline-block;
                vertical-align: top;
                margin-right: 12px;
            }

            .activity-image-preview img {
                width: 100%;
                height: 100%;
                object-fit: cover;
                border-radius: 8px;
            }

            .small-icon-preview {
                position: absolute;
                bottom: -4px;
                right: -4px;
                width: 24px;
                height: 24px;
                border-radius: 50%;
                background: var(--bg-primary);
                border: 2px solid var(--bg-primary);
                display: flex;
                align-items: center;
                justify-content: center;
            }

            .soundcloud-icon-preview {
                width: 16px;
                height: 16px;
                fill: #ff5500;
            }

            .activity-details-preview {
                display: inline-block;
                vertical-align: top;
                width: calc(100% - 72px);
                min-width: 0;
            }

            @keyframes fadeInPreview {
                from {
                    opacity: 0;
                    transform: translateY(5px);
                }
                to {
                    opacity: 1;
                    transform: translateY(0);
                }
            }

            .activity-name-preview {
                font-size: 14px;
                font-weight: 600;
                color: var(--text-primary);
                margin-bottom: 2px;
                word-wrap: break-word;
            }

            .activity-details-text-preview {
                font-size: 14px;
                color: var(--text-primary);
                margin-bottom: 1px;
                word-wrap: break-word;
            }

            .activity-state-preview {
                font-size: 14px;
                color: var(--text-primary);
                margin-bottom: 4px;
                word-wrap: break-word;
            }

            .progress-bar-container-preview {
                margin: 8px 0;
            }

            .progress-bar-preview {
                width: 100%;
                height: 4px;
                background: var(--bg-secondary);
                border-radius: 2px;
                overflow: hidden;
                position: relative;
            }

            .progress-bar-fill-preview {
                height: 100%;
                background: #5865f2;
                border-radius: 2px;
                transition: width 0.3s ease;
                width: 0%;
            }

            .time-display-preview {
                display: flex;
                justify-content: space-between;
                font-size: 11px;
                color: var(--text-secondary);
                margin-top: 4px;
            }

            .activity-buttons-preview {
                display: flex;
                gap: 8px;
                margin-top: 8px;
            }

            .activity-button-preview {
                flex: 1;
                padding: 8px 16px;
                background: var(--bg-secondary);
                border: 1px solid var(--border);
                border-radius: 4px;
                color: var(--text-primary);
                font-size: 12px;
                font-weight: 500;
                cursor: pointer;
                transition: all 0.15s ease;
                text-decoration: none;
                text-align: center;
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 4px;
            }

            .activity-button-preview:hover {
                background: var(--bg-hover);
                border-color: var(--accent-muted);
            }

            .no-activity-preview {
                text-align: center;
                color: var(--text-secondary);
                font-size: 14px;
                padding: 24px 16px;
                font-style: italic;
            }
        </style>
        <button class="close-btn" id="close-settings" title="${this.translationService.translate('closeSettings')}" data-i18n-title="closeSettings">
            <svg viewBox="0 0 24 24">
                <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>
            </svg>
        </button>
        <div class="settings-panel">
            <div class="setting-group">
                <h2 data-i18n="client">${this.translationService.translate('client')}</h2>
                <div class="setting-item">
                    <span data-i18n="darkMode">${this.translationService.translate('darkMode')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="darkMode" ${theme !== 'light' ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="description" data-i18n="darkModeDescription">${this.translationService.translate('darkModeDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="languageLabel">${this.translationService.translate('languageLabel')}</span>
                    <select id="appLanguage" class="theme-selector" style="min-width: 140px;">
                        <option value="en" ${this.store.get('appLanguage', 'en') === 'en' ? 'selected' : ''}>English</option>
                        <option value="ru" ${this.store.get('appLanguage', 'en') === 'ru' ? 'selected' : ''}>Русский</option>
                        <option value="es" ${this.store.get('appLanguage', 'en') === 'es' ? 'selected' : ''}>Español</option>
                        <option value="pt-BR" ${this.store.get('appLanguage', 'en') === 'pt-BR' ? 'selected' : ''}>Português</option>
                    </select>
                </div>
                <div class="description" data-i18n="languageDescription">${this.translationService.translate('languageDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="minimizeToTray">${this.translationService.translate('minimizeToTray')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="minimizeToTray" ${this.store.get('minimizeToTray', true) ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="description" data-i18n="minimizeToTrayDescription">${this.translationService.translate('minimizeToTrayDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="enableNavigationControls">${this.translationService.translate('enableNavigationControls')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="navigationControlsEnabled" ${this.store.get('navigationControlsEnabled', false) ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="description" data-i18n="navigationControlsDescription">${this.translationService.translate('navigationControlsDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="uiScale">${this.translationService.translate('uiScale')}</span>
                    <div class="input-with-unit">
                        <input type="range" id="uiScale" min="0.5" max="2" step="0.05" value="${
                            this.store.get('uiScale', 1) as number
                        }">
                        <span class="unit-symbol" id="uiScaleValue">${Math.round((this.store.get('uiScale', 1) as number) * 100)}%</span>
                    </div>
                </div>
                <div class="description" data-i18n="uiScaleDescription">${this.translationService.translate('uiScaleDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="enableAutoUpdater">${this.translationService.translate('enableAutoUpdater')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="autoUpdaterEnabled" ${this.store.get('autoUpdaterEnabled', true) ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="setting-item">
                    <span data-i18n="enableTrackParser">${this.translationService.translate('enableTrackParser')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="trackParserEnabled" ${this.store.get('trackParserEnabled', true) ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="description" data-i18n="trackParserDescription">${this.translationService.translate('trackParserDescription')}</div>
                <div class="description" data-i18n="autoUpdaterDescription">${this.translationService.translate('autoUpdaterDescription')}</div>
            </div>

            <div class="setting-group">
                <h2 data-i18n="cache">${this.translationService.translate('cache')}</h2>
                <div class="setting-item">
                    <span data-i18n="cacheAudio">${this.translationService.translate('cacheAudio')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="cacheAudioEnabled" ${this.store.get('cacheAudioEnabled', true) ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="description" data-i18n="cacheAudioDescription">${this.translationService.translate('cacheAudioDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="prefetchNext">${this.translationService.translate('prefetchNext')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="prefetchNextEnabled" ${this.store.get('prefetchNextEnabled', true) ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="description" data-i18n="prefetchNextDescription">${this.translationService.translate('prefetchNextDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="cacheArt">${this.translationService.translate('cacheArt')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="cacheArtEnabled" ${this.store.get('cacheArtEnabled', true) ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="description" data-i18n="cacheArtDescription">${this.translationService.translate('cacheArtDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="playedMark">${this.translationService.translate('playedMark')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="playedMarkEnabled" ${this.store.get('playedMarkEnabled', true) ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="description" data-i18n="playedMarkDescription">${this.translationService.translate('playedMarkDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="cacheLimit">${this.translationService.translate('cacheLimit')}</span>
                    <input type="number" class="textInput" id="cacheMaxMB" min="50" max="51200" value="${this.store.get('cacheMaxMB', 2048)}" style="width: 90px">
                </div>
                <div class="description" data-i18n="cacheLimitDescription">${this.translationService.translate('cacheLimitDescription')}</div>
                <div class="setting-item">
                    <span><span data-i18n="cacheSize">${this.translationService.translate('cacheSize')}</span>: <span id="cacheSizeValue">…</span></span>
                    <button class="button" id="clearCacheBtn" data-i18n="clearCache">${this.translationService.translate('clearCache')}</button>
                </div>
                <div class="setting-item">
                    <span data-i18n="cacheApiTtl">${this.translationService.translate('cacheApiTtl')}</span>
                    <input type="number" class="textInput" id="cacheApiTtl" min="5" max="10080" value="${this.store.get('cacheApiTtl', 60)}" style="width: 80px">
                </div>
                <div class="description" data-i18n="cacheApiTtlDescription">${this.translationService.translate('cacheApiTtlDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="cacheContents">${this.translationService.translate('cacheContents')}</span>
                    <button class="button" id="showCacheContentsBtn" data-i18n="cacheContents">${this.translationService.translate('cacheContents')}</button>
                </div>
                <div id="cacheContentsBox" style="display:none;max-height:220px;overflow-y:auto;background:var(--bg-secondary, #1e1e1e);border-radius:8px;padding:10px;font-size:11px;line-height:1.6;margin-top:6px"></div>
            </div>

            <div class="setting-group">
                <h2 data-i18n="sessionAndNetwork">
                    ${this.translationService.translate('sessionAndNetwork')}
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
                        <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z"/>
                    </svg>
                </h2>
                <div class="setting-item">
                    <span data-i18n="exportSession">${this.translationService.translate('exportSession')}</span>
                    <div>
                        <button class="button" id="exportSessionBtn" data-i18n="exportSession">${this.translationService.translate('exportSession')}</button>
                        <button class="button" id="importSessionBtn" data-i18n="importSession">${this.translationService.translate('importSession')}</button>
                        <button class="button" id="openDataFolderBtn" data-i18n="openDataFolder">${this.translationService.translate('openDataFolder')}</button>
                    </div>
                </div>
                <div class="description" data-i18n="sessionDescription">${this.translationService.translate('sessionDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="lanApi">${this.translationService.translate('lanApi')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="lanApiEnabled" ${this.store.get('lanApiEnabled', false) ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="setting-item">
                    <span data-i18n="lanApiPort">${this.translationService.translate('lanApiPort')}</span>
                    <input type="text" class="textInput" id="lanApiPort" value="${this.store.get('lanApiPort', '7345')}" style="width: 90px">
                </div>
                <div class="description" data-i18n="lanApiDescription">${this.translationService.translate('lanApiDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="lyricsEnabled">${this.translationService.translate('lyricsEnabled')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="lyricsEnabled" ${this.store.get('lyricsEnabled', false) ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="description" data-i18n="lyricsDescription">${this.translationService.translate('lyricsDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="lyricsOpacity">${this.translationService.translate('lyricsOpacity')}</span>
                    <input type="range" id="lyricsOpacity" min="20" max="100" step="5" value="${this.store.get('lyricsOpacity', 100)}" style="width: 140px">
                    <span id="lyricsOpacityValue" style="min-width:36px;text-align:right;font-size:12px">${this.store.get('lyricsOpacity', 100)}%</span>
                </div>
                <div class="setting-item">
                    <span data-i18n="lyricsFontSize">${this.translationService.translate('lyricsFontSize')}</span>
                    <input type="range" id="lyricsFontSize" min="12" max="32" step="1" value="${this.store.get('lyricsFontSize', 18)}" style="width: 140px">
                    <span id="lyricsFontSizeValue" style="min-width:36px;text-align:right;font-size:12px">${this.store.get('lyricsFontSize', 18)}px</span>
                </div>
                <div class="setting-item">
                    <span data-i18n="lyricsAlwaysOnTop">${this.translationService.translate('lyricsAlwaysOnTop')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="lyricsAlwaysOnTop" ${this.store.get('lyricsAlwaysOnTop', true) ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="setting-item">
                    <span data-i18n="lyricsHideDelay">${this.translationService.translate('lyricsHideDelay')}</span>
                    <input type="range" id="lyricsHideDelay" min="0.1" max="2" step="0.1" value="${this.store.get('lyricsHideDelay', 2)}" style="width: 140px">
                    <span id="lyricsHideDelayValue" style="min-width:36px;text-align:right;font-size:12px">${(this.store.get('lyricsHideDelay', 2) as number).toFixed(1)}s</span>
                </div>
            </div>

            <div class="setting-group">
                <h2 data-i18n="playlists">${this.translationService.translate('playlists')}</h2>
                <div class="setting-item">
                    <span data-i18n="exportLikes">${this.translationService.translate('exportLikes')}</span>
                    <button class="button" id="exportLikesBtn" data-i18n="exportLikes">${this.translationService.translate('exportLikes')}</button>
                </div>
                <div class="setting-item">
                    <span data-i18n="exportPlaylists">${this.translationService.translate('exportPlaylists')}</span>
                    <button class="button" id="exportPlaylistsBtn" data-i18n="exportPlaylists">${this.translationService.translate('exportPlaylists')}</button>
                </div>
                <div class="setting-item">
                    <span data-i18n="exportSelectedPlaylist">${this.translationService.translate('exportSelectedPlaylist')}</span>
                    <div>
                        <select id="accountPlaylistSelector" class="theme-selector" style="min-width: 150px; max-width: 190px">
                            <option value="">…</option>
                        </select>
                        <button class="button" id="refreshPlaylistsBtn" data-i18n="refreshPlaylists">${this.translationService.translate('refreshPlaylists')}</button>
                        <button class="button" id="exportSelectedPlaylistBtn" data-i18n="exportSelectedPlaylist">${this.translationService.translate('exportSelectedPlaylist')}</button>
                    </div>
                </div>
                <div class="setting-item">
                    <span data-i18n="importPlaylist">${this.translationService.translate('importPlaylist')}</span>
                    <div>
                        <input type="text" class="textInput" id="playlistName" placeholder="${this.translationService.translate('playlistNamePlaceholder')}" data-i18n-placeholder="playlistNamePlaceholder" style="width: 160px">
                        <button class="button" id="importPlaylistBtn" data-i18n="importPlaylist">${this.translationService.translate('importPlaylist')}</button>
                    </div>
                </div>
                <div class="description" data-i18n="playlistsDescription">${this.translationService.translate('playlistsDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="previewImport">${this.translationService.translate('previewImport')}</span>
                    <button class="button" id="previewImportBtn" data-i18n="previewImport">${this.translationService.translate('previewImport')}</button>
                </div>
                <div id="playlistStatus" class="description"></div>
                <div id="playlistPreview" style="display:none;max-height:180px;overflow-y:auto;background:var(--bg-secondary, #1e1e1e);border-radius:8px;padding:10px;font-size:12px;line-height:1.7"></div>
            </div>

            <div class="setting-group">
                <h2>
                    UI Customization
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
                        <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z"/>
                    </svg>
                </h2>
                <div class="setting-item">
                    <span data-i18n="hidePromotions">${this.translationService.translate('hidePromotions')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="hidePromotions" ${this.store.get('hidePromotions', true) ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="description" data-i18n="hidePromotionsDescription">${this.translationService.translate('hidePromotionsDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="hideEventsNearYou">${this.translationService.translate('hideEventsNearYou')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="hideEventsNearYou" ${this.store.get('hideEventsNearYou', true) ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="description" data-i18n="hideEventsNearYouDescription">${this.translationService.translate('hideEventsNearYouDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="hideArtistUpsells">${this.translationService.translate('hideArtistUpsells')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="hideArtistUpsells" ${this.store.get('hideArtistUpsells', true) ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="description" data-i18n="hideArtistUpsellsDescription">${this.translationService.translate('hideArtistUpsellsDescription')}</div>
            </div>
			
			<div class="setting-group">
                <h2>
                    Account Manager
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/>
                    </svg>
                </h2>
                <div class="setting-item">
                    <span>Switch Account</span>
                    <div style="display: flex; gap: 8px; align-items: center;">
                        <select id="accountSelector" class="theme-selector" style="min-width: 120px;">
                        </select>
                        <button id="addAccountBtn" class="theme-button" style="padding: 8px; flex: 0; min-width: 36px; display: flex; justify-content: center;" title="Add Account">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>
                        </button>
                    </div>
                </div>
                <div class="setting-item" style="margin-top: 4px;">
                    <span></span>
                    <button id="logoutBtn" class="theme-button" style="background: var(--bg-hover); color: #ff5500;">Log Out of Current Account</button>
                </div>
                <div class="description">App will restart to load new session safely.</div>
            </div>

            <div class="setting-group">
                <h2 data-i18n="adBlocker">${this.translationService.translate('adBlocker')}</h2>
                <div class="setting-item">
                    <span data-i18n="enableAdBlocker">${this.translationService.translate('enableAdBlocker')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="adBlocker" ${this.store.get('adBlocker') ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="description" data-i18n="adBlockerDescription">${this.translationService.translate('adBlockerDescription')}</div>
                <div class="description" data-i18n="changesAppRestart">${this.translationService.translate('changesAppRestart')}</div>
            </div>

            <div class="setting-group">
                <h2 data-i18n="proxy">${this.translationService.translate('proxy')}</h2>
                <div class="setting-item">
                    <span data-i18n="enableProxy">${this.translationService.translate('enableProxy')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="proxyEnabled" ${this.store.get('proxyEnabled') ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="input-group" id="proxyFields" style="display: ${
                    this.store.get('proxyEnabled') ? 'block' : 'none'
                }">
                    <input type="text" class="textInput" id="proxyHost" placeholder="${this.translationService.translate('proxyHost')}" data-i18n-placeholder="proxyHost" value="${
                        this.store.get('proxyHost') || ''
                    }">
                    <input type="text" class="textInput" id="proxyPort" placeholder="${this.translationService.translate('proxyPort')}" data-i18n-placeholder="proxyPort" value="${
                        this.store.get('proxyPort') || ''
                    }">
                </div>
                <div class="description" data-i18n="proxyDescription">${this.translationService.translate('proxyDescription')}</div>
            </div>

            <div class="setting-group">
                <h2 data-i18n="lastfm">
                    ${this.translationService.translate('lastfm')}
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
                        <path d="M10.599 17.211l-.881-2.393s-1.433 1.596-3.579 1.596c-1.9 0-3.249-1.652-3.249-4.296 0-3.385 1.708-4.596 3.388-4.596 2.418 0 3.184 1.568 3.845 3.578l.871 2.751c.87 2.672 2.508 4.818 7.238 4.818 3.386 0 5.673-1.037 5.673-3.77 0-2.209-1.258-3.358-3.595-3.906l-1.738-.381c-1.193-.274-1.546-.763-1.546-1.59 0-.934.736-1.485 1.937-1.485 1.313 0 2.024.488 2.14 1.652l2.745-.33c-.225-2.511-1.937-3.541-4.745-3.541-2.479 0-4.897.934-4.897 3.947 0 1.877.902 3.063 3.172 3.608l1.871.439c1.402.332 1.866.916 1.866 1.713 0 1.021-.992 1.441-2.869 1.441-2.779 0-3.936-1.457-4.596-3.469l-.901-2.75c-1.156-3.574-3.004-4.896-6.669-4.896C2.147 5.297 0 7.802 0 12.244c0 4.325 2.208 6.638 6.169 6.638 3.193 0 4.43-1.671 4.43-1.671z"/>
                    </svg>
                </h2>
                <div class="setting-item">
                    <span data-i18n="enableLastFm">${this.translationService.translate('enableLastFm')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="lastFmEnabled" ${this.store.get('lastFmEnabled') ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="input-group" id="lastFmFields" style="display: ${
                    this.store.get('lastFmEnabled') ? 'block' : 'none'
                }">
                    <input type="text" class="textInput" id="lastFmApiKey" placeholder="${this.translationService.translate('lastFmApiKey')}" data-i18n-placeholder="lastFmApiKey" value="${
                        this.store.get('lastFmApiKey') || ''
                    }">
                    <input type="password" class="textInput" id="lastFmSecret" placeholder="${this.translationService.translate('lastFmApiSecret')}" data-i18n-placeholder="lastFmApiSecret" value="${
                        this.store.get('lastFmSecret') || ''
                    }">
                </div>
                <div class="description" data-i18n="lastFmDescription">${this.translationService.translate('lastFmDescription')}</div>
                <div class="description">
                    <a href="#" id="createLastFmApiKey" class="link" data-i18n="createApiKeyLastFm">${this.translationService.translate('createApiKeyLastFm')}</a>
                    - <span data-i18n="noCallbackUrl">${this.translationService.translate('noCallbackUrl')}</span>
                </div>
            </div>

            <div class="setting-group">
                <h2 data-i18n="webhooks">
                    ${this.translationService.translate('webhooks')}
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
                        <path d="M10.59 13.41c.41.39.41 1.03 0 1.42-.39.39-1.03.39-1.42 0a5.003 5.003 0 0 1 0-7.07l3.54-3.54a5.003 5.003 0 0 1 7.07 0 5.003 5.003 0 0 1 0 7.07l-1.49 1.49c.01-.82-.12-1.64-.4-2.42l.47-.48a2.982 2.982 0 0 0 0-4.24 2.982 2.982 0 0 0-4.24 0l-3.53 3.53a2.982 2.982 0 0 0 0 4.24zm2.82-4.24c.39-.39 1.03-.39 1.42 0a5.003 5.003 0 0 1 0 7.07l-3.54 3.54a5.003 5.003 0 0 1-7.07 0 5.003 5.003 0 0 1 0-7.07l1.49-1.49c-.01.82.12 1.64.4 2.42l-.47.48a2.982 2.982 0 0 0 0 4.24 2.982 2.982 0 0 0 4.24 0l3.53-3.53a2.982 2.982 0 0 0 0-4.24z"/>
                    </svg>
                </h2>
                <div class="setting-item">
                    <span data-i18n="enableWebhooks">${this.translationService.translate('enableWebhooks')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="webhookEnabled" ${this.store.get('webhookEnabled') ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="input-group" id="webhookFields" style="display: ${
                    this.store.get('webhookEnabled') ? 'block' : 'none'
                }">
                    <input type="url" class="textInput" id="webhookUrl" placeholder="${this.translationService.translate('webhookUrl')}" data-i18n-placeholder="webhookUrl" value="${
                        this.store.get('webhookUrl') || ''
                    }">
                    <div class="setting-item">
                        <span data-i18n="webhookTrigger">${this.translationService.translate('webhookTrigger')}</span>
                        <div class="input-with-unit">
                            <input type="number" id="webhookTriggerPercentage" class="textInput" style="width: 80px;" min="0" max="100" step="1" value="${
                                this.store.get('webhookTriggerPercentage') || 50
                            }">
                            <span class="unit-symbol">%</span>
                        </div>
                    </div>
                </div>
                <div class="description" data-i18n="webhookDescription">
                    ${this.translationService.translate('webhookDescription')}
                </div>
                <div class="webhook-example-container" id="webhookFields2" style="display: ${
                    this.store.get('webhookEnabled') ? 'block' : 'none'
                }">
                    <div class="example-toggle" id="webhookExampleToggle">
                        <span class="example-toggle-text" data-i18n="showWebhookExample">${this.translationService.translate('showWebhookExample')}</span>
                        <svg class="example-toggle-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
                            <path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z"/>
                        </svg>
                    </div>
                    <div class="example-content" id="webhookExampleContent" style="display: none;">
                        <pre class="example-json">{
  "timestamp": "2025-08-12T14:30:45.123Z",
  "artist": "Artist Name",
  "track": "Track Title", 
  "duration": 240,
  "trackArt": "https://example.com/artwork.jpg",
  "originUrl": "https://soundcloud.com/track-url"
}</pre>
                    </div>
                </div>
            </div>

            <div class="setting-group">
                <h2 data-i18n="discord">
                    ${this.translationService.translate('discord')}
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
                        <path d="M20.317 4.369a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.211.375-.444.864-.608 1.249a18.707 18.707 0 0 0-5.487 0 12.505 12.505 0 0 0-.617-1.249.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.369a.07.07 0 0 0-.032.027C.533 9.045-.32 13.579.099 18.057a.082.082 0 0 0 .031.056 19.911 19.911 0 0 0 5.993 3.03.077.077 0 0 0 .084-.028c.464-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.105 13.184 13.184 0 0 1-1.872-.9.077.077 0 0 1-.008-.128c.126-.094.252-.192.373-.291a.075.075 0 0 1 .077-.01c3.927 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.009c.122.099.247.197.374.291a.077.077 0 0 1-.006.128 12.509 12.509 0 0 1-1.873.899.076.076 0 0 0-.04.106c.36.698.772 1.363 1.225 1.993a.076.076 0 0 0 .084.028 19.876 19.876 0 0 0 6.002-3.03.077.077 0 0 0 .031-.056c.5-5.177-.838-9.665-3.546-13.661a.067.067 0 0 0-.033-.027zM8.02 15.331c-1.182 0-2.156-1.085-2.156-2.419 0-1.333.955-2.418 2.156-2.418 1.213 0 2.187 1.096 2.156 2.419 0 1.333-.955 2.418-2.156 2.418zm7.974 0c-1.182 0-2.156-1.085-2.156-2.419 0-1.333.955-2.418 2.156-2.418 1.213 0 2.187 1.096 2.156 2.419 0 1.333-.943 2.418-2.156 2.418z"/>
                    </svg>
                </h2>
                <div class="setting-item">
                    <span data-i18n="enableRichPresence">${this.translationService.translate('enableRichPresence')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="discordRichPresence" ${
                            this.store.get('discordRichPresence') ? 'checked' : ''
                        }>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="description" data-i18n="enableRichPresenceDescription">${this.translationService.translate('enableRichPresenceDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="displayWhenPaused">${this.translationService.translate('displayWhenPaused')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="displayWhenIdling" ${
                            this.store.get('displayWhenIdling') ? 'checked' : ''
                        }>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="description" data-i18n="displayWhenPausedDescription">${this.translationService.translate('displayWhenPausedDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="displaySmallIcon">${this.translationService.translate('displaySmallIcon')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="displaySCSmallIcon" ${
                            this.store.get('displaySCSmallIcon') ? 'checked' : ''
                        }>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="description" data-i18n="displaySmallIconDescription">${this.translationService.translate('displaySmallIconDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="displayButtons">${this.translationService.translate('displayButtons')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="displayButtons" ${this.store.get('displayButtons') ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="description" data-i18n="displayButtonsDescription">${this.translationService.translate('displayButtonsDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="useArtistInStatusLine">${this.translationService.translate('useArtistInStatusLine')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="useArtistInStatusLineToggle" ${
                            (this.store.get('statusDisplayType') as number) === 1 ? 'checked' : ''
                        }>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="description" data-i18n="useArtistInStatusLineDescription">${this.translationService.translate('useArtistInStatusLineDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="rpcHideTitles">${this.translationService.translate('rpcHideTitles')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="rpcHideTitles" ${this.store.get('rpcHideTitles', false) ? 'checked' : ''}>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="description" data-i18n="rpcHideTitlesDescription">${this.translationService.translate('rpcHideTitlesDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="rpcTemplateDetails">${this.translationService.translate('rpcTemplateDetails')}</span>
                    <select id="rpcDetailsPreset" class="theme-selector" style="min-width: 200px">
                        <option value="default" data-template="" data-i18n="rpcOptDefault">${this.translationService.translate('rpcOptDefault')}</option>
                        <option value="artist" data-template="{artist}" data-i18n="rpcOptArtist">${this.translationService.translate('rpcOptArtist')}</option>
                        <option value="artistTitle" data-template="{artist} — {title}" data-i18n="rpcOptArtistTitle">${this.translationService.translate('rpcOptArtistTitle')}</option>
                        <option value="titleArtist" data-template="{title} — {artist}" data-i18n="rpcOptTitleArtist">${this.translationService.translate('rpcOptTitleArtist')}</option>
                        <option value="elapsed" data-template="{elapsed}" data-i18n="rpcOptElapsed">${this.translationService.translate('rpcOptElapsed')}</option>
                        <option value="elapsedDuration" data-template="{elapsed} / {duration}" data-i18n="rpcOptElapsedDuration">${this.translationService.translate('rpcOptElapsedDuration')}</option>
                        <option value="volume" data-template="🔊 {volume}" data-i18n="rpcOptVolume">${this.translationService.translate('rpcOptVolume')}</option>
                        <option value="custom" data-i18n="rpcOptCustom">${this.translationService.translate('rpcOptCustom')}</option>
                    </select>
                </div>
                <div class="setting-item" id="rpcDetailsTemplateWrap" style="display:none">
                    <span></span>
                    <input type="text" class="textInput" id="rpcDetailsTemplate" value="${String(this.store.get('rpcDetailsTemplate', '')).replace(/"/g, '&quot;')}" placeholder="{title}" style="width: 230px">
                </div>
                <div class="setting-item">
                    <span data-i18n="rpcTemplateState">${this.translationService.translate('rpcTemplateState')}</span>
                    <select id="rpcStatePreset" class="theme-selector" style="min-width: 200px">
                        <option value="default" data-template="" data-i18n="rpcOptDefault">${this.translationService.translate('rpcOptDefault')}</option>
                        <option value="artist" data-template="{artist}" data-i18n="rpcOptArtist">${this.translationService.translate('rpcOptArtist')}</option>
                        <option value="artistTitle" data-template="{artist} — {title}" data-i18n="rpcOptArtistTitle">${this.translationService.translate('rpcOptArtistTitle')}</option>
                        <option value="titleArtist" data-template="{title} — {artist}" data-i18n="rpcOptTitleArtist">${this.translationService.translate('rpcOptTitleArtist')}</option>
                        <option value="elapsed" data-template="{elapsed}" data-i18n="rpcOptElapsed">${this.translationService.translate('rpcOptElapsed')}</option>
                        <option value="elapsedDuration" data-template="{elapsed} / {duration}" data-i18n="rpcOptElapsedDuration">${this.translationService.translate('rpcOptElapsedDuration')}</option>
                        <option value="volume" data-template="🔊 {volume}" data-i18n="rpcOptVolume">${this.translationService.translate('rpcOptVolume')}</option>
                        <option value="custom" data-i18n="rpcOptCustom">${this.translationService.translate('rpcOptCustom')}</option>
                    </select>
                </div>
                <div class="setting-item" id="rpcStateTemplateWrap" style="display:none">
                    <span></span>
                    <input type="text" class="textInput" id="rpcStateTemplate" value="${String(this.store.get('rpcStateTemplate', '')).replace(/"/g, '&quot;')}" placeholder="{artist}" style="width: 230px">
                </div>
                <div class="description" data-i18n="rpcTemplateDescription">${this.translationService.translate('rpcTemplateDescription')}</div>
                <div class="setting-item">
                    <span data-i18n="rpcProgress">${this.translationService.translate('rpcProgress')}</span>
                    <select id="rpcProgressType" class="theme-selector">
                        <option value="bar" ${this.store.get('rpcProgressType', 'bar') === 'bar' ? 'selected' : ''}>${this.translationService.translate('rpcProgressBar')}</option>
                        <option value="text" ${this.store.get('rpcProgressType', 'bar') === 'text' ? 'selected' : ''}>${this.translationService.translate('rpcProgressText')}</option>
                        <option value="none" ${this.store.get('rpcProgressType', 'bar') === 'none' ? 'selected' : ''}>${this.translationService.translate('rpcProgressNone')}</option>
                    </select>
                </div>
                <div class="setting-item">
                    <span data-i18n="rpcImage">${this.translationService.translate('rpcImage')}</span>
                    <select id="rpcImageType" class="theme-selector">
                        <option value="artwork" ${this.store.get('rpcImageType', 'artwork') === 'artwork' ? 'selected' : ''}>${this.translationService.translate('rpcImageArtwork')}</option>
                        <option value="logo" ${this.store.get('rpcImageType', 'artwork') === 'logo' ? 'selected' : ''}>${this.translationService.translate('rpcImageLogo')}</option>
                        <option value="none" ${this.store.get('rpcImageType', 'artwork') === 'none' ? 'selected' : ''}>${this.translationService.translate('rpcImageNone')}</option>
                    </select>
                </div>
                <div class="setting-item">
                    <span data-i18n="rpcCustomButton">${this.translationService.translate('rpcCustomButton')}</span>
                    <div>
                        <input type="text" class="textInput" id="rpcCustomButtonLabel" value="${String(this.store.get('rpcCustomButtonLabel', '')).replace(/"/g, '&quot;')}" placeholder="${this.translationService.translate('rpcCustomButtonLabelPlaceholder')}" data-i18n-placeholder="rpcCustomButtonLabelPlaceholder" style="width: 120px">
                        <input type="text" class="textInput" id="rpcCustomButtonUrl" value="${String(this.store.get('rpcCustomButtonUrl', '')).replace(/"/g, '&quot;')}" placeholder="${this.translationService.translate('rpcCustomButtonUrlPlaceholder')}" data-i18n-placeholder="rpcCustomButtonUrlPlaceholder" style="width: 210px">
                    </div>
                </div>
                <div class="setting-item">
                    <span data-i18n="rpcIdle">${this.translationService.translate('rpcIdle')}</span>
                    <input type="text" class="textInput" id="rpcIdleText" value="${String(this.store.get('rpcIdleText', '')).replace(/"/g, '&quot;')}" placeholder="${this.translationService.translate('rpcIdleTextPlaceholder')}" data-i18n-placeholder="rpcIdleTextPlaceholder" style="width: 230px">
                </div>
                <div class="setting-item">
                    <span data-i18n="enableRichPresencePreview">${this.translationService.translate('enableRichPresencePreview')}</span>
                    <label class="toggle">
                        <input type="checkbox" id="richPresencePreviewEnabled" ${
                            this.store.get('richPresencePreviewEnabled', false) ? 'checked' : ''
                        }>
                        <span class="slider"></span>
                    </label>
                </div>
                <div class="description" data-i18n="richPresencePreviewDescription">${this.translationService.translate('richPresencePreviewDescription')}</div>
                
                <div class="preview-container" id="presencePreviewContainer" style="display: ${
                    this.store.get('richPresencePreviewEnabled', false) ? 'block' : 'none'
                }">
                    <div class="preview-panel">
                        <div class="preview-header-inline">
                            <span class="preview-title-inline" data-i18n="richPresencePreviewTitle">${this.translationService.translate('richPresencePreviewTitle')}</span>
                        </div>
                        <div class="discord-preview">
                            <div class="activity-section-preview" id="activitySectionPreview">
                                <div class="no-activity-preview" id="noActivityPreview" data-i18n="noActivityToShow">
                                    ${this.translationService.translate('noActivityToShow')}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <div class="setting-group">
                <h2 data-i18n="customThemes">
                    ${this.translationService.translate('customThemes')}
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 22 22">
                        <path d="M12 3c-4.97 0-9 4.03-9 9s4.03 9 9 9c.83 0 1.5-.67 1.5-1.5 0-.39-.15-.74-.39-1.01-.23-.26-.38-.61-.38-.99 0-.83.67-1.5 1.5-1.5H16c2.76 0 5-2.24 5-5 0-4.42-4.03-8-9-8zm-5.5 9c-.83 0-1.5-.67-1.5-1.5S5.67 9 6.5 9 8 9.67 8 10.5 7.33 12 6.5 12zm3-4C8.67 8 8 7.33 8 6.5S8.67 5 9.5 5s1.5.67 1.5 1.5S10.33 8 9.5 8zm5 0c-.83 0-1.5-.67-1.5-1.5S13.67 5 14.5 5s1.5.67 1.5 1.5S15.33 8 14.5 8zm3 4c-.83 0-1.5-.67-1.5-1.5S16.67 9 17.5 9s1.5.67 1.5 1.5-.67 1.5-1.5 1.5z"/>
                    </svg>
                </h2>
                <div class="setting-item">
                    <span data-i18n="selectCustomTheme">${this.translationService.translate('selectCustomTheme')}</span>
                    <select id="customThemeSelector" class="theme-selector">
                        <option value="none" data-i18n="noTheme">${this.translationService.translate('noTheme')}</option>
                    </select>
                </div>
                <div class="theme-controls">
                    <button id="openThemesFolder" class="theme-button" data-i18n="openThemesFolder">${this.translationService.translate('openThemesFolder')}</button>
                    <button id="refreshThemes" class="theme-button" data-i18n="refreshThemes">${this.translationService.translate('refreshThemes')}</button>
                </div>
                <div class="description" data-i18n="customThemeDescription">${this.translationService.translate('customThemeDescription')}</div>
            </div>

            <div class="setting-group">
                <h2 data-i18n="plugins">
                    ${this.translationService.translate('plugins')}
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
                        <path d="M20.5 11H19V7c0-1.1-.9-2-2-2h-4V3.5C13 2.12 11.88 1 10.5 1S8 2.12 8 3.5V5H4c-1.1 0-1.99.9-1.99 2v3.8H3.5c1.49 0 2.7 1.21 2.7 2.7s-1.21 2.7-2.7 2.7H2V20c0 1.1.9 2 2 2h3.8v-1.5c0-1.49 1.21-2.7 2.7-2.7 1.49 0 2.7 1.21 2.7 2.7V22H17c1.1 0 2-.9 2-2v-4h1.5c1.38 0 2.5-1.12 2.5-2.5S21.88 11 20.5 11z"/>
                    </svg>
                </h2>
                <div class="plugin-list" id="pluginList">
                    <div class="no-plugins" data-i18n="noPluginsFound">${this.translationService.translate('noPluginsFound')}</div>
                </div>
                <div class="theme-controls">
                    <button id="openPluginsFolder" class="theme-button" data-i18n="openPluginsFolder">${this.translationService.translate('openPluginsFolder')}</button>
                    <button id="refreshPlugins" class="theme-button" data-i18n="refreshPlugins">${this.translationService.translate('refreshPlugins')}</button>
                </div>
                <div class="description" data-i18n="pluginsDescription">${this.translationService.translate('pluginsDescription')}</div>
            </div>

            <div class="setting-group">
                <button class="button" id="applyChanges" data-i18n="applyChanges">${this.translationService.translate('applyChanges')}</button>
            </div>

            <div class="setting-group">
                <h2 data-i18n="resetAllSettings">${this.translationService.translate('resetAllSettings')}</h2>
                <div class="setting-item">
                    <span data-i18n="resetCache">${this.translationService.translate('resetCache')}</span>
                    <button class="button" id="resetCacheBtn" data-i18n="reset">${this.translationService.translate('reset')}</button>
                </div>
                <div class="setting-item">
                    <span data-i18n="resetRpc">${this.translationService.translate('resetRpc')}</span>
                    <button class="button" id="resetRpcBtn" data-i18n="reset">${this.translationService.translate('reset')}</button>
                </div>
                <div class="setting-item">
                    <span data-i18n="resetScroll">${this.translationService.translate('resetScroll')}</span>
                    <button class="button" id="resetScrollBtn" data-i18n="reset">${this.translationService.translate('reset')}</button>
                </div>
                <div class="setting-item">
                    <span data-i18n="resetAllSettings">${this.translationService.translate('resetAllSettings')}</span>
                    <button class="button" id="resetAllBtn" style="background:#a83232" data-i18n="resetAllSettings">${this.translationService.translate('resetAllSettings')}</button>
                </div>
                <div class="description" data-i18n="resetAllDescription">${this.translationService.translate('resetAllDescription')}</div>
            </div>
        </div>
        <script>
            ${this.getJavaScript()}
        </script>
        <script>
            // animation handling
            document.addEventListener('DOMContentLoaded', () => {
                document.body.classList.remove('visible');
            });

            // handle close button animation
            document.getElementById('close-settings').addEventListener('click', (e) => {
                e.preventDefault();
                document.body.classList.remove('visible');
                setTimeout(() => {
                    ipcRenderer.send('toggle-settings');
                }, 300);
            });

            // listen for messages
            window.addEventListener('message', (event) => {
                if (event.data === 'hidePanel') {
                    console.log('hidePanel');
                }
            });
        </script>`;
    }

    private getJavaScript(): string {
        return `
            const ipcRenderer = {
                send: (channel, ...args) => window.settingsAPI.send(channel, ...args),
                invoke: (channel, ...args) => window.settingsAPI.invoke(channel, ...args),
                on: (channel, listener) => window.settingsAPI.on(channel, (...args) => listener(null, ...args)),
            };
            const shell = {
                openExternal: (url) => window.settingsAPI.openExternal(url),
                openPath: (targetPath) => window.settingsAPI.openPath(targetPath),
            };

            // data loading functions
            async function loadCustomThemes() {
                try {
                    const themes = await ipcRenderer.invoke('get-custom-themes');
                    const currentTheme = await ipcRenderer.invoke('get-current-custom-theme');
                    const selector = document.getElementById('customThemeSelector');
                    if (!selector) return;
                    
                    while (selector.children.length > 1) {
                        selector.removeChild(selector.lastChild);
                    }
                    
themes.forEach(theme => {
const option = document.createElement('option');
option.value = theme.name;
option.textContent = theme.displayName || (theme.metadata && theme.metadata.name) || theme.name;
selector.appendChild(option);
});
                    
                    selector.value = currentTheme || 'none';
                } catch (error) {
                    console.error('Failed to load custom themes:', error);
                }
            }

            async function loadPlugins() {
                try {
                    const plugins = await ipcRenderer.invoke('get-plugins');
                    const list = document.getElementById('pluginList');
                    if (!list) return;
                    
                    list.innerHTML = '';

                    if (!plugins || plugins.length === 0) {
                        const emptyText = (window.__t && window.__t.noPluginsFound) || 'No plugins found';
                        list.innerHTML = '<div class="no-plugins" data-i18n="noPluginsFound">' + emptyText + '</div>';
                        return;
                    }

                    plugins.forEach(p => {
                        const card = document.createElement('div');
                        card.className = 'plugin-card';
                        const hasHomepage = p.metadata.homepage && p.metadata.homepage.trim() !== '';
                        const nameClass = hasHomepage ? 'plugin-name has-homepage' : 'plugin-name';

                        const header = document.createElement('div');
                        header.className = 'plugin-header';

                        const spanWrapper = document.createElement('span');
                        const nameEl = document.createElement('span');
                        nameEl.className = nameClass;
                        nameEl.textContent = p.metadata.name || p.id;
                        if (hasHomepage) {
                            nameEl.dataset.homepage = p.metadata.homepage;
                            nameEl.title = 'Open homepage';
                            nameEl.addEventListener('click', (e) => {
                                e.stopPropagation();
                                ipcRenderer.send('show-plugin-homepage-dialog', nameEl.dataset.homepage);
                            });
                        }
                        spanWrapper.appendChild(nameEl);

                        const versionEl = document.createElement('span');
                        versionEl.className = 'plugin-version';
                        versionEl.textContent = 'v' + (p.metadata.version || '?');
                        spanWrapper.appendChild(versionEl);
                        header.appendChild(spanWrapper);

                        const toggle = document.createElement('label');
                        toggle.className = 'toggle';
                        const checkbox = document.createElement('input');
                        checkbox.type = 'checkbox';
                        checkbox.dataset.pluginId = p.id;
                        checkbox.checked = p.enabled;
                        checkbox.addEventListener('change', async (e) => {
                            const enabled = e.target.checked;
                            await ipcRenderer.invoke('set-plugin-enabled', p.id, enabled);
                        });
                        const slider = document.createElement('span');
                        slider.className = 'slider';
                        toggle.appendChild(checkbox);
                        toggle.appendChild(slider);
                        header.appendChild(toggle);
                        card.appendChild(header);

                        if (p.metadata.description) {
                            const descEl = document.createElement('div');
                            descEl.className = 'plugin-desc';
                            descEl.textContent = p.metadata.description;
                            card.appendChild(descEl);
                        }

                        if (p.metadata.author && p.metadata.author !== 'Unknown') {
                            const authorEl = document.createElement('div');
                            authorEl.className = 'plugin-author';
                            authorEl.textContent = 'by ' + p.metadata.author;
                            card.appendChild(authorEl);
                        }

                        list.appendChild(card);
                    });
                } catch (error) {
                    console.error('Failed to load plugins:', error);
                }
            }

            async function loadAccounts() {
                try {
                    const data = await ipcRenderer.invoke('get-accounts');
                    const selector = document.getElementById('accountSelector');
                    if (!selector) return;
                    
                    selector.innerHTML = '';
                    data.accounts.forEach(acc => {
                        const option = document.createElement('option');
                        option.value = acc.id;
                        option.textContent = acc.name;
                        selector.appendChild(option);
                    });
                    selector.value = data.currentAccountId || 'default';
                } catch(e) { 
                    console.error('Failed to load accounts:', e); 
                }
            }

            // initilization
            document.addEventListener('DOMContentLoaded', () => {
                loadCustomThemes();
                loadPlugins();
                loadAccounts();
                loadCacheSize();
                // auto-load the account playlists once on panel open (silent on errors)
                loadAccountPlaylists(true);
            });

            // account manager event listeners
            ipcRenderer.on('accounts-updated', loadAccounts);

            const accSelector = document.getElementById('accountSelector');
            if (accSelector) {
                accSelector.addEventListener('change', (e) => {
                    ipcRenderer.send('switch-account', e.target.value);
                });
            }

            const addBtn = document.getElementById('addAccountBtn');
            if (addBtn) {
                addBtn.addEventListener('click', () => {
                    ipcRenderer.send('add-account');
                });
            }

            const logoutBtn = document.getElementById('logoutBtn');
            if (logoutBtn) {
                logoutBtn.addEventListener('click', () => {
                    ipcRenderer.send('logout-account');
                });
            }

            // standard UI event listeners
            document.getElementById('customThemeSelector')?.addEventListener('change', async (e) => {
                const themeName = e.target.value;
                try {
                    await ipcRenderer.invoke('apply-custom-theme', themeName);
                    ipcRenderer.send('setting-changed', { key: 'customTheme', value: themeName });
                } catch (error) {
                    console.error('Failed to apply custom theme:', error);
                }
            });

            document.getElementById('openThemesFolder')?.addEventListener('click', async () => {
                try {
                    const themesPath = await ipcRenderer.invoke('get-themes-folder-path');
                    shell.openPath(themesPath);
                } catch (error) {
                    console.error('Failed to open themes folder:', error);
                }
            });

            document.getElementById('refreshThemes')?.addEventListener('click', async () => {
                try {
                    await ipcRenderer.invoke('refresh-custom-themes');
                    await loadCustomThemes();
                } catch (error) {
                    console.error('Failed to refresh themes:', error);
                }
            });

            function escapeHtml(str) {
                if (typeof str !== 'string') return '';
                return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
            }

            document.getElementById('openPluginsFolder')?.addEventListener('click', async () => {
                try {
                    const pluginsPath = await ipcRenderer.invoke('get-plugins-folder-path');
                    shell.openPath(pluginsPath);
                } catch (error) {
                    console.error('Failed to open plugins folder:', error);
                }
            });

            document.getElementById('refreshPlugins')?.addEventListener('click', async () => {
                try {
                    await ipcRenderer.invoke('refresh-plugins');
                    await loadPlugins();
                } catch (error) {
                    console.error('Failed to refresh plugins:', error);
                }
            });

            // UI customization toggles
            document.getElementById('hidePromotions')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'hidePromotions', value: e.target.checked });
            });

            document.getElementById('hideEventsNearYou')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'hideEventsNearYou', value: e.target.checked });
            });

            document.getElementById('hideArtistUpsells')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'hideArtistUpsells', value: e.target.checked });
            });

            document.getElementById('proxyEnabled')?.addEventListener('change', (e) => {
                const isEnabled = e.target.checked;
                document.getElementById('proxyFields').style.display = isEnabled ? 'block' : 'none';
                ipcRenderer.send('setting-changed', { key: 'proxyEnabled', value: isEnabled });
            });

            document.getElementById('proxyHost')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'proxyHost', value: e.target.value });
            });

            document.getElementById('proxyPort')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'proxyPort', value: e.target.value });
            });
            document.getElementById('exportSessionBtn')?.addEventListener('click', () => {
                ipcRenderer.send('export-session');
            });
            document.getElementById('importSessionBtn')?.addEventListener('click', () => {
                ipcRenderer.send('import-session');
            });
            document.getElementById('openDataFolderBtn')?.addEventListener('click', () => {
                ipcRenderer.send('open-data-folder');
            });
            const lyricsEnabledElement = document.getElementById('lyricsEnabled');
            lyricsEnabledElement?.addEventListener('change', (e) => {
                const isEnabled = e.target.checked;
                ipcRenderer.send('setting-changed', { key: 'lyricsEnabled', value: isEnabled });
                if (isEnabled) {
                    ipcRenderer.send('show-lyrics');
                } else {
                    ipcRenderer.send('hide-lyrics');
                }
            });
            const lyricsOpacityEl = document.getElementById('lyricsOpacity');
            if (lyricsOpacityEl) {
                const updateOpacityLabel = () => {
                    const label = document.getElementById('lyricsOpacityValue');
                    if (label) label.textContent = lyricsOpacityEl.value + '%';
                };
                lyricsOpacityEl.addEventListener('input', updateOpacityLabel);
                lyricsOpacityEl.addEventListener('change', () => {
                    updateOpacityLabel();
                    ipcRenderer.send('setting-changed', { key: 'lyricsOpacity', value: Number(lyricsOpacityEl.value) });
                });
            }
            const lyricsFontSizeEl = document.getElementById('lyricsFontSize');
            if (lyricsFontSizeEl) {
                const updateFontLabel = () => {
                    const label = document.getElementById('lyricsFontSizeValue');
                    if (label) label.textContent = lyricsFontSizeEl.value + 'px';
                };
                lyricsFontSizeEl.addEventListener('input', updateFontLabel);
                lyricsFontSizeEl.addEventListener('change', () => {
                    updateFontLabel();
                    ipcRenderer.send('setting-changed', { key: 'lyricsFontSize', value: Number(lyricsFontSizeEl.value) });
                });
            }
            document.getElementById('lyricsAlwaysOnTop')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'lyricsAlwaysOnTop', value: e.target.checked });
            });
            const lyricsHideDelayEl = document.getElementById('lyricsHideDelay');
            if (lyricsHideDelayEl) {
                const updateDelayLabel = () => {
                    const label = document.getElementById('lyricsHideDelayValue');
                    if (label) label.textContent = Number(lyricsHideDelayEl.value).toFixed(1) + 's';
                };
                lyricsHideDelayEl.addEventListener('input', updateDelayLabel);
                lyricsHideDelayEl.addEventListener('change', () => {
                    updateDelayLabel();
                    ipcRenderer.send('setting-changed', { key: 'lyricsHideDelay', value: Number(lyricsHideDelayEl.value) });
                });
            }
            document.getElementById('lanApiEnabled')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'lanApiEnabled', value: e.target.checked });
            });
            document.getElementById('lanApiPort')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'lanApiPort', value: e.target.value });
            });
            document.getElementById('appLanguage')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'appLanguage', value: e.target.value });
            });

            document.getElementById('cacheAudioEnabled')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'cacheAudioEnabled', value: e.target.checked });
            });

            document.getElementById('prefetchNextEnabled')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'prefetchNextEnabled', value: e.target.checked });
            });

            document.getElementById('cacheArtEnabled')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'cacheArtEnabled', value: e.target.checked });
            });

            document.getElementById('playedMarkEnabled')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'playedMarkEnabled', value: e.target.checked });
            });

            document.getElementById('cacheMaxMB')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'cacheMaxMB', value: e.target.value });
            });

            async function loadCacheSize() {
                try {
                    const bytes = await ipcRenderer.invoke('get-cache-size');
                    const el = document.getElementById('cacheSizeValue');
                    if (el && typeof bytes === 'number') {
                        el.textContent =
                            bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.round(bytes / 1024) + ' KB';
                    }
                } catch (error) {
                    console.error('Failed to load cache size:', error);
                }
            }

            const clearCacheBtn = document.getElementById('clearCacheBtn');
            if (clearCacheBtn) {
                clearCacheBtn.addEventListener('click', async () => {
                    clearCacheBtn.disabled = true;
                    const originalText = clearCacheBtn.textContent;
                    try {
                        await ipcRenderer.invoke('cache-clear-all');
                        const done = (window.__t && window.__t.cacheCleared) || 'Cache cleared';
                        clearCacheBtn.textContent = done;
                        setTimeout(() => { clearCacheBtn.textContent = originalText; }, 2000);
                    } finally {
                        clearCacheBtn.disabled = false;
                        loadCacheSize();
                    }
                });
            }

            // --- discord rpc customization ---
            document.getElementById('rpcHideTitles')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'rpcHideTitles', value: e.target.checked });
            });
            ['rpcDetailsTemplate', 'rpcStateTemplate', 'rpcIdleText', 'rpcCustomButtonLabel', 'rpcCustomButtonUrl'].forEach((id) => {
                document.getElementById(id)?.addEventListener('change', (e) => {
                    ipcRenderer.send('setting-changed', { key: id, value: e.target.value });
                });
            });

            // preset combos write the template string; "Custom…" reveals the manual input
            function setupTemplatePreset(selectId, inputId) {
                const sel = document.getElementById(selectId);
                const input = document.getElementById(inputId);
                const wrap = document.getElementById(inputId + 'Wrap');
                if (!sel || !input || !wrap) return;
                const current = String(input.value || '');
                const matched = Array.from(sel.options).find(
                    (o) => o.getAttribute('data-template') === current,
                );
                if (matched && matched.value !== 'custom') {
                    sel.value = matched.value;
                    wrap.style.display = 'none';
                } else {
                    sel.value = 'custom';
                    wrap.style.display = 'flex';
                }
                sel.addEventListener('change', () => {
                    const opt = sel.selectedOptions[0];
                    if (!opt || opt.value === 'custom') {
                        wrap.style.display = 'flex';
                        return;
                    }
                    wrap.style.display = 'none';
                    // the "default" preset stores an empty template -> engine falls back
                    const tpl = opt.getAttribute('data-template') || '';
                    input.value = tpl;
                    ipcRenderer.send('setting-changed', { key: inputId, value: tpl });
                });
            }
            setupTemplatePreset('rpcDetailsPreset', 'rpcDetailsTemplate');
            setupTemplatePreset('rpcStatePreset', 'rpcStateTemplate');
            document.getElementById('rpcProgressType')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'rpcProgressType', value: e.target.value });
            });
            document.getElementById('rpcImageType')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'rpcImageType', value: e.target.value });
            });
            document.getElementById('cacheApiTtl')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'cacheApiTtl', value: e.target.value });
            });

            // --- cache contents viewer ---
            function fmtCacheDate(ms) {
                const d = new Date(ms);
                const pz = (n) => String(n).padStart(2, '0');
                return pz(d.getDate()) + '.' + pz(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' + pz(d.getHours()) + ':' + pz(d.getMinutes());
            }
            document.getElementById('showCacheContentsBtn')?.addEventListener('click', async () => {
                const box = document.getElementById('cacheContentsBox');
                const btn = document.getElementById('showCacheContentsBtn');
                if (!box || !btn) return;
                if (box.style.display === 'block') {
                    box.style.display = 'none';
                    btn.textContent = tr('cacheContents', 'Show cache contents');
                    return;
                }
                box.textContent = '…';
                box.style.display = 'block';
                btn.textContent = tr('cacheContentsHide', 'Hide cache contents');
                try {
                    const data = await ipcRenderer.invoke('get-cache-contents');
                    if (!data) {
                        box.innerHTML = '<div>' + escapeHtml(tr('cacheContentsEmpty', 'Cache is empty so far')) + '</div>';
                        return;
                    }
                    const fmtMB = data.bytes >= 1048576 ? (data.bytes / 1048576).toFixed(1) + ' MB' : Math.round(data.bytes / 1024) + ' KB';
                    let html =
                        '<div style="opacity:.7;margin-bottom:8px">mp3: <b>' + data.counts.audio + '</b> · hls: <b>' +
                        data.counts.hls + '</b> · art: <b>' + data.counts.art + '</b> · pages: <b>' + data.counts.api +
                        '</b> · ' + escapeHtml(tr('cacheSize', 'Used')) + ': <b>' + fmtMB + '</b></div>';
                    if (!data.entries.length) {
                        html += '<div>' + escapeHtml(tr('cacheContentsEmpty', 'Cache is empty so far')) + '</div>';
                    } else {
                        ['mp3', 'hls'].forEach((kind) => {
                            const list = data.entries.filter((e) => e.kind === kind);
                            if (!list.length) return;
                            html += '<div style="margin:10px 0 3px;opacity:.55;text-transform:uppercase;letter-spacing:.06em">' + kind + ' (' + list.length + ')</div>';
                            html += list
                                .map(
                                    (e) =>
                                        '<div style="display:flex;justify-content:space-between;gap:8px" title="' +
                                        escapeHtml(e.urn) + '"><span>' + escapeHtml(e.urn.replace('soundcloud:tracks:', '#')) +
                                        '</span><span style="opacity:.5">' + fmtCacheDate(e.savedAt) + '</span></div>',
                                )
                                .join('');
                        });
                    }
                    box.innerHTML = html;
                } catch (error) {
                    box.textContent = String(error);
                }
            });

            // --- settings resets ---
            ['resetCacheBtn', 'resetRpcBtn', 'resetScrollBtn'].forEach((id) => {
                document.getElementById(id)?.addEventListener('click', () => {
                    const section = id.replace('reset', '').replace('Btn', '').toLowerCase();
                    ipcRenderer.send('reset-settings-section', section);
                });
            });
            document.getElementById('resetAllBtn')?.addEventListener('click', () => {
                if (!window.confirm(tr('resetConfirm', 'Sure? Wipes ALL settings and relaunches the app'))) return;
                ipcRenderer.send('reset-all-settings');
            });

            // --- playlist export/import ---
            function escapeHtml(s) {
                return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            }
            function tr(key, fallback) {
                return (window.__t && window.__t[key]) || fallback;
            }
            function setPlaylistStatus(text, isError) {
                const el = document.getElementById('playlistStatus');
                if (el) {
                    el.textContent = text || '';
                    el.style.color = isError ? '#ff7a59' : '';
                }
            }
            async function runPlaylistAction(btnId, action, arg) {
                const btn = document.getElementById(btnId);
                if (!btn) return null;
                btn.disabled = true;
                try {
                    return await ipcRenderer.invoke(action, arg);
                } finally {
                    btn.disabled = false;
                }
            }

            document.getElementById('exportLikesBtn')?.addEventListener('click', async () => {
                setPlaylistStatus('…');
                const res = await runPlaylistAction('exportLikesBtn', 'export-likes');
                if (!res || res.canceled) { setPlaylistStatus(''); return; }
                if (res.ok) {
                    setPlaylistStatus(tr('exportDone', 'Saved') + ': ' + res.count + ' — ' + res.file);
                } else {
                    setPlaylistStatus(tr('exportFailed', 'Export failed') + (res.error ? ': ' + res.error : ''), true);
                }
            });

            document.getElementById('exportPlaylistsBtn')?.addEventListener('click', async () => {
                setPlaylistStatus('…');
                const res = await runPlaylistAction('exportPlaylistsBtn', 'export-playlists');
                if (!res || res.canceled) { setPlaylistStatus(''); return; }
                if (res.ok) {
                    setPlaylistStatus(tr('exportDone', 'Saved') + ': ' + res.playlists + ' / ' + res.count + ' — ' + res.file);
                } else {
                    setPlaylistStatus(tr('exportFailed', 'Export failed') + (res.error ? ': ' + res.error : ''), true);
                }
            });

            async function loadAccountPlaylists(silent) {
                const sel = document.getElementById('accountPlaylistSelector');
                if (!sel) return;
                sel.innerHTML = '<option value="">…</option>';
                try {
                    const res = await ipcRenderer.invoke('get-playlists');
                    if (!res || !res.ok) {
                        if (!silent) {
                            setPlaylistStatus(
                                tr('exportFailed', 'Export failed') + (res && res.error ? ': ' + res.error : ''),
                                true,
                            );
                        }
                        return;
                    }
                    if (!res.playlists.length) {
                        if (!silent) {
                            setPlaylistStatus(tr('playlistsEmpty', 'No playlists found on this account'), true);
                        }
                        return;
                    }
                    res.playlists.forEach((pl) => {
                        const o = document.createElement('option');
                        o.value = pl.id;
                        o.textContent = pl.title + ' (' + pl.trackCount + ')';
                        sel.appendChild(o);
                    });
                } catch (error) {
                    console.error('Failed to load playlists:', error);
                }
            }
            document.getElementById('refreshPlaylistsBtn')?.addEventListener('click', () => loadAccountPlaylists(false));

            document.getElementById('exportSelectedPlaylistBtn')?.addEventListener('click', async () => {
                const sel = document.getElementById('accountPlaylistSelector');
                const id = sel ? parseInt(sel.value, 10) : 0;
                if (!id) {
                    setPlaylistStatus(tr('exportSelectedPlaylist', 'Export selected playlist') + '…', true);
                    return;
                }
                setPlaylistStatus('…');
                const res = await runPlaylistAction('exportSelectedPlaylistBtn', 'export-playlist', id);
                if (!res || res.canceled) { setPlaylistStatus(''); return; }
                if (res.ok) {
                    setPlaylistStatus(tr('exportDone', 'Saved') + ': ' + res.title + ' (' + res.count + ') — ' + res.file);
                } else {
                    setPlaylistStatus(tr('exportFailed', 'Export failed') + (res.error ? ': ' + res.error : ''), true);
                }
            });

            document.getElementById('previewImportBtn')?.addEventListener('click', async () => {
                setPlaylistStatus('…');
                const res = await runPlaylistAction('previewImportBtn', 'import-preview');
                if (!res || res.canceled) { setPlaylistStatus(''); return; }
                const box = document.getElementById('playlistPreview');
                if (!box) return;
                if (!res.ok) {
                    setPlaylistStatus(tr('importFailed', 'Import failed') + (res.error ? ': ' + res.error : ''), true);
                    box.style.display = 'none';
                    return;
                }
                const lines = (res.sample || []).map((t, i) => (i + 1) + '. ' + escapeHtml(t.author) + ' — ' + escapeHtml(t.title));
                if (res.count > (res.sample || []).length) {
                    lines.push('… +' + (res.count - (res.sample || []).length));
                }
                box.innerHTML = lines.join('<br>');
                box.style.display = 'block';
                setPlaylistStatus(res.count + ' ' + tr('previewImport', 'tracks'));
            });

            document.getElementById('importPlaylistBtn')?.addEventListener('click', async () => {
                const name = document.getElementById('playlistName')?.value || '';
                setPlaylistStatus('…');
                const res = await runPlaylistAction('importPlaylistBtn', 'import-playlist', name);
                const btn = document.getElementById('importPlaylistBtn');
                if (btn) btn.textContent = tr('importPlaylist', 'Import as playlist');
                if (!res || res.canceled) { setPlaylistStatus(''); return; }
                if (res.ok) {
                    setPlaylistStatus(tr('importDone', 'Playlist created') + ': ' + res.count + (res.url ? ' — ' + res.url : ''));
                } else {
                    setPlaylistStatus(tr('importFailed', 'Import failed') + (res.error ? ': ' + res.error : ''), true);
                }
            });

            ipcRenderer.on('playlist-import-progress', (_, p) => {
                const btn = document.getElementById('importPlaylistBtn');
                if (btn && p && typeof p.done === 'number') {
                    btn.textContent = p.done + ' / ' + p.total;
                }
            });

            document.getElementById('lastFmEnabled')?.addEventListener('change', (e) => {
                const isEnabled = e.target.checked;
                document.getElementById('lastFmFields').style.display = isEnabled ? 'block' : 'none';
                ipcRenderer.send('setting-changed', { key: 'lastFmEnabled', value: isEnabled });
            });

            document.getElementById('lastFmApiKey')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'lastFmApiKey', value: e.target.value });
            });

            document.getElementById('lastFmSecret')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'lastFmSecret', value: e.target.value });
            });

            document.getElementById('createLastFmApiKey')?.addEventListener('click', (e) => {
                e.preventDefault();
                shell.openExternal('https://www.last.fm/api/account/create');
            });

            document.getElementById('webhookEnabled')?.addEventListener('change', (e) => {
                const isEnabled = e.target.checked;
                document.getElementById('webhookFields').style.display = isEnabled ? 'block' : 'none';
                document.getElementById('webhookFields2').style.display = isEnabled ? 'block' : 'none';
                ipcRenderer.send('setting-changed', { key: 'webhookEnabled', value: isEnabled });
            });

            document.getElementById('webhookUrl')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'webhookUrl', value: e.target.value });
            });

            document.getElementById('webhookTriggerPercentage')?.addEventListener('input', (e) => {
                let value = parseInt(e.target.value);
                if (value < 0) value = 0;
                if (value > 100) value = 100;
                if (isNaN(value)) value = 50;
                
                e.target.value = value;
                ipcRenderer.send('setting-changed', { key: 'webhookTriggerPercentage', value: value });
            });

            document.getElementById('webhookExampleToggle')?.addEventListener('click', (e) => {
                const toggle = e.currentTarget;
                const content = document.getElementById('webhookExampleContent');
                const isExpanded = content.style.display === 'block';
                
                if (isExpanded) {
                    content.style.display = 'none';
                    toggle.classList.remove('expanded');
                } else {
                    content.style.display = 'block';
                    toggle.classList.add('expanded');
                }
            });

            document.getElementById('darkMode')?.addEventListener('change', (e) => {
                const isDark = e.target.checked;
                ipcRenderer.send('setting-changed', { key: 'theme', value: isDark ? 'dark' : 'light' });
                document.documentElement.classList.toggle('theme-light', !isDark);
                document.documentElement.classList.toggle('theme-dark', isDark);
            });

            document.getElementById('minimizeToTray')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'minimizeToTray', value: e.target.checked });
            });

            document.getElementById('navigationControlsEnabled')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'navigationControlsEnabled', value: e.target.checked });
            });

            document.getElementById('uiScale')?.addEventListener('input', (e) => {
                const value = parseFloat(e.target.value);
                document.getElementById('uiScaleValue').textContent = Math.round(value * 100) + '%';
                ipcRenderer.send('setting-changed', { key: 'uiScale', value: value });
            });

            document.getElementById('trackParserEnabled')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'trackParserEnabled', value: e.target.checked });
            });

            document.getElementById('autoUpdaterEnabled')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'autoUpdaterEnabled', value: e.target.checked });
            });

            document.getElementById('richPresencePreviewEnabled')?.addEventListener('change', (e) => {
                const isEnabled = e.target.checked;
                const container = document.getElementById('presencePreviewContainer');
                if (container) {
                    container.style.display = isEnabled ? 'block' : 'none';
                }
                ipcRenderer.send('setting-changed', { key: 'richPresencePreviewEnabled', value: isEnabled });
            });

            document.getElementById('displayWhenIdling')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'displayWhenIdling', value: e.target.checked });
            });

            document.getElementById('displaySCSmallIcon')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'displaySCSmallIcon', value: e.target.checked });
            });

            document.getElementById('adBlocker')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'adBlocker', value: e.target.checked });
            });

            document.getElementById('discordRichPresence')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'discordRichPresence', value: e.target.checked });
            });

            document.getElementById('displayButtons')?.addEventListener('change', (e) => {
                ipcRenderer.send('setting-changed', { key: 'displayButtons', value: e.target.checked });
            });

            document.getElementById('useArtistInStatusLineToggle')?.addEventListener('change', (e) => {
                const useState = e.target.checked;
                ipcRenderer.send('setting-changed', { key: 'statusDisplayType', value: useState ? 1 : 0 });
            });

            document.getElementById('applyChanges')?.addEventListener('click', () => {
                ipcRenderer.send('apply-changes');
            });

            // rich presence preview logic
            let currentTrack = null;
            let progressInterval = null;

            function parseTimeToMs(time) {
                if (!time) return 0;
                const isNegative = time.trim().startsWith('-');
                const raw = isNegative ? time.trim().slice(1) : time.trim();
                const parts = raw.split(':').map(p => Number(p));
                let seconds = 0;
                for (const part of parts) {
                    seconds = seconds * 60 + (isNaN(part) ? 0 : part);
                }
                const ms = seconds * 1000;
                return isNegative ? -ms : ms;
            }

            function formatTime(ms) {
                const totalSeconds = Math.floor(ms / 1000);
                const minutes = Math.floor(totalSeconds / 60);
                const seconds = totalSeconds % 60;
                return \`\${minutes}:\${seconds.toString().padStart(2, '0')}\`;
            }

            function safeText(value, fallback) {
                return typeof value === 'string' && value.trim() ? value : fallback;
            }

            function safeRemoteUrl(value) {
                if (typeof value !== 'string' || !value.trim()) return '';
                try {
                    const parsed = new URL(value);
                    return parsed.protocol === 'https:' ? parsed.href : '';
                } catch {
                    return '';
                }
            }

            function createTextElement(className, text) {
                const el = document.createElement('div');
                el.className = className;
                el.textContent = text;
                return el;
            }

            function createPlayingPreview(trackInfo, options) {
                const fragment = document.createDocumentFragment();
                fragment.appendChild(createTextElement('activity-header-preview', 'Listening to SoundCloud'));

                // exact strings Discord will show (sent by main via rpcPreview)
                const p = trackInfo.rpcPreview && trackInfo.rpcPreview.playing ? trackInfo.rpcPreview : null;

                const row = document.createElement('div');
                if (options.inlineRow) {
                    row.style.display = 'flex';
                    row.style.alignItems = 'flex-start';
                    row.style.gap = '12px';
                } else {
                    row.className = 'activity-row-preview';
                }

                const imageWrap = document.createElement('div');
                imageWrap.className = 'activity-image-preview';
                let artworkUrl = safeRemoteUrl(trackInfo.artwork).replace('50x50.', '300x300.');
                if (p) {
                    if (p.largeImageKey && p.largeImageKey.startsWith('https://')) {
                        artworkUrl = p.largeImageKey;
                    } else if (p.largeImageKey === 'soundcloud-logo') {
                        artworkUrl = 'https://cdn.discordapp.com/app-assets/1090770350251458592/1090771481627197580.png?size=160';
                    } else {
                        artworkUrl = ''; // image mode "none"
                    }
                }
                if (artworkUrl) {
                    const img = document.createElement('img');
                    img.src = artworkUrl;
                    img.alt = 'Track artwork';
                    img.addEventListener('error', () => {
                        img.style.display = 'none';
                    });
                    imageWrap.appendChild(img);
                }

                if (options.displaySCSmallIcon) {
                    const smallIcon = document.createElement('div');
                    smallIcon.className = 'small-icon-preview';
                    const icon = document.createElement('img');
                    icon.src = 'https://cdn.discordapp.com/app-assets/1090770350251458592/1090771481627197580.png?size=160';
                    icon.alt = 'SoundCloud';
                    icon.style.width = '16px';
                    icon.style.height = '16px';
                    icon.style.borderRadius = '50%';
                    smallIcon.appendChild(icon);
                    imageWrap.appendChild(smallIcon);
                }

                const details = document.createElement('div');
                details.className = 'activity-details-preview';
                details.appendChild(
                    createTextElement('activity-name-preview', p ? p.details : safeText(trackInfo.title, 'Unknown Track')),
                );
                details.appendChild(
                    createTextElement(
                        'activity-details-text-preview',
                        p ? p.state : 'by ' + safeText(trackInfo.author, 'Unknown Artist'),
                    ),
                );

                const progressContainer = document.createElement('div');
                progressContainer.className = 'progress-bar-container-preview';
                const progressBar = document.createElement('div');
                progressBar.className = 'progress-bar-preview';
                const progressFill = document.createElement('div');
                progressFill.className = 'progress-bar-fill-preview';
                progressFill.id = 'progressFillPreview';
                progressBar.appendChild(progressFill);
                progressContainer.appendChild(progressBar);

                const timeDisplay = document.createElement('div');
                timeDisplay.className = 'time-display-preview';
                const currentTime = document.createElement('span');
                currentTime.id = 'currentTimePreview';
                currentTime.textContent = safeText(trackInfo.elapsed, '0:00');
                const totalTime = document.createElement('span');
                totalTime.id = 'totalTimePreview';
                totalTime.textContent = safeText(trackInfo.duration, '0:00');
                timeDisplay.appendChild(currentTime);
                timeDisplay.appendChild(totalTime);
                progressContainer.appendChild(timeDisplay);
                // progress hidden in discord when progressType != 'bar'
                if (!p || p.progressType === 'bar') {
                    details.appendChild(progressContainer);
                }

                const trackUrl = safeRemoteUrl(trackInfo.url);
                if (options.displayButtons && trackUrl) {
                    const buttons = document.createElement('div');
                    buttons.className = 'activity-buttons-preview';
                    const previewButtons = p && Array.isArray(p.buttons) && p.buttons.length ? p.buttons : null;
                    (previewButtons || [{ label: 'Listen on SoundCloud', url: trackUrl }]).forEach((b) => {
                        const button = document.createElement('button');
                        button.className = 'activity-button-preview';
                        button.textContent = b.label || 'Open';
                        const href = safeRemoteUrl(b.url || '') || trackUrl;
                        button.addEventListener('click', () => shell.openExternal(href));
                        buttons.appendChild(button);
                    });
                    details.appendChild(buttons);
                }

                row.appendChild(imageWrap);
                row.appendChild(details);
                fragment.appendChild(row);
                return fragment;
            }

            function createPausedPreview(options) {
                const fragment = document.createDocumentFragment();
                fragment.appendChild(createTextElement('activity-header-preview', 'Using SoundCloud'));

                const row = document.createElement('div');
                if (options.inlineRow) {
                    row.style.display = 'flex';
                    row.style.alignItems = 'flex-start';
                    row.style.gap = '12px';
                } else {
                    row.className = 'activity-row-preview';
                }

                const imageWrap = document.createElement('div');
                imageWrap.className = 'activity-image-preview';
                const details = document.createElement('div');
                details.className = 'activity-details-preview';
                const idleLabel =
                    options.idleLabel ||
                    (window.__t && window.__t.paused) ||
                    'Paused';
                details.appendChild(createTextElement('activity-details-text-preview', idleLabel));
                row.appendChild(imageWrap);
                row.appendChild(details);
                fragment.appendChild(row);
                return fragment;
            }

            function updatePreview(trackInfo) {
                currentTrack = trackInfo;
                const activitySection = document.getElementById('activitySectionPreview');
                const noActivity = document.getElementById('noActivityPreview');

                const displayWhenIdling = document.getElementById('displayWhenIdling')?.checked || false;
                const displaySCSmallIcon = document.getElementById('displaySCSmallIcon')?.checked || false;
                const displayButtons = document.getElementById('displayButtons')?.checked || false;

                if (!trackInfo || (!trackInfo.isPlaying && !displayWhenIdling)) {
                    if (noActivity) noActivity.style.display = 'block';
                    const existingContent = activitySection?.querySelector('.activity-content-preview');
                    if (existingContent) existingContent.remove();
                    clearInterval(progressInterval);
                    return;
                }

                if (noActivity) noActivity.style.display = 'none';

                const existingContent = activitySection?.querySelector('.activity-content-preview');
                if (existingContent) existingContent.remove();

                const activityContent = document.createElement('div');
                activityContent.className = 'activity-content-preview';

                if (trackInfo.isPlaying) {
                    activityContent.appendChild(createPlayingPreview(trackInfo, {
                        displaySCSmallIcon,
                        displayButtons,
                        inlineRow: true,
                    }));
                    startProgressUpdate(trackInfo);
                } else if (displayWhenIdling) {
                    activityContent.appendChild(
                        createPausedPreview({
                            inlineRow: false,
                            idleLabel:
                                trackInfo &&
                                trackInfo.rpcPreview &&
                                trackInfo.rpcPreview.playing === false
                                    ? trackInfo.rpcPreview.idleLabel
                                    : undefined,
                        }),
                    );
                }

                if (activitySection) activitySection.appendChild(activityContent);
            }

            function startProgressUpdate(trackInfo) {
                clearInterval(progressInterval);
                
                if (!trackInfo.isPlaying || !trackInfo.elapsed || !trackInfo.duration) return;

                const startTime = Date.now();
                const elapsedMs = parseTimeToMs(trackInfo.elapsed);
                const totalMs = parseTimeToMs(trackInfo.duration);

                function updateProgress() {
                    const now = Date.now();
                    const currentElapsed = elapsedMs + (now - startTime);
                    const progress = Math.min((currentElapsed / totalMs) * 100, 100);

                    const progressFill = document.getElementById('progressFillPreview');
                    const currentTimeEl = document.getElementById('currentTimePreview');

                    if (progressFill) progressFill.style.width = \`\${progress}%\`;
                    if (currentTimeEl) currentTimeEl.textContent = formatTime(currentElapsed);

                    if (progress >= 100) clearInterval(progressInterval);
                }

                updateProgress();
                progressInterval = setInterval(updateProgress, 1000);
            }

            // external event triggers
            ipcRenderer.on('presence-preview-update', (_, trackInfo) => {
                updatePreview(trackInfo);
            });

            ipcRenderer.on('theme-changed', (_, isDark) => {
                const dm = document.getElementById('darkMode');
                if (dm) dm.checked = isDark;
                document.documentElement.classList.toggle('theme-light', !isDark);
            });

            ipcRenderer.on('update-translations', () => {
                ipcRenderer.invoke('get-translations').then((translations) => {
                    window.__t = translations; // dynamic strings read the current locale from here
                    document.querySelectorAll('[data-i18n]').forEach(element => {
                        const key = element.getAttribute('data-i18n');
                        if (key && translations[key]) {
                            if (element.tagName === 'H2' && element.querySelector('svg')) {
                                const svg = element.querySelector('svg');
                                element.textContent = translations[key];
                                if (svg) element.appendChild(svg);
                            } else {
                                element.textContent = translations[key];
                            }
                        }
                    });

                    document.querySelectorAll('[data-i18n-placeholder]').forEach(element => {
                        const key = element.getAttribute('data-i18n-placeholder');
                        if (key && translations[key]) {
                            element.setAttribute('placeholder', translations[key]);
                        }
                    });

                    document.querySelectorAll('[data-i18n-title]').forEach(element => {
                        const key = element.getAttribute('data-i18n-title');
                        if (key && translations[key]) {
                            element.setAttribute('title', translations[key]);
                        }
                    });
                });
            });
        `;
    }

    private show(): void {
        const wasCreated = this.view === null;
        const view = this.createView();
        this.isVisible = true;
        this.updateBounds();
        const applyShowState = () => {
            view.webContents.executeJavaScript(`
                // force reflow to ensure animation works
                document.body.style.opacity;
                document.body.classList.add('visible');
            `);
            // trigger translation updates when panel is shown
            view.webContents.send('update-translations');
            const isDark = this.store.get('theme', 'dark') === 'dark';
            view.webContents.send('theme-changed', isDark);
        };

        if (wasCreated) {
            view.webContents.once('did-finish-load', applyShowState);
        } else {
            applyShowState();
        }
    }

    private hide(): void {
        if (!this.view) return;
        this.view.webContents.executeJavaScript(`
            document.body.classList.remove('visible');
            setTimeout(() => {
                window.postMessage('hidePanel', '*');
            }, 300);
        `);
    }

    public setThemeColors(colors: ThemeColors | null): void {
        if (!this.view) return;
        if (!colors) {
            // reset to default theme colors
            this.view.webContents.executeJavaScript(`
                document.documentElement.style.removeProperty('--bg-primary');
                document.documentElement.style.removeProperty('--bg-secondary');
                document.documentElement.style.removeProperty('--text-primary');
                document.documentElement.style.removeProperty('--accent');
            `);
            return;
        }

        // apply custom theme colors
        this.view.webContents
            .executeJavaScript(
                `
            document.documentElement.style.setProperty('--bg-primary', '${colors.surface || colors.background}');
            document.documentElement.style.setProperty('--bg-secondary', '${colors.background}');
            document.documentElement.style.setProperty('--text-primary', '${colors.text}');
            document.documentElement.style.setProperty('--accent', '${colors.accent || colors.primary}');
        `,
            )
            .catch(console.error);
    }

    public getView(): BrowserView | null {
        return this.view;
    }

    /** Rebuilds the settings HTML in place (after bulk setting changes like resets). */
    public reloadContent(): void {
        if (this.useMacOptimizations) {
            // macOS lifecycle tears the panel down on hide anyway
            this.teardownView();
            return;
        }
        if (!this.view) return;
        this.view.webContents.loadURL(`data:text/html,${encodeURIComponent(this.getHtml())}`);
    }

    public updateTranslations(translationService: TranslationService): void {
        this.translationService = translationService;
        if (!this.view) return;
        this.view.webContents.send('update-translations');
    }
}
