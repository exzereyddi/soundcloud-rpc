import {
    app,
    BrowserWindow,
    Menu,
    ipcMain,
    BrowserView,
    Tray,
    nativeImage,
    shell,
    dialog,
    components,
    type IpcMainEvent,
    type IpcMainInvokeEvent,
} from 'electron';
import { ElectronBlocker, fullLists } from '@ghostery/adblocker-electron';
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, copyFileSync } from 'fs';
import { setupDarwinMenu } from './macos/menu';
import { NotificationManager } from './notifications/notificationManager';
import { SettingsManager } from './settings/settingsManager';
import { ProxyService } from './services/proxyService';
import { PresenceService } from './services/presenceService';
import { LastFmService } from './services/lastFmService';
import { TranslationService } from './services/translationService';
import { ThumbarService } from './services/thumbarService';
import { WebhookService } from './services/webhookService';
import { ThemeService } from './services/themeService';
import { ShortcutService } from './services/shortcutService';
import { PluginService } from './services/pluginService';
import { audioMonitorScript } from './services/audioMonitorService';
import { showHomepageConfirmDialog, updateDialogBounds } from './settings/confirmPopup';
import { CacheService, trackPermalinkPath } from './services/cacheService';
import { PrefetchService } from './services/prefetchService';
import { LanServerService } from './services/lanServerService';
import { LyricsWindowManager } from './lyrics/lyricsWindowManager';
import * as enTranslations from './i18n/en.json';
import type { TrackInfo } from './types';
import { validateTrackUpdatePayload } from './validation';
import path = require('path');
import { platform } from 'os';

const Store = require('electron-store');
const { autoUpdater } = require('electron-updater');
const windowStateManager = require('electron-window-state');

// Writing logs into a dead stdout pipe (e.g. the parent console closed) must
// never crash the app with "EPIPE: broken pipe, write" dialogs.
for (const stream of [process.stdout, process.stderr]) {
    stream?.on('error', (err: NodeJS.ErrnoException) => {
        if (err?.code && err.code !== 'EPIPE') throw err;
    });
}

// Last-resort crash forensics: uncaught errors get written next to the user data.
function logFatal(kind: string, err: unknown) {
    try {
        appendFileSync(
            path.join(app.getPath('userData'), 'crash.log'),
            `[${new Date().toISOString()}] ${kind}: ${String((err as Error)?.stack ?? err)}\n`,
        );
    } catch {}
}
process.on('uncaughtException', (err) => logFatal('uncaughtException', err));
process.on('unhandledRejection', (reason) => logFatal('unhandledRejection', reason));

// === Portable mode: keep every bit of app data next to the executable ===
// 1) electron-builder's portable stub sets PORTABLE_EXECUTABLE_DIR
// 2) an unpacked build can drop a "PORTABLE.DATA" marker next to the exe;
//    the marker can contain a relative path to the Data folder (e.g. "..\Data")
const isPortable =
    !!process.env.PORTABLE_EXECUTABLE_DIR ||
    (() => {
        try {
            if (!app.isPackaged) return false;
            return existsSync(path.join(path.dirname(app.getPath('exe')), 'PORTABLE.DATA'));
        } catch {
            return false;
        }
    })();
if (isPortable) {
    let portableDataDir: string;
    if (process.env.PORTABLE_EXECUTABLE_DIR) {
        portableDataDir = path.join(process.env.PORTABLE_EXECUTABLE_DIR as string, 'Data');
    } else {
        const exeDir = path.dirname(app.getPath('exe'));
        const marker = path.join(exeDir, 'PORTABLE.DATA');
        let raw = '';
        try {
            raw = readFileSync(marker, 'utf-8').trim();
        } catch {
            raw = '';
        }
        portableDataDir = raw ? path.resolve(exeDir, raw) : path.join(exeDir, 'Data');
    }
    try {
        mkdirSync(portableDataDir, { recursive: true });
    } catch (error) {
        console.error('Failed to create portable data dir:', error);
    }
    app.setPath('userData', portableDataDir);
    app.setPath('cache', path.join(portableDataDir, 'Cache'));
}

export const RESOURCES_PATH = app.isPackaged
    ? path.join(process.resourcesPath, 'assets')
    : path.join(__dirname, '../assets');

// Store configuration
const store = new Store({
    defaults: {
        adBlocker: false,
        proxyEnabled: false,
        proxyHost: '',
        proxyPort: '',
        proxyData: { user: '', password: '' },
        lastFmEnabled: false,
        lastFmApiKey: '',
        lastFmSecret: '',
        lastFmSessionKey: '',
        webhookEnabled: false,
        webhookUrl: '',
        webhookTriggerPercentage: 50,
        displayWhenIdling: false,
        displaySCSmallIcon: false,
        discordRichPresence: true,
        displayButtons: false,
        statusDisplayType: 1,
        theme: 'dark',
        minimizeToTray: false,
        navigationControlsEnabled: false,
        trackParserEnabled: true,
        richPresencePreviewEnabled: false,
        autoUpdaterEnabled: true,
        hidePromotions: true,
        hideEventsNearYou: true,
        hideArtistUpsells: true,
        accounts: [{ id: 'default', name: 'Main Account' }],
        currentAccountId: 'default',
    },
    clearInvalidConfig: true,
    encryptionKey: 'soundcloud-rpc-config',
});

let isDarkTheme = store.get('theme') !== 'light';

// Global variables
let mainWindow: BrowserWindow;
let notificationManager: NotificationManager;
let settingsManager: SettingsManager;
let proxyService: ProxyService;
let presenceService: PresenceService;
let lastFmService: LastFmService;
let webhookService: WebhookService;
let cacheService: CacheService;
let prefetchService: PrefetchService;
let lanServer: LanServerService;
let translationService: TranslationService;
let thumbarService: ThumbarService;
let themeService: ThemeService;
let shortcutService: ShortcutService;
let pluginService: PluginService;
let lyricsWindowManager: LyricsWindowManager;
let tray: Tray | null = null;
let isQuitting = false;
let memoryPressureHandlerRegistered = false;
const devMode = process.argv.includes('--dev');
const isMac = process.platform === 'darwin';
const globalUserAgent = isMac
    ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const globalPlatformHint = isMac ? '"macOS"' : '"Windows"';

app.userAgentFallback = globalUserAgent;

function applyMacMemoryOptimizations(): void {
    if (!isMac) return;

    const existingDisableFeatures = app.commandLine.getSwitchValue('disable-features');
    const features = new Set(
        existingDisableFeatures
            .split(',')
            .map((feature) => feature.trim())
            .filter(Boolean),
    );
    features.add('BackForwardCache');

    app.commandLine.appendSwitch('disable-features', Array.from(features).join(','));
    app.commandLine.appendSwitch('renderer-process-limit', '1');
    app.commandLine.appendSwitch('disk-cache-size', '1');
    app.commandLine.appendSwitch('media-cache-size', '1');
    app.commandLine.appendSwitch('enable-low-end-device-mode');
}

applyMacMemoryOptimizations();
// header height for header BrowserView
const HEADER_HEIGHT = 32;
// macOS check
const isMas = process.mas === true;

// add missing property to app
declare global {
    namespace NodeJS {
        interface Global {
            app: any;
        }
    }
}

// multiple startup check
if (!isMas) {
    const gotTheLock = app.requestSingleInstanceLock();
    if (!gotTheLock) {
        app.quit();
        process.exit(0);
    }
}

// extend app w custom property
Object.defineProperty(app, 'isQuitting', {
    value: false,
    writable: true,
    configurable: true,
});

// display settings
let displayWhenIdling = store.get('displayWhenIdling') as boolean;
let displaySCSmallIcon = store.get('displaySCSmallIcon') as boolean;

// Update handling
function setupUpdater() {
    if (isPortable) {
        console.log('Portable build detected, auto-updater disabled');
        return;
    }

    if (!store.get('autoUpdaterEnabled', true)) {
        console.log('Auto-updater disabled by user setting');
        return;
    }

    // updater only works from the appimage on linux
    if (process.platform === 'linux' && !process.env.APPIMAGE) {
        console.log('Not running from AppImage, skipping auto-updater');
        return;
    }

    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;

    autoUpdater.on('update-available', () => {
        queueToastNotification('Update Available');
    });

    autoUpdater.on('update-downloaded', () => {
        queueToastNotification('Update Completed');
    });

    // no error listener => EventEmitter would throw on the 'error' event
    autoUpdater.on('error', (error: Error) => {
        // --dir/dev builds have no app-update.yml: expected, don't spam the log
        if (String(error?.message ?? '').includes('app-update.yml')) return;
        console.warn('Auto-updater check failed (non-fatal):', error?.message ?? error);
    });

    // --dir/dev builds have no app-update.yml: the check rejects, swallow it quietly
    Promise.resolve(autoUpdater.checkForUpdates()).catch(() => undefined);
}

// appimages don't install a desktop file, so wayland compositors can't match the window
// to an icon and you get the generic cog. write one to ~/.local/share on first run
function installDesktopFile() {
    if (process.platform !== 'linux' || !process.env.APPIMAGE) return;

    try {
        const dataHome = process.env.XDG_DATA_HOME || path.join(app.getPath('home'), '.local', 'share');
        const desktopFilePath = path.join(dataHome, 'applications', 'soundcloud-rpc.desktop');
        const iconFilePath = path.join(dataHome, 'icons', 'hicolor', '1024x1024', 'apps', 'soundcloud-rpc.png');

        if (!existsSync(iconFilePath)) {
            mkdirSync(path.dirname(iconFilePath), { recursive: true });
            copyFileSync(path.join(RESOURCES_PATH, 'icons', 'soundcloud.png'), iconFilePath);
        }

        const entry = [
            '[Desktop Entry]',
            'Name=SoundCloud',
            'Comment=SoundCloud client with Discord Rich Presence',
            `Exec="${process.env.APPIMAGE}" %U`,
            'Icon=soundcloud-rpc',
            'Type=Application',
            'Categories=AudioVideo;Audio;Music;',
            'StartupWMClass=soundcloud-rpc',
            'Terminal=false',
            '',
        ].join('\n');

        // rewrite if missing or the appimage moved
        const existing = existsSync(desktopFilePath) ? readFileSync(desktopFilePath, 'utf8') : '';
        if (existing !== entry) {
            mkdirSync(path.dirname(desktopFilePath), { recursive: true });
            writeFileSync(desktopFilePath, entry);
            console.log(`Desktop file written to ${desktopFilePath}`);
        }
    } catch (error) {
        console.error('Failed to write desktop file:', error);
    }
}

// tray setup
// Accept-Language follows the manually selected app language
function acceptLanguageHeader(): string {
    switch (String(store.get('appLanguage', 'en'))) {
        case 'ru':
            return 'ru-RU,ru;q=0.9';
        case 'es':
            return 'es-ES,es;q=0.9';
        case 'pt-BR':
            return 'pt-BR,pt;q=0.9';
        default:
            return 'en-US,en;q=0.9';
    }
}

function setupTray() {
    if (tray) {
        tray.destroy();
        tray = null;
    }

    // create tray icon
    const iconPath = path.join(
        RESOURCES_PATH,
        'icons',
        process.platform === 'win32' ? 'soundcloud-win.ico' : 'soundcloud.png',
    );
    const icon = nativeImage.createFromPath(iconPath);

    // resize icon
    const trayIcon = icon.resize({ width: 16, height: 16 });

    tray = new Tray(trayIcon);
    tray.setToolTip('SoundCloud RPC');

    const t = (key: 'trayOpen' | 'traySettings' | 'trayQuit', fallback: string) =>
        translationService ? translationService.translate(key) : fallback;

    // create tray menu
    const contextMenu = Menu.buildFromTemplate([
        {
            label: t('trayOpen', 'Open SoundCloud'),
            click: () => {
                if (mainWindow) {
                    if (!mainWindow.isVisible()) mainWindow.show();
                    if (mainWindow.isMinimized()) mainWindow.restore();
                    mainWindow.focus();
                }
            },
        },
        {
            label: t('traySettings', 'Settings'),
            click: () => {
                if (settingsManager) {
                    settingsManager.toggle();
                }
            },
        },
        { type: 'separator' },
        {
            label: t('trayQuit', 'Quit'),
            click: () => {
                app.quit();
            },
        },
    ]);

    tray.setContextMenu(contextMenu);

    // prevent rendering engine deadlocks when waking hidden/minimized windows from tray
    tray.on('click', () => {
        if (mainWindow) {
            const isMinimized = mainWindow.isMinimized();
            const isVisible = mainWindow.isVisible();

            if (isMinimized) {
                mainWindow.restore();
            }

            if (!isVisible) {
                mainWindow.show();
            }

            mainWindow.focus();

            adjustContentViews();
        }
    });
}

// update language when retrieved from web page
async function getLanguage() {
    if (!contentView) return;

    // Language is always manual. Default: English.
    if (!store.has('appLanguage')) {
        store.set('appLanguage', 'en');
    }
    translationService.setLanguage(String(store.get('appLanguage', 'en')) as any);
}

/**
 * Applies the selected language to every piece of app chrome — not just the
 * settings panel: header tooltips, tray menu, thumbar buttons, Discord idle
 * status. The LAN widget and offline page translate themselves on render.
 */
function applyLanguageToUi(lang: string) {
    translationService.setLanguage(lang as any);
    settingsManager?.updateTranslations(translationService);
    if (headerView && headerView.webContents) {
        headerView.webContents.send('update-translations');
    }
    if (tray) {
        setupTray();
    }
    if (thumbarService && contentView) {
        thumbarService.updateThumbarButtons(mainWindow, lastTrackInfo.isPlaying, lastTrackInfo.isLiked, contentView);
    }
    // idle/current presence strings are rebuilt on the next push
    presenceService?.updatePresence(lastTrackInfo as any);
}

// browser window config
function createBrowserWindow(windowState: any): BrowserWindow {
    const window = new BrowserWindow({
        width: windowState.width,
        height: windowState.height,
        x: windowState.x,
        y: windowState.y,
        title: 'SoundCloud',
        icon: path.join(RESOURCES_PATH, 'icons', 'soundcloud.png'),
        frame: process.platform === 'darwin',
        titleBarStyle: process.platform === 'darwin' ? 'hidden' : undefined,
        trafficLightPosition: process.platform === 'darwin' ? { x: 10, y: 10 } : undefined,
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
            javascript: true,
            images: true,
            plugins: true,
            experimentalFeatures: false,
            devTools: devMode,
            backgroundThrottling: false,
            ...(isMac ? { spellcheck: false } : {}),
        },
        backgroundColor: isDarkTheme ? '#121212' : '#ffffff',
    });

    window.webContents.setUserAgent(globalUserAgent);

    const session = window.webContents.session;
    session.webRequest.onBeforeSendHeaders((details, callback) => {
        // bypass header tampering for google &&& apple &&& cobalt endpoints
        if (
            details.url.includes('google') ||
            details.url.includes('icloud') ||
            details.url.includes('apple') ||
            details.url.includes('cobalt')
        ) {
            callback({ requestHeaders: details.requestHeaders });
            return;
        }

        // remember the API auth header for playlist export/import
        const scAuth = details.requestHeaders['Authorization'] ?? details.requestHeaders['authorization'];
        if (scAuth && details.url.startsWith('https://api-v2.soundcloud.com/')) {
            cacheService?.noteAuthToken(scAuth);
        }

        const headers = {
            ...details.requestHeaders,
            'Accept-Language': acceptLanguageHeader(),
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
            'sec-ch-ua': '"Not_A Brand";v="8", "Chromium";v="120", "Google Chrome";v="120"',
            'sec-ch-ua-mobile': '?0',
            'sec-ch-ua-platform': globalPlatformHint, // dynamically set platform hint based on OS
            'Upgrade-Insecure-Requests': '1',
            'User-Agent': globalUserAgent, // ensure all requests use same user agent
            'Sec-Fetch-Site': 'none',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-User': '?1',
            'Sec-Fetch-Dest': 'document',
        };
        callback({ requestHeaders: headers });
    });

    return window;
}

// Track info polling
let lastTrackInfo: TrackInfo = {
    title: '',
    author: '',
    artwork: '',
    elapsed: '',
    duration: '',
    isPlaying: false,
    isLiked: false,
    url: '',
};

function isTrustedSoundCloudSender(event: IpcMainEvent): boolean {
    if (!contentView || event.sender.id !== contentView.webContents.id) return false;

    const frameUrl = event.senderFrame?.url || event.sender.getURL();
    try {
        const url = new URL(frameUrl);
        return (
            url.protocol === 'https:' && (url.hostname === 'soundcloud.com' || url.hostname.endsWith('.soundcloud.com'))
        );
    } catch {
        return false;
    }
}

// defer bounds adjustments if window frame cannot process rendering dimensions
function adjustContentViews() {
    if (!mainWindow || !contentView || !headerView) return;
    if (!mainWindow.isVisible() || mainWindow.isMinimized()) return;

    const { width, height } = mainWindow.getContentBounds();

    headerView.setBounds({
        x: 0,
        y: 0,
        width,
        height: HEADER_HEIGHT,
    });

    contentView.setBounds({
        x: 0,
        y: HEADER_HEIGHT,
        width,
        height: height - HEADER_HEIGHT,
    });

    updateDialogBounds(mainWindow);
}

function setupWindowControls() {
    if (!mainWindow) return;

    ipcMain.on('minimize-window', () => {
        if (!mainWindow) return;
        const minimizeToTray = store.get('minimizeToTray', true);
        if (minimizeToTray) {
            mainWindow.hide();
        } else {
            mainWindow.minimize();
        }
    });

    ipcMain.on('maximize-window', () => {
        if (mainWindow) {
            if (mainWindow.isMaximized()) {
                mainWindow.unmaximize();
            } else {
                mainWindow.maximize();
            }
        }
    });

    ipcMain.on('title-bar-double-click', () => {
        if (mainWindow) {
            if (mainWindow.isMaximized()) {
                mainWindow.unmaximize();
            } else {
                mainWindow.maximize();
            }
        }
    });

    mainWindow.on('maximize', () => {
        adjustContentViews();
    });

    mainWindow.on('unmaximize', () => {
        adjustContentViews();
    });

    mainWindow.on('resize', () => {
        adjustContentViews();
    });

    ipcMain.on('close-window', () => {
        if (mainWindow) {
            const minimizeToTray = store.get('minimizeToTray', true);
            if (minimizeToTray) {
                mainWindow.hide();
            } else {
                mainWindow.close();
            }
        }
    });

    // nav handlers
    ipcMain.on('navigate-back', () => {
        if (contentView && contentView.webContents.navigationHistory.canGoBack()) {
            contentView.webContents.navigationHistory.goBack();
        }
    });

    ipcMain.on('navigate-forward', () => {
        if (contentView && contentView.webContents.navigationHistory.canGoForward()) {
            contentView.webContents.navigationHistory.goForward();
        }
    });

    ipcMain.on('refresh-page', () => {
        if (contentView) {
            if (headerView && headerView.webContents) {
                headerView.webContents.send('refresh-state-changed', true);
            }
            console.log('Manual refresh triggered - reloading page');
            contentView.webContents.reload();
        }
    });

    ipcMain.on('cancel-refresh', () => {
        if (contentView) {
            contentView.webContents.stop();
            if (headerView && headerView.webContents) {
                headerView.webContents.send('refresh-state-changed', false);
            }
        }
    });

    // Handle is-maximized requests
    ipcMain.handle('is-maximized', () => {
        return mainWindow ? mainWindow.isMaximized() : false;
    });

    // handle nav controls enabled setting
    ipcMain.handle('get-navigation-controls-enabled', () => {
        return store.get('navigationControlsEnabled', false);
    });

    adjustContentViews();
}

let headerView: BrowserView | null;
let contentView: BrowserView;

// Main initialization
async function init() {
    // Wait for Widevine CDM to be ready
    try {
        await components.whenReady();
        console.log('Components ready:', components.status());
    } catch (error) {
        console.error('Failed to initialize components:', error);
    }

    setupUpdater();
    installDesktopFile();

    if (process.platform === 'darwin') setupDarwinMenu();
    else Menu.setApplicationMenu(null);

    const windowState = windowStateManager({ defaultWidth: 800, defaultHeight: 800 });
    mainWindow = createBrowserWindow(windowState);

    windowState.manage(mainWindow);

    // handle window close event for minimize to tray
    mainWindow.on('close', (event) => {
        const minimizeToTray = store.get('minimizeToTray', true);
        if (minimizeToTray && !isQuitting) {
            event.preventDefault();
            mainWindow.hide();
        }
    });

    // Handle window minimize event
    mainWindow.on('minimize', () => {
        const minimizeToTray = store.get('minimizeToTray', true);
        if (minimizeToTray) {
            mainWindow.hide();
        }
    });

    headerView = new BrowserView({
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
            allowRunningInsecureContent: false,
            nodeIntegrationInSubFrames: false,
            nodeIntegrationInWorker: false,
            preload: path.join(__dirname, 'header', 'headerPreload.js'),
            devTools: devMode,
            ...(isMac ? { spellcheck: false } : {}),
        },
    });

    mainWindow.addBrowserView(headerView);
    headerView.setBounds({ x: 0, y: 0, width: mainWindow.getBounds().width, height: 32 });
    headerView.setAutoResize({ width: true, height: false });
    headerView.webContents.loadFile(path.join(__dirname, 'header', 'header.html'));

    // get selected account and define partition
    const currentAccountId = store.get('currentAccountId', 'default');
    const sessionPartition = currentAccountId === 'default' ? undefined : `persist:sc_${currentAccountId}`;

    contentView = new BrowserView({
        webPreferences: {
            ...(sessionPartition ? { partition: sessionPartition } : {}),
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: false,
            webSecurity: true,
            allowRunningInsecureContent: false,
            backgroundThrottling: false,
            nodeIntegrationInSubFrames: false,
            nodeIntegrationInWorker: false,
            devTools: devMode,
            preload: path.join(__dirname, 'preload.js'),
            ...(isMac ? { spellcheck: false } : {}),
        },
    });

    mainWindow.addBrowserView(contentView);
    contentView.setBounds({
        x: 0,
        y: 32,
        width: mainWindow.getBounds().width,
        height: mainWindow.getBounds().height - 32,
    });
    contentView.setAutoResize({ width: true, height: true });

    contentView.webContents.setUserAgent(globalUserAgent);

    // Initialize services
    translationService = new TranslationService();
    translationService.setLanguage(String(store.get('appLanguage', 'en')) as any);
    // tray is built only now: its labels come from the translation service
    setupTray();
    themeService = new ThemeService(store);
    pluginService = new PluginService(store);
    pluginService.setContentView(contentView);

    lyricsWindowManager = new LyricsWindowManager(
        app.getPath('userData'),
        store,
        () => translationService.translate('lyricsNotFound'),
        () => translationService.translate('lyricsUnsynced'),
        () => translationService.translate('lyricsMaybe'),
    );

    // notifications from plugins show the cached track artwork when we have it
    pluginService.setNotifyImageResolver(async (rawUrl: string) => {
        try {
            const url = String(rawUrl ?? '');
            if (!url || !cacheService) return null;
            const variants = [
                url.replace('50x50.', 't500x500.'),
                url.replace('50x50.', '300x300.'),
                url.replace('300x300.', 't500x500.'),
                url,
            ];
            for (const variant of variants) {
                const filePath = cacheService.getArtPath(variant);
                if (filePath) return nativeImage.createFromPath(filePath);
            }
        } catch {}
        return null;
    });
    // hot reload custom theme CSS when files change
    themeService.onCustomThemeUpdated(() => {
        applyThemeToContent(isDarkTheme);
    });
    notificationManager = new NotificationManager(mainWindow);
    // account handlers must exist BEFORE the settings panel's data-page finishes loading,
    // otherwise its DOMContentLoaded invoke() hits "No handler registered"
    registerAccountHandlers();
    settingsManager = new SettingsManager(mainWindow, store, translationService);
    proxyService = new ProxyService(mainWindow, store, queueToastNotification);
    presenceService = new PresenceService(store, translationService, (message) => {
        cacheService?.logExternal(message);
    });
    lastFmService = new LastFmService(contentView, store);
    webhookService = new WebhookService(store);
    shortcutService = new ShortcutService(mainWindow);
    shortcutService.attachToWebContents(contentView.webContents);
    if (platform() === 'win32') thumbarService = new ThumbarService(translationService);

    // Persistent caches (audio + artwork + played set)
    cacheService = new CacheService(store);
    cacheService.registerProtocol();

    // Background prefetch of the next track of the current list into that same cache
    prefetchService = new PrefetchService({
        store,
        cache: cacheService,
        fetchJson: async (url: string) => {
            try {
                return await scApiFetchJson(url);
            } catch (error) {
                if ((error as Error).message !== 'no-session') throw error;
                // logged out: public api-v2 calls still work with just the client_id
                const res = await fetch(url, {
                    headers: {
                        Accept: 'application/json',
                        'User-Agent': globalUserAgent,
                        Referer: 'https://soundcloud.com/',
                        Origin: 'https://soundcloud.com',
                    },
                });
                if (!res.ok) throw new Error(`api http ${res.status}`);
                return res.json();
            }
        },
        evalPage: (script: string) => {
            if (!contentView) return Promise.reject(new Error('no content view'));
            return contentView.webContents.executeJavaScript(script);
        },
        isValidTrackPath: (trackPath: string) => !!trackPermalinkPath(`https://soundcloud.com${trackPath}`),
    });

    // LAN API: what's playing + cache stats for anyone on the network
    lanServer = new LanServerService(
        store,
        () => lastTrackInfo,
        () => cacheService?.getStats() ?? null,
        (url) => cacheService?.getArtPath(url) ?? null,
        (key: string) => translationService.translate(key as any),
    );

    // Export session cookies to a file (portable login transfer)
    ipcMain.on('export-session', async (event) => {
        try {
            const settingsView = settingsManager.getView();
            if (!settingsView || event.sender !== settingsView.webContents) return;
            const result = await dialog.showSaveDialog({
                defaultPath: 'soundcloud-session.json',
                filters: [{ name: 'JSON', extensions: ['json'] }],
            });
            if (result.canceled || !result.filePath) return;
            const cookies = await contentView.webContents.session.cookies.get({});
            const payload = {
                version: 1,
                exportedAt: new Date().toISOString(),
                account: store.get('currentAccountId', 'default'),
                cookies,
            };
            writeFileSync(result.filePath, JSON.stringify(payload, null, 1));
            console.log(`[session] exported ${cookies.length} cookies -> ${result.filePath}`);
        } catch (error) {
            console.error('[session] export failed:', error);
        }
    });

    // Import session cookies from a file
    ipcMain.on('import-session', async (event) => {
        try {
            const settingsView = settingsManager.getView();
            if (!settingsView || event.sender !== settingsView.webContents) return;
            const result = await dialog.showOpenDialog({
                filters: [{ name: 'JSON', extensions: ['json'] }],
                properties: ['openFile'],
            });
            if (result.canceled || !result.filePaths?.length) return;
            const data = JSON.parse(readFileSync(result.filePaths[0], 'utf-8'));
            if (!Array.isArray(data.cookies)) return;
            const ses = contentView.webContents.session;
            let restored = 0;
            for (const c of data.cookies) {
                try {
                    const domain = String(c.domain ?? 'soundcloud.com').replace(/^\./, '');
                    await ses.cookies.set({
                        url: `https://${domain}${c.path ?? '/'}`,
                        name: String(c.name),
                        value: String(c.value),
                        domain: c.domain,
                        path: c.path,
                        secure: !!c.secure,
                        httpOnly: !!c.httpOnly,
                        expirationDate: c.expirationDate,
                        sameSite: c.sameSite,
                    } as any);
                    restored++;
                } catch {
                    // skip invalid cookie
                }
            }
            console.log(`[session] imported ${restored}/${data.cookies.length} cookies, reloading`);
            contentView.webContents.loadURL('https://soundcloud.com/discover');
        } catch (error) {
            console.error('[session] import failed:', error);
        }
    });

    // Cache management for the settings panel
    ipcMain.handle('get-cache-size', async (event) => {
        const settingsView = settingsManager.getView();
        if (!settingsView || event.sender !== settingsView.webContents) return 0;
        return (await cacheService?.getCacheSizeBytes()) ?? 0;
    });

    ipcMain.handle('cache-clear-all', (event) => {
        const settingsView = settingsManager.getView();
        if (!settingsView || event.sender !== settingsView.webContents) return false;
        cacheService?.clearAll();
        return true;
    });

    ipcMain.handle('get-cache-contents', (event) => {
        if (!isTrustedSettingsSender(event)) return null;
        return cacheService?.getCacheContents() ?? null;
    });

    // Save the currently playing cached track into the Downloads folder
    ipcMain.handle('sc-cache:save-current', async (event) => {
        if (!cacheService || !contentView || event.sender !== contentView.webContents) return '';
        try {
            const urn = cacheService.getLastPlayedUrn();
            if (!urn) return '';
            // the background fetch on first plays may still be running — give it a moment
            for (let i = 0; i < 40 && cacheService.isFetchPending(urn); i++) {
                await new Promise((resolve) => setTimeout(resolve, 500));
            }
            const src = await cacheService.getPlayableFile(urn);
            if (!src) return '';
            const ext = path.extname(src) || '.mp3';
            const rawName = `${lastTrackInfo.author} - ${lastTrackInfo.title}`.replace(/^[\s-]+$/, '');
            const safeName = (rawName.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) || 'soundcloud-track') + ext;
            const downloads = app.getPath('downloads');
            let dest = path.join(downloads, safeName);
            for (let n = 2; existsSync(dest); n++) {
                dest = path.join(downloads, safeName.slice(0, -ext.length) + ` (${n})` + ext);
            }
            copyFileSync(src, dest);
            shell.showItemInFolder(dest);
            return dest;
        } catch (error) {
            console.error('[cache] save-current failed:', error);
            return '';
        }
    });

    // === Playlist export/import ===
    // Uses the site's own oauth_token cookie + the client_id seen on api-v2 requests.
    registerPlaylistHandlers();

    // === Settings resets ===
    const RESET_KEYS: Record<string, string[]> = {
        rpc: [
            'rpcHideTitles',
            'rpcDetailsTemplate',
            'rpcStateTemplate',
            'rpcProgressType',
            'rpcImageType',
            'rpcIdleText',
            'rpcCustomButtonLabel',
            'rpcCustomButtonUrl',
            'displayButtons',
            'displaySCSmallIcon',
            'displayWhenIdling',
            'statusDisplayType',
            'richPresencePreviewEnabled',
        ],
        cache: [
            'cacheAudioEnabled',
            'cacheArtEnabled',
            'prefetchNextEnabled',
            'playedMarkEnabled',
            'cacheMaxMB',
            'cacheApiTtl',
        ],
        scroll: ['scrollResumeEnabled', 'scrollResumeExclude'],
    };
    ipcMain.on('reset-settings-section', (event, section: string) => {
        if (!isTrustedSettingsSender(event)) return;
        const keys = RESET_KEYS[section];
        if (!keys) return;
        for (const key of keys) {
            try {
                store.delete(key);
            } catch {}
        }
        if (section === 'rpc') {
            presenceService.updateDisplaySettings(
                store.get('displayWhenIdling', false) as boolean,
                store.get('displaySCSmallIcon', false) as boolean,
                store.get('displayButtons', false) as boolean,
            );
            presenceService.updatePresence(lastTrackInfo as any);
        }
        if (section === 'cache') {
            cacheService?.enforceLimit();
        }
        settingsManager.reloadContent();
    });

    ipcMain.on('reset-all-settings', (event) => {
        if (!isTrustedSettingsSender(event)) return;
        try {
            store.clear();
        } catch (error) {
            console.error('[reset] failed to clear settings:', error);
        }
        app.relaunch();
        app.exit(0);
    });

    ipcMain.on('open-data-folder', (event) => {
        try {
            const settingsView = settingsManager.getView();
            if (!settingsView || event.sender !== settingsView.webContents) return;
            shell.openPath(app.getPath('userData'));
        } catch (error) {
            console.error('[data] open folder failed:', error);
        }
    });

    ipcMain.on('show-lyrics', async (event) => {
        try {
            const settingsView = settingsManager.getView();
            if (!settingsView || event.sender !== settingsView.webContents) return;
            await lyricsWindowManager.show();

            if (lastTrackInfo && lastTrackInfo.title && lastTrackInfo.author && lastTrackInfo.duration) {
                const durationMs = parseDurationToMs(lastTrackInfo.duration);
                if (durationMs > 0) {
                    lyricsWindowManager.loadLyrics(lastTrackInfo.title, lastTrackInfo.author, durationMs);
                }
                if (lastTrackInfo.elapsed) {
                    lyricsWindowManager.updateTime(parseDurationToMs(lastTrackInfo.elapsed));
                }
                if (lastTrackInfo.isPlaying) {
                    lyricsWindowManager.startTimeUpdates();
                }
            }
        } catch (error) {
            console.error('[Main] show-lyrics failed:', error);
        }
    });

    ipcMain.on('hide-lyrics', (event) => {
        try {
            const settingsView = settingsManager.getView();
            if (!settingsView || event.sender !== settingsView.webContents) return;
            lyricsWindowManager.hide();
        } catch (error) {
            console.error('[Main] hide-lyrics failed:', error);
        }
    });

    setupMemoryPressureHandler();

    // Add settings toggle handler
    ipcMain.on('toggle-settings', () => {
        settingsManager.toggle();
        applyThemeToContent(isDarkTheme);
    });

    ipcMain.on('show-plugin-homepage-dialog', async (_event, url: string) => {
        if (!url || typeof url !== 'string') return;
        const normalizedUrl = url.trim();
        if (!/^https?:\/\//i.test(normalizedUrl)) return;

        const confirmed = await showHomepageConfirmDialog(mainWindow, normalizedUrl);
        if (confirmed) {
            await shell.openExternal(normalizedUrl);
        }
    });

    ipcMain.handle('open-external-url', async (_event, url: string) => {
        if (!url || typeof url !== 'string') return '';
        const normalizedUrl = url.trim();

        try {
            const parsed = new URL(normalizedUrl);
            if (parsed.protocol !== 'https:') return '';
            await shell.openExternal(parsed.toString());
            return '';
        } catch {
            return '';
        }
    });

    ipcMain.handle('open-path', async (_event, targetPath: string) => {
        if (!targetPath || typeof targetPath !== 'string') return 'Invalid path';
        const allowedPaths = [themeService.getThemesPath(), pluginService.getPluginsPath()].map((allowedPath) =>
            path.resolve(allowedPath),
        );
        const normalizedPath = path.resolve(targetPath);
        if (!allowedPaths.includes(normalizedPath)) return 'Blocked path';

        return shell.openPath(targetPath);
    });

    setupWindowControls();

    initializeShortcuts();

    setupThemeHandlers();
    setupTranslationHandlers();
    setupAudioHandler();

    // Configure session
    const session = contentView.webContents.session;
    session.webRequest.onBeforeSendHeaders((details, callback) => {
        // bypass header tampering for google &&& apple &&& cobalt endpoints
        if (
            details.url.includes('google') ||
            details.url.includes('icloud') ||
            details.url.includes('apple') ||
            details.url.includes('cobalt')
        ) {
            callback({ requestHeaders: details.requestHeaders });
            return;
        }
        // remember the API auth header for playlist export/import
        const scAuth = details.requestHeaders['Authorization'] ?? details.requestHeaders['authorization'];
        if (scAuth && details.url.startsWith('https://api-v2.soundcloud.com/')) {
            cacheService?.noteAuthToken(scAuth);
        }
        const headers = {
            ...details.requestHeaders,
            'Accept-Language': acceptLanguageHeader(),
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
            'sec-ch-ua': '"Not_A Brand";v="8", "Chromium";v="120", "Google Chrome";v="120"',
            'sec-ch-ua-mobile': '?0',
            'sec-ch-ua-platform': globalPlatformHint, // dynamically set platform hint based on OS
            'Upgrade-Insecure-Requests': '1',
            'User-Agent': globalUserAgent, // ensure all requests use the same user agent
            'Sec-Fetch-Site': 'none',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-User': '?1',
            'Sec-Fetch-Dest': 'document',
        };
        callback({ requestHeaders: headers });
    });

    // Apply initial settings
    await proxyService.apply();
    contentView.webContents.loadURL('https://soundcloud.com/discover');

    // Function to update navigation state in header
    function updateNavigationState() {
        if (headerView && headerView.webContents && contentView) {
            const state = {
                canGoBack: contentView.webContents.navigationHistory.canGoBack(),
                canGoForward: contentView.webContents.navigationHistory.canGoForward(),
            };
            headerView.webContents.send('navigation-state-changed', state);
        }
    }

    // Listen for navigation events to update button states
    contentView.webContents.on('did-navigate', () => {
        updateNavigationState();
    });

    contentView.webContents.on('did-navigate-in-page', () => {
        updateNavigationState();
    });

    // Listen for page load events to manage refresh state
    contentView.webContents.on('did-start-loading', () => {
        if (headerView && headerView.webContents) {
            headerView.webContents.send('refresh-state-changed', true);
        }
    });

    function showOfflinePage() {
        if (!cacheService || !translationService) return;
        try {
            const t = (key: Parameters<TranslationService['translate']>[0]) => translationService.translate(key);
            const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            const tracks = cacheService.getOfflineTracks(100);
            const items = tracks
                .map(
                    (track, index) => `
                    <div class="row" data-index="${index}">
                        <button class="play" onclick="playIndex(${index})">▶</button>
                        <span class="name">${esc(`${t('offlineTrack')} ${track.urn.replace('soundcloud:tracks:', '#')}`)}</span>
                        <span class="tag">${track.kind.toUpperCase()}</span>
                    </div>`,
                )
                .join('');
            const html = `<!doctype html><html><head><meta charset="utf-8">
<style>
 body{background:#0e0e12;color:#eee;font-family:system-ui,sans-serif;margin:0;padding:40px 0}
 .wrap{max-width:520px;margin:0 auto;padding:0 20px}
 h1{font-size:22px} .sub{color:#8a8a95;margin-bottom:24px}
 .row{display:flex;align-items:center;gap:12px;padding:10px 12px;border-radius:8px;background:#17171c;margin-bottom:6px}
 .row:hover{background:#1d1d24}
 .row.playing{background:#241a14;outline:1px solid #ff5500}
 .name{font-size:14px;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
 .tag{font-size:10px;color:#8a8a95;border:1px solid #333;border-radius:4px;padding:1px 5px}
 .play{background:#ff5500;color:#fff;border:none;border-radius:50%;width:34px;height:34px;font-size:13px;cursor:pointer}
 .btn{display:inline-block;padding:9px 16px;border-radius:6px;background:#2a2a33;color:#fff;text-decoration:none;margin-bottom:24px}
 audio{width:100%;margin-top:18px}
 #status{color:#ff7a59;font-size:13px;min-height:18px;margin-top:10px}
</style></head><body><div class="wrap">
<h1>${esc(t('offlineTitle'))}</h1>
<div class="sub">${esc(t('offlineHint'))}</div>
<a class="btn" href="https://soundcloud.com/discover">${esc(t('offlineRetry'))}</a>
<div id="list">${items || `<div class="sub">${esc(t('offlineEmpty'))}</div>`}</div>
<div id="status"></div>
<audio id="player" controls></audio>
<script>
const TRACKS = ${JSON.stringify(tracks)};
const MSG = ${JSON.stringify({ unsupported: t('offlineUnsupportedHls'), cantPlay: t('offlineCantPlay') })};
const player = document.getElementById('player');
const statusEl = document.getElementById('status');
let mediaSource = null;
let playTask = 0;

function setStatus(msg){ statusEl.textContent = msg || ''; }
function markPlaying(i){
  document.querySelectorAll('.row.playing').forEach(r => r.classList.remove('playing'));
  const row = document.querySelector('.row[data-index="' + i + '"]');
  if (row) row.classList.add('playing');
}
async function fetchBuffer(u){
  const r = await fetch(u);
  if (!r.ok) throw new Error('fetch ' + r.status);
  return r.arrayBuffer();
}
async function playIndex(i){
  const t = TRACKS[i];
  if (!t) return;
  const task = ++playTask;
  setStatus('');
  try {
    if (t.kind === 'audio') {
      player.src = t.url;
      await player.play();
    } else {
      await playHls(t.url, task);
    }
    if (task === playTask) markPlaying(i);
  } catch(e) {
    setStatus(MSG.cantPlay);
  }
}
async function playHls(url, task){
  const res = await fetch(url);
  if (!res.ok) throw new Error('playlist ' + res.status);
  const text = await res.text();
  const lines = text.split(/\\r?\\n/);
  const mapLine = lines.find(l => l.indexOf('#EXT-X-MAP') === 0);
  const mapMatch = mapLine && /URI="([^"]+)"/.exec(mapLine);
  const segments = lines.map(l => l.trim()).filter(l => l && l[0] !== '#');
  if (!mapMatch || !segments.length) { setStatus(MSG.unsupported); return; }
  const mime = 'audio/mp4; codecs="mp4a.40.2"';
  if (!window.MediaSource || !MediaSource.isTypeSupported(mime)) { setStatus(MSG.unsupported); return; }
  if (mediaSource) {
    try { if (mediaSource.readyState === 'open') mediaSource.endOfStream(); } catch(e){}
    if (player.src.indexOf('blob:') === 0) URL.revokeObjectURL(player.src);
  }
  mediaSource = new MediaSource();
  player.src = URL.createObjectURL(mediaSource);
  await new Promise(res => mediaSource.addEventListener('sourceopen', res, { once: true }));
  if (task !== playTask) return;
  const sb = mediaSource.addSourceBuffer(mime);
  sb.mode = 'segments';
  const append = (buf) => new Promise((resolve, reject) => {
    sb.addEventListener('updateend', resolve, { once: true });
    sb.addEventListener('error', () => reject(new Error('append')), { once: true });
    sb.appendBuffer(buf);
  });
  await append(await fetchBuffer(mapMatch[1])); // fMP4 init segment
  if (task !== playTask) return;
  player.play();
  for (const seg of segments) {
    if (task !== playTask) return;
    await append(await fetchBuffer(seg));
  }
  if (text.indexOf('#EXT-X-ENDLIST') >= 0 && mediaSource.readyState === 'open') {
    mediaSource.endOfStream();
  }
}
</script>
</div></body></html>`;
            contentView.webContents.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
        } catch (error) {
            console.error('[offline] failed to render offline page:', error);
        }
    }

    contentView.webContents.on('did-stop-loading', () => {
        if (headerView && headerView.webContents) {
            headerView.webContents.send('refresh-state-changed', false);
        }
        updateNavigationState();
    });

    contentView.webContents.on('did-fail-load', (_event, errorCode, _errorDescription, _url, isMainFrame) => {
        if (headerView && headerView.webContents) {
            headerView.webContents.send('refresh-state-changed', false);
        }
        updateNavigationState();
        // Dark offline page instead of Chromium's white error screen.
        // Network-related failures on the main frame only.
        const networkErrors = new Set([-106, -105, -21, -102, -100, -118, -109, -3]);
        if (isMainFrame && networkErrors.has(errorCode)) {
            showOfflinePage();
        }
    });

    // Initialize adblocker once
    if (store.get('adBlocker')) {
        try {
            const blocker = await ElectronBlocker.fromLists(
                fetch,
                fullLists,
                { enableCompression: true },
                {
                    path: 'engine.bin',
                    read: async (...args) => readFileSync(...args),
                    write: async (...args) => writeFileSync(...args),
                },
            );
            blocker.enableBlockingInSession(contentView.webContents.session);
            // Combined listener: our cache decides on media/artwork,
            // the adblocker decides on everything else.
            cacheService.hook(contentView.webContents.session, blocker);
        } catch (error) {
            console.error('Failed to initialize adblocker:', error);
            cacheService.hook(contentView.webContents.session);
        }
    } else {
        cacheService.hook(contentView.webContents.session);
    }

    // Track if this is initial load
    let isInitialLoad = true;

    // Setup event handlers
    contentView.webContents.on('did-finish-load', async () => {
        await lastFmService.authenticate();

        // the cache layer cannot read cookies itself — hand the oauth cookie over on every load
        syncAuthCookie();

        // Get the current language from the page FIRST
        await getLanguage();

        // Show notification only on first load
        if (isInitialLoad) {
            notificationManager.show(translationService.translate('pressF1ToOpenSettings'));
            isInitialLoad = false;
        }

        // Update the language in the settings manager
        settingsManager.updateTranslations(translationService);

        // Update navigation state after page load
        updateNavigationState();

        // Initialize navigation controls visibility
        const navigationEnabled = store.get('navigationControlsEnabled', false);
        if (headerView && headerView.webContents) {
            headerView.webContents.send('navigation-controls-toggle', navigationEnabled);
        }

        // Reinitialize after page load/refresh
        await reinitializeAfterPageLoad();
    });

    // Reinitialize everything after page load/refresh
    async function reinitializeAfterPageLoad() {
        try {
            // Reapply theme to content after page reload
            applyThemeToContent(isDarkTheme);

            // Reapply saved UI scale after page reload
            contentView.webContents.setZoomFactor(store.get('uiScale', 1) as number);

            // Inject audio monitoring script
            await contentView.webContents.executeJavaScript(audioMonitorScript);

            // "Already heard" badges on tracks in lists
            if (cacheService && store.get('playedMarkEnabled', true)) {
                await contentView.webContents
                    .executeJavaScript(cacheService.getPlayedBadgeScript())
                    .catch(() => undefined);
            }

            // Re-inject all enabled plugin content scripts
            if (pluginService) {
                pluginService.injectAllContentScripts();
            }

            if (presenceService) {
                await presenceService.updatePresence(lastTrackInfo as any);
            }
        } catch (error) {
            console.error('Failed to reinitialize after page load:', error);
        }
    }

    // Register settings related events
    ipcMain.on('setting-changed', async (_event, data) => {
        const key = proxyService.transformKey(data.key);
        store.set(key, data.value);

        if (key === 'displayWhenIdling') {
            displayWhenIdling = data.value;
            presenceService.updateDisplaySettings(displayWhenIdling, displaySCSmallIcon);
        } else if (key === 'displaySCSmallIcon') {
            displaySCSmallIcon = data.value;
            presenceService.updateDisplaySettings(displayWhenIdling, displaySCSmallIcon);
        } else if (key === 'displayButtons') {
            presenceService.updateDisplaySettings(displayWhenIdling, displaySCSmallIcon, data.value);
        } else if (key === 'statusDisplayType') {
            presenceService.setStatusDisplayType(data.value as number);
        } else if (key === 'minimizeToTray') {
            // Update tray behavior when setting changes
            if (data.value === false && tray) {
                // If minimize to tray is disabled, destroy the tray
                tray.destroy();
                tray = null;
            } else if (data.value === true && !tray) {
                // If minimize to tray is enabled, create the tray
                setupTray();
            }
        } else if (key === 'webhookEnabled') {
            webhookService.setEnabled(data.value);
        } else if (key === 'webhookUrl') {
            webhookService.setWebhookUrl(data.value);
        } else if (key === 'webhookTriggerPercentage') {
            webhookService.setTriggerPercentage(data.value);
        } else if (key === 'navigationControlsEnabled') {
            if (headerView && headerView.webContents) {
                headerView.webContents.send('navigation-controls-toggle', data.value);
            }
        } else if (key === 'uiScale') {
            if (contentView) contentView.webContents.setZoomFactor(data.value);
        } else if (key === 'lyricsOpacity' || key === 'lyricsFontSize' || key === 'lyricsAlwaysOnTop') {
            lyricsWindowManager?.applySettings();
        } else if (key === 'lanApiEnabled' || key === 'lanApiPort') {
            if (data.value === undefined) return;
            if (key === 'lanApiPort') {
                const port = String(data.value).trim();
                if (port && !/^\d{1,5}$/.test(port)) return;
            }
            lanServer?.sync();
        } else if (key === 'appLanguage') {
            const lang = String(data.value ?? 'en');
            store.set('appLanguage', lang);
            applyLanguageToUi(lang);
            // reload the SoundCloud page so Accept-Language kicks in for the site too
            try {
                const current = contentView.webContents.getURL();
                if (current.startsWith('https://soundcloud.com')) {
                    contentView.webContents.loadURL(current);
                }
            } catch (error) {
                console.error('[language] reload failed:', error);
            }
        } else if (key === 'playedMarkEnabled') {
            if (data.value) {
                contentView?.webContents.executeJavaScript(cacheService.getPlayedBadgeScript()).catch(() => undefined);
            } else {
                contentView?.webContents
                    .executeJavaScript(
                        `(function(){
                        window.__scPlayedBadgeActive = false;
                        var s = document.getElementById('sc-played-style');
                        if (s) s.remove();
                        document.querySelectorAll('.sc-played-mark').forEach(function(el){ el.remove(); });
                    })();`,
                    )
                    .catch(() => undefined);
            }
        } else if (key === 'cacheMaxMB') {
            cacheService?.enforceLimit();
        } else if (key.startsWith('rpc')) {
            // any Discord RPC customization change: re-render + resend + refresh preview
            presenceService.updatePresence(lastTrackInfo as any);
            if (settingsManager) {
                settingsManager.getView()?.webContents.send('presence-preview-update', {
                    ...lastTrackInfo,
                    rpcPreview: presenceService.getPreviewInfo(lastTrackInfo),
                });
            }
        } else if (key === 'autoUpdaterEnabled') {
            if (data.value) {
                setupUpdater();
            } else {
                console.log('Auto-updater disabled by user');
            }
        } else if (key === 'customTheme') {
            if (data.value === 'none') {
                themeService.removeCustomTheme();
            } else {
                themeService.applyCustomTheme(data.value);
            }
            // Re-apply the theme to all content
            applyThemeToContent(isDarkTheme);
        } else if (key === 'hidePromotions' || key === 'hideEventsNearYou' || key === 'hideArtistUpsells') {
            applyThemeToContent(isDarkTheme);
        }
    });

    // handle applying all changes
    ipcMain.on('apply-changes', async () => {
        if (store.get('proxyEnabled')) {
            await proxyService.apply();
        }

        if (store.get('lastFmEnabled')) {
            await lastFmService.authenticate();
        }

        if (store.get('adBlocker')) {
            mainWindow.webContents.reload();
        }

        if (store.get('discordRichPresence')) {
            // Refresh presence using the current track info instead of reconnecting
            await presenceService.updatePresence(lastTrackInfo as any);
        } else {
            presenceService.clearActivity();
        }
    });

    // bg username poller (handles dynamic logins and window resizing)
    setInterval(async () => {
        if (!contentView) return;
        try {
            const username = await contentView.webContents.executeJavaScript(`
				(() => {
					try {
						// Look for the main profile button in the nav
						const profileBtn = document.querySelector('.header__userNav [data-menu-name="profile"]');
						if (profileBtn && profileBtn.href) {
							// href is "https://soundcloud.com/elricfd"
							const parts = profileBtn.href.split('/');
							return parts[parts.length - 1]; // returns "elricfd"
						}
						
						// Fallback selector
						const userBtn = document.querySelector('.header__userNavUsernameButton');
						if (userBtn && userBtn.href) {
							const parts = userBtn.href.split('/');
							return parts[parts.length - 1];
						}
						
						return null;
					} catch(err) {
						return null;
					}
				})()
			`);

            if (username && typeof username === 'string' && username.trim() !== '') {
                const accounts = store.get('accounts', [{ id: 'default', name: 'Main Account' }]);
                const currentId = store.get('currentAccountId', 'default');
                const accountIndex = accounts.findIndex((a: any) => a.id === currentId);

                if (accountIndex !== -1 && accounts[accountIndex].name !== username) {
                    console.log(`[Account Manager] Found new username: ${username}. Updating database...`);

                    accounts[accountIndex].name = username;
                    store.set('accounts', [...accounts]); // Write to disk

                    if (settingsManager && settingsManager.getView()) {
                        settingsManager.getView()?.webContents.send('accounts-updated');
                    }
                }
            }
        } catch {
            // silently ignore if page navigating
        }
    }, 5000);
}

/** Account manager IPC — registered before the settings panel loads (it invokes get-accounts on open). */
function registerAccountHandlers() {
    ipcMain.handle('get-accounts', () => {
        return {
            accounts: store.get('accounts', [{ id: 'default', name: 'Main Account' }]),
            currentAccountId: store.get('currentAccountId', 'default'),
        };
    });

    ipcMain.on('switch-account', (_, accountId) => {
        store.set('currentAccountId', accountId);
        app.relaunch();
        app.quit();
    });

    ipcMain.on('add-account', () => {
        const newId = `acc_${Date.now()}`;
        const accounts = store.get('accounts', [{ id: 'default', name: 'Main Account' }]);
        accounts.push({ id: newId, name: 'New Account' });
        store.set('accounts', accounts);
        store.set('currentAccountId', newId);
        app.relaunch();
        app.quit();
    });

    ipcMain.on('logout-account', async () => {
        const currentId = store.get('currentAccountId', 'default');

        if (contentView) {
            // log out of session
            await contentView.webContents.session.clearStorageData();
        }

        // if not default account, remove from list
        if (currentId !== 'default') {
            const accounts = store.get('accounts', [{ id: 'default', name: 'Main Account' }]);
            const filteredAccounts = accounts.filter((a: any) => a.id !== currentId);

            store.set('accounts', filteredAccounts);
            store.set('currentAccountId', 'default'); // Switch back to main

            app.relaunch();
            app.quit();
        } else {
            // if default account, reload page logged out
            if (contentView) contentView.webContents.reload();
        }
    });
}

interface PlaylistTrackEntry {
    id: number;
    urn: string;
    title: string;
    author: string;
    permalink: string;
    duration: number;
}

function isTrustedSettingsSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    const view = settingsManager?.getView();
    return !!view && event.sender === view.webContents;
}

/** Live auth header: web-traffic capture first, the oauth_token cookie (browser-style auth) second. */
async function getApiAuthHeader(): Promise<string> {
    const captured = cacheService?.getAuthToken();
    if (captured) return captured;
    const cookieValue = cacheService?.getAuthCookie();
    if (cookieValue) return `OAuth ${cookieValue}`;
    try {
        // filter by url, not domain: the cookie lives on "soundcloud.com" (no leading dot)
        const cookies = await contentView.webContents.session.cookies.get({ url: 'https://soundcloud.com' });
        const oauth = cookies.find((c) => c.name === 'oauth_token');
        if (oauth?.value) {
            const value = decodeURIComponent(oauth.value);
            cacheService?.noteAuthCookie(value);
            return `OAuth ${value}`;
        }
    } catch {}
    throw new Error('no-session');
}

/** Hands the oauth cookie to the cache layer on every page load (auth for api-page caching). */
async function syncAuthCookie() {
    try {
        if (!contentView || !cacheService) return;
        const cookies = await contentView.webContents.session.cookies.get({ url: 'https://soundcloud.com' });
        const oauth = cookies.find((c) => c.name === 'oauth_token');
        cacheService.noteAuthCookie(oauth?.value ? decodeURIComponent(oauth.value) : '');
    } catch {
        // auth sync is best-effort
    }
}

/** Current account uid, cached in the store after the first /me call. */
async function getMyUid(clientId: string): Promise<number> {
    const cached = Number(store.get('lastUserId', 0));
    if (cached > 0) return cached;
    const me = await scApiFetchJson(`https://api-v2.soundcloud.com/me?client_id=${clientId}`);
    const uid = Number(me?.id);
    if (!uid) throw new Error('no user id');
    store.set('lastUserId', uid);
    return uid;
}

async function scApiFetchJson(url: string, method = 'GET', body?: unknown, retried = false): Promise<any> {
    const authHeader = await getApiAuthHeader();
    const res = await fetch(url, {
        method,
        headers: {
            Authorization: authHeader,
            Accept: 'application/json',
            // api-v2 rejects bot-looking clients: pose as the app's own page
            'User-Agent': globalUserAgent,
            Referer: 'https://soundcloud.com/',
            Origin: 'https://soundcloud.com',
            ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
        // captured header may be expired: drop it once and try again (cookie takes over)
        if (res.status === 401 && !retried) {
            cacheService?.clearAuthToken();
            return scApiFetchJson(url, method, body, true);
        }
        throw new Error(`api http ${res.status}`);
    }
    return res.json();
}

function parsePlaylistFile(filePath: string): PlaylistTrackEntry[] {
    const data = JSON.parse(readFileSync(filePath, 'utf-8'));
    const raw: unknown[] = Array.isArray(data) ? data : Array.isArray(data?.tracks) ? data.tracks : [];
    const tracks: PlaylistTrackEntry[] = [];
    for (const item of raw as any[]) {
        const id = Number(item?.id);
        if (!Number.isFinite(id) || id <= 0) continue;
        tracks.push({
            id,
            urn: String(item?.urn ?? `soundcloud:tracks:${id}`),
            title: String(item?.title ?? ''),
            author: String(item?.author ?? ''),
            permalink: String(item?.permalink ?? ''),
            duration: Number(item?.duration) || 0,
        });
    }
    return tracks;
}

function registerPlaylistHandlers() {
    // Export every liked track of the current account into a JSON file.
    ipcMain.handle('export-likes', async (event) => {
        if (!isTrustedSettingsSender(event)) return { error: 'denied' };
        try {
            const clientId = cacheService?.getClientId();
            if (!clientId) return { error: 'noClientId' };
            const uid = await getMyUid(clientId);
            const limit = 50;
            let nextHref: string | null =
                `https://api-v2.soundcloud.com/users/${uid}/likes?limit=${limit}&client_id=${clientId}&linked_partitioning=1`;
            const tracks: PlaylistTrackEntry[] = [];
            while (nextHref) {
                const page = await scApiFetchJson(nextHref);
                for (const item of page?.collection ?? []) {
                    const t = item?.track ?? item;
                    if (t?.id && t?.permalink_url) {
                        tracks.push({
                            id: Number(t.id),
                            urn: String(t.urn ?? `soundcloud:tracks:${t.id}`),
                            title: String(t.title ?? ''),
                            author: String(t.user?.username ?? ''),
                            permalink: String(t.permalink_url),
                            duration: Number(t.duration) || 0,
                        });
                    }
                }
                const href = page?.next_href ? String(page.next_href) : '';
                nextHref = href ? (href.includes('client_id') ? href : `${href}&client_id=${clientId}`) : null;
                if (tracks.length > 50000) break;
            }
            if (!tracks.length) return { error: 'empty' };
            const result = await dialog.showSaveDialog({
                defaultPath: 'soundcloud-likes.json',
                filters: [{ name: 'JSON', extensions: ['json'] }],
            });
            if (result.canceled || !result.filePath) return { canceled: true };
            writeFileSync(
                result.filePath,
                JSON.stringify(
                    { version: 2, kind: 'likes', exportedAt: new Date().toISOString(), count: tracks.length, tracks },
                    null,
                    1,
                ),
            );
            return { ok: true, count: tracks.length, file: result.filePath };
        } catch (error) {
            return { error: String((error as Error)?.message ?? error) };
        }
    });

    // Preview what an import file actually contains.
    ipcMain.handle('import-preview', async (event) => {
        if (!isTrustedSettingsSender(event)) return { error: 'denied' };
        try {
            const result = await dialog.showOpenDialog({
                filters: [{ name: 'JSON', extensions: ['json'] }],
                properties: ['openFile'],
            });
            if (result.canceled || !result.filePaths?.length) return { canceled: true };
            const tracks = parsePlaylistFile(result.filePaths[0]);
            if (!tracks.length) return { error: 'empty' };
            return { ok: true, count: tracks.length, sample: tracks.slice(0, 100), file: result.filePaths[0] };
        } catch (error) {
            return { error: String((error as Error)?.message ?? error) };
        }
    });

    // Export every playlist of the current account (with full track lists into one file).
    ipcMain.handle('export-playlists', async (event) => {
        if (!isTrustedSettingsSender(event)) return { error: 'denied' };
        try {
            const clientId = cacheService?.getClientId();
            if (!clientId) return { error: 'noClientId' };
            const playlistUid = await getMyUid(clientId);
            const limit = 50;
            let nextHref: string | null =
                `https://api-v2.soundcloud.com/users/${playlistUid}/playlists?limit=${limit}&client_id=${clientId}&linked_partitioning=1`;
            const playlists: Array<{ title: string; sharing: string; trackIds: number[] }> = [];
            const allIds = new Set<number>();
            while (nextHref) {
                const page = await scApiFetchJson(nextHref);
                for (const pl of page?.collection ?? []) {
                    const trackIds: number[] = (pl?.tracks ?? [])
                        .map((t: any) => Number(t?.id))
                        .filter((id: number) => Number.isFinite(id) && id > 0);
                    playlists.push({
                        title: String(pl?.title ?? 'Playlist'),
                        sharing: String(pl?.sharing ?? 'private'),
                        trackIds,
                    });
                    trackIds.forEach((id) => allIds.add(id));
                }
                const href = page?.next_href ? String(page.next_href) : '';
                nextHref = href ? (href.includes('client_id') ? href : `${href}&client_id=${clientId}`) : null;
                if (playlists.length > 500) break;
            }

            // resolve full metadata for every track id (batched, 50 ids per call)
            const meta = new Map<number, PlaylistTrackEntry>();
            const ids = [...allIds];
            for (let i = 0; i < ids.length; i += 50) {
                const chunk = ids.slice(i, i + 50);
                const list = await scApiFetchJson(
                    `https://api-v2.soundcloud.com/tracks?ids=${chunk.join(',')}&client_id=${clientId}`,
                );
                for (const t of Array.isArray(list) ? list : []) {
                    if (!t?.id) continue;
                    meta.set(Number(t.id), {
                        id: Number(t.id),
                        urn: String(t.urn ?? `soundcloud:tracks:${t.id}`),
                        title: String(t.title ?? ''),
                        author: String(t.user?.username ?? ''),
                        permalink: String(t.permalink_url ?? ''),
                        duration: Number(t.duration) || 0,
                    });
                }
            }

            const out = {
                version: 2,
                kind: 'playlists',
                exportedAt: new Date().toISOString(),
                playlists: playlists.map((pl) => ({
                    title: pl.title,
                    sharing: pl.sharing,
                    trackCount: pl.trackIds.length,
                    tracks: pl.trackIds.map((id) => meta.get(id)).filter(Boolean) as PlaylistTrackEntry[],
                })),
            };
            const result = await dialog.showSaveDialog({
                defaultPath: 'soundcloud-playlists.json',
                filters: [{ name: 'JSON', extensions: ['json'] }],
            });
            if (result.canceled || !result.filePath) return { canceled: true };
            writeFileSync(result.filePath, JSON.stringify(out, null, 1));
            return { ok: true, count: ids.length, playlists: playlists.length, file: result.filePath };
        } catch (error) {
            return { error: String((error as Error)?.message ?? error) };
        }
    });

    // List the account's own playlists (for the export selector in settings).
    ipcMain.handle('get-playlists', async (event) => {
        if (!isTrustedSettingsSender(event)) return { error: 'denied' };
        try {
            const clientId = cacheService?.getClientId();
            if (!clientId) return { error: 'noClientId' };
            const myUid = await getMyUid(clientId);
            let nextHref: string | null =
                `https://api-v2.soundcloud.com/users/${myUid}/playlists?limit=50&client_id=${clientId}&linked_partitioning=1`;
            const out: Array<{ id: number; title: string; trackCount: number }> = [];
            while (nextHref) {
                const page = await scApiFetchJson(nextHref);
                for (const pl of page?.collection ?? []) {
                    out.push({
                        id: Number(pl?.id),
                        title: String(pl?.title ?? ''),
                        trackCount: Number(pl?.track_count ?? pl?.tracks?.length ?? 0) || 0,
                    });
                }
                const href = page?.next_href ? String(page.next_href) : '';
                nextHref = href ? (href.includes('client_id') ? href : `${href}&client_id=${clientId}`) : null;
                if (out.length > 500) break;
            }
            return { ok: true, playlists: out };
        } catch (error) {
            return { error: String((error as Error)?.message ?? error) };
        }
    });

    // Export ONE chosen playlist (full metadata for every track inside).
    ipcMain.handle('export-playlist', async (event, playlistId: number) => {
        if (!isTrustedSettingsSender(event)) return { error: 'denied' };
        try {
            const clientId = cacheService?.getClientId();
            if (!clientId) return { error: 'noClientId' };
            const id = Number(playlistId);
            if (!Number.isFinite(id) || id <= 0) return { error: 'bad-id' };
            const pl = await scApiFetchJson(`https://api-v2.soundcloud.com/playlists/${id}?client_id=${clientId}`);
            if (!pl || typeof pl !== 'object') return { error: 'not-found' };

            const stubs: any[] = Array.isArray(pl.tracks) ? pl.tracks : [];
            // /playlists/{id} usually returns full track objects, but resolve id-stubs if needed
            const needMeta = stubs
                .filter((t) => t?.id && !t.permalink_url)
                .map((t) => Number(t.id))
                .filter((n) => Number.isFinite(n) && n > 0);
            const meta = new Map<number, PlaylistTrackEntry>();
            for (let i = 0; i < needMeta.length; i += 50) {
                const chunk = needMeta.slice(i, i + 50);
                const list = await scApiFetchJson(
                    `https://api-v2.soundcloud.com/tracks?ids=${chunk.join(',')}&client_id=${clientId}`,
                );
                for (const t of Array.isArray(list) ? list : []) {
                    if (!t?.id) continue;
                    meta.set(Number(t.id), {
                        id: Number(t.id),
                        urn: String(t.urn ?? `soundcloud:tracks:${t.id}`),
                        title: String(t.title ?? ''),
                        author: String(t.user?.username ?? ''),
                        permalink: String(t.permalink_url ?? ''),
                        duration: Number(t.duration) || 0,
                    });
                }
            }

            const tracks: PlaylistTrackEntry[] = [];
            for (const t of stubs) {
                const tid = Number(t?.id);
                if (!Number.isFinite(tid) || tid <= 0) continue;
                const resolved = meta.get(tid);
                tracks.push(
                    resolved ?? {
                        id: tid,
                        urn: String(t.urn ?? `soundcloud:tracks:${tid}`),
                        title: String(t.title ?? ''),
                        author: String(t.user?.username ?? ''),
                        permalink: String(t.permalink_url ?? ''),
                        duration: Number(t.duration) || 0,
                    },
                );
            }
            if (!tracks.length) return { error: 'empty' };

            const title = String(pl.title ?? `playlist-${id}`).slice(0, 80);
            const safeFileName = title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || `playlist-${id}`;
            const result = await dialog.showSaveDialog({
                defaultPath: `soundcloud-playlist-${safeFileName}.json`,
                filters: [{ name: 'JSON', extensions: ['json'] }],
            });
            if (result.canceled || !result.filePath) return { canceled: true };
            const out = {
                version: 2,
                kind: 'playlist',
                exportedAt: new Date().toISOString(),
                title,
                sharing: String(pl.sharing ?? 'private'),
                trackCount: tracks.length,
                tracks,
            };
            writeFileSync(result.filePath, JSON.stringify(out, null, 1));
            return { ok: true, count: tracks.length, title, file: result.filePath };
        } catch (error) {
            return { error: String((error as Error)?.message ?? error) };
        }
    });

    // Import a JSON file: likes-file restores likes, playlists-file recreates the playlists,
    // plain track list becomes one fresh private playlist.
    ipcMain.handle('import-playlist', async (event, playlistName: string) => {
        if (!isTrustedSettingsSender(event)) return { error: 'denied' };
        const progress = (done: number, total: number) => {
            settingsManager?.getView()?.webContents.send('playlist-import-progress', { done, total });
        };
        try {
            const clientId = cacheService?.getClientId();
            if (!clientId) return { error: 'noClientId' };
            const result = await dialog.showOpenDialog({
                filters: [{ name: 'JSON', extensions: ['json'] }],
                properties: ['openFile'],
            });
            if (result.canceled || !result.filePaths?.length) return { canceled: true };
            let data = JSON.parse(readFileSync(result.filePaths[0], 'utf-8'));

            const CHUNK = 200; // api-v2 rejects oversized track arrays
            const createPlaylist = async (title: string, tracks: Array<{ id: number }>) => {
                const created = await scApiFetchJson(
                    `https://api-v2.soundcloud.com/playlists?client_id=${clientId}`,
                    'POST',
                    {
                        playlist: {
                            title: title.slice(0, 100) || `Imported ${new Date().toISOString().slice(0, 10)}`,
                            description: 'Imported by soundcloud-rpc',
                            sharing: 'private',
                            tracks: tracks.slice(0, CHUNK).map((t) => ({ id: t.id })),
                        },
                    },
                );
                const playlistId = Number(created?.id);
                if (!playlistId) throw new Error('no playlist id in response');
                for (let i = CHUNK; i < tracks.length; i += CHUNK) {
                    await scApiFetchJson(
                        `https://api-v2.soundcloud.com/playlists/${playlistId}/tracks?client_id=${clientId}`,
                        'POST',
                        { tracks: tracks.slice(i, i + CHUNK).map((t) => ({ id: t.id })) },
                    );
                }
                return { id: playlistId, url: String(created?.permalink_url ?? '') };
            };

            // single-playlist export normalizes into the same shape
            if (data?.kind === 'playlist' && Array.isArray(data?.tracks)) {
                data = { playlists: [{ title: playlistName || data.title, tracks: data.tracks }] };
            }

            // case A: playlists export -> recreate each playlist under its original name
            if (Array.isArray(data?.playlists) && data.playlists.length) {
                const total = data.playlists.reduce(
                    (sum: number, pl: any) => sum + (Array.isArray(pl?.tracks) ? pl.tracks.length : 0),
                    0,
                );
                let done = 0;
                const createdUrls: string[] = [];
                progress(0, Math.max(total, 1));
                for (const pl of data.playlists as any[]) {
                    const ids = (pl?.tracks ?? [])
                        .map((t: any) => ({ id: Number(t?.id) }))
                        .filter((t: any) => Number.isFinite(t.id) && t.id > 0);
                    if (!ids.length) continue;
                    const created = await createPlaylist(String(pl?.title ?? ''), ids);
                    createdUrls.push(created.url);
                    done += ids.length;
                    progress(done, total);
                }
                if (!createdUrls.length) return { error: 'empty' };
                return { ok: true, count: done, playlists: createdUrls.length, url: createdUrls[0] ?? '' };
            }

            const tracks = parsePlaylistFile(result.filePaths[0]);
            if (!tracks.length) return { error: 'empty' };

            // case B: likes export -> put the likes back on the account (with playlist fallback)
            if (data?.kind === 'likes' || (data?.version === 1 && !playlistName)) {
                try {
                    const me = await scApiFetchJson(`https://api-v2.soundcloud.com/me?client_id=${clientId}`);
                    const uid = Number(me?.id);
                    if (!uid) throw new Error('no user id');
                    progress(0, tracks.length);
                    for (let i = 0; i < tracks.length; i++) {
                        await scApiFetchJson(
                            `https://api-v2.soundcloud.com/users/${uid}/likes/tracks/${tracks[i].id}?client_id=${clientId}`,
                            'PUT',
                        );
                        progress(i + 1, tracks.length);
                        if (i % 20 === 19) await new Promise((resolve) => setTimeout(resolve, 300));
                    }
                    return { ok: true, count: tracks.length, liked: true };
                } catch (error) {
                    // likes endpoint changed/shape unexpected -> drop into playlist creation below
                    console.warn('[import] likes restore failed, creating playlist instead:', error);
                }
            }

            // case C: plain track list -> one playlist (named after the input or the file)
            const title =
                (typeof playlistName === 'string' && playlistName.trim().slice(0, 100)) ||
                `Imported ${new Date().toISOString().slice(0, 10)}`;
            progress(0, tracks.length);
            const created = await createPlaylist(title, tracks);
            progress(tracks.length, tracks.length);
            return { ok: true, count: tracks.length, url: created.url, id: created.id };
        } catch (error) {
            return { error: String((error as Error)?.message ?? error) };
        }
    });
}

function setupMemoryPressureHandler() {
    if (memoryPressureHandlerRegistered) return;
    if (!isMac) return;
    memoryPressureHandlerRegistered = true;

    app.on('memory-pressure' as any, async (_event: unknown, details: unknown) => {
        const level = typeof details === 'string' ? details : 'unknown';
        console.warn(`Memory pressure detected (${level}). Clearing caches and history.`);

        if (contentView) {
            contentView.webContents.clearHistory();
        }

        const session = contentView?.webContents.session;
        if (!session) return;

        try {
            await session.clearCache();
        } catch (error) {
            console.warn('Failed to clear HTTP cache:', error);
        }

        try {
            await session.clearStorageData({ storages: ['cachestorage'] });
        } catch (error) {
            console.warn('Failed to clear Cache Storage:', error);
        }
    });
}

function setupThemeHandlers() {
    // load initial theme from store
    isDarkTheme = store.get('theme', 'dark') === 'dark';

    // send initial theme to all views
    if (headerView && headerView.webContents) {
        headerView.webContents.send('theme-changed', isDarkTheme);
    }
    if (settingsManager) {
        settingsManager.getView()?.webContents.send('theme-changed', isDarkTheme);
    }
    applyThemeToContent(isDarkTheme);

    // Listen for theme changes from settings or header
    ipcMain.on('setting-changed', (_, data) => {
        if (data.key === 'theme') {
            isDarkTheme = data.value === 'dark';
            store.set('theme', data.value);

            if (pluginService) {
                pluginService.notifyThemeChange(isDarkTheme);
            }

            // Update all views
            if (headerView && headerView.webContents) {
                headerView.webContents.send('theme-changed', isDarkTheme);
            }
            if (settingsManager) {
                settingsManager.getView()?.webContents.send('theme-changed', isDarkTheme);
            }
            applyThemeToContent(isDarkTheme);
        }
    });
}

function applyThemeToContent(isDark: boolean) {
    if (!contentView) return;

    const customThemeCSS = themeService.getCurrentCustomThemeCSS();
    const themeColors = themeService.getCurrentThemeColors();

    // Update theme colors for all UI components
    if (notificationManager) {
        notificationManager.setThemeColors(themeColors);
    }
    if (settingsManager) {
        settingsManager.setThemeColors(themeColors);
    }
    if (headerView && headerView.webContents) {
        headerView.webContents.send('theme-colors-changed', themeColors);
    }

    // fetch settings for component toggles
    const hidePromotions = store.get('hidePromotions', true);
    const hideEventsNearYou = store.get('hideEventsNearYou', true);
    const hideArtistUpsells = store.get('hideArtistUpsells', true);

    // /* @target all|content|header|settings */ ... /* @end */
    const sections = (function splitSections(css: string | null) {
        const res = { all: '', content: '', header: '', settings: '' } as Record<string, string>;
        if (!css) return res;
        const regex =
            /\/\*\s*@target\s+(all|content|header|settings)\s*\*\/[\s\S]*?(?=(\/\*\s*@target\s+(?:all|content|header|settings)\s*\*\/)|$)/gi;
        let match: RegExpExecArray | null;
        let any = false;
        while ((match = regex.exec(css)) !== null) {
            any = true;
            const block = match[0];
            const targetMatch = /@target\s+(all|content|header|settings)/i.exec(block);
            const target = (targetMatch?.[1] || '').toLowerCase();
            const body = block.replace(/^[\s\S]*?\*\//, '').trim();
            res[target] += (res[target] ? '\n' : '') + body;
        }
        if (!any) {
            // no markers: treat entire CSS as content
            res.content = css;
        }
        return res;
    })(customThemeCSS);

    const themeScript = `
        (function() {
            try {
                document.documentElement.classList.toggle('theme-light', !${isDark});
                document.documentElement.classList.toggle('theme-dark', ${isDark});
                document.body.classList.toggle('theme-light', !${isDark});
                document.body.classList.toggle('theme-dark', ${isDark});
                
                if (${isDark}) {
                    document.documentElement.style.setProperty('--background-base', '#121212');
                    document.documentElement.style.setProperty('--background-surface', '#212121');
                    document.documentElement.style.setProperty('--text-base', '#ffffff');
                } else {
                    document.documentElement.style.setProperty('--background-base', '#ffffff');
                    document.documentElement.style.setProperty('--background-surface', '#f2f2f2');
                    document.documentElement.style.setProperty('--text-base', '#333333');
                }
                
                const style = document.createElement('style');
                style.id = 'custom-scrollbar-style';
                style.textContent = \`
                    ::-webkit-scrollbar-button {
                        display: none;
                    }
                    
                    ::-webkit-scrollbar {
                        width: 8px;
                        height: 8px;
                        background-color: ${isDark ? 'rgba(255, 255, 255, 0.05)' : 'rgba(0, 0, 0, 0.05)'};
                    }
                    
                    ::-webkit-scrollbar-track {
                        background-color: transparent;
                    }
                    
                    ::-webkit-scrollbar-thumb {
                        background-color: ${isDark ? 'rgba(255, 255, 255, 0.2)' : 'rgba(0, 0, 0, 0.2)'};
                        border-radius: 4px;
                        transition: background-color 0.3s;
                    }
                    
                    ::-webkit-scrollbar-thumb:hover {
                        background-color: ${isDark ? 'rgba(255, 255, 255, 0.3)' : 'rgba(0, 0, 0, 0.3)'};
                    }
                    
                    ::-webkit-scrollbar-corner {
                        background-color: transparent;
                    }
                    
                    ${hidePromotions ? '.banner.m-promotion { display: none !important; }' : ''}
                    
                    ${hideEventsNearYou ? '.velvetCakeModule { display: none !important; }' : ''}
                    
					${hideArtistUpsells ? '.creatorSubscriptionsButton.header__creatorUpsell, .artistConnectItem.m-upsellNextPro, .dropdownMenu [href*="checkout.soundcloud.com"], .dropdownMenu *:has(> svg.profileMenu__icon path[fill="#F50"]), .spotlight:has(.spotlight__upsellBanner), .spotlight__upsellBanner, .spotlight__upsellCTA, .sidebarContent:has(.velvetCakeIframe), .artistConnectContainer .tileGallery__sliderPeekForward, .artistConnectContainer .tileGallery__sliderPeekBackward, .MuiBox-root:has(a[href*="getstarted/fan-support"]) { display: none !important; }' : ''}
                \`;
                
                const existingStyle = document.getElementById('custom-scrollbar-style');
                if (existingStyle) {
                    existingStyle.remove();
                }
                document.head.appendChild(style);
				
				// Handle iframe-based artist upsells
                if (window._artistUpsellInterval) clearInterval(window._artistUpsellInterval);
                window._artistUpsellInterval = setInterval(() => {
                    // Grab both Artist tools AND Sidebar modules iframes
                    document.querySelectorAll('iframe[title="Artist tools"], iframe[title="Sidebar modules"]').forEach(iframe => {
                        try {
                            const doc = iframe.contentDocument || iframe.contentWindow?.document;
                            const container = iframe.closest('.webiEmbeddedModuleContainer');
                            
                            if (container && doc) {
                                // inject CSS directly INSIDE iframe to hide waitlist card
                                if (!doc.getElementById('custom-iframe-style')) {
                                    const iframeStyle = doc.createElement('style');
                                    iframeStyle.id = 'custom-iframe-style';
                                    // notice single quotes so  evaluates to valid JS string
                                    iframeStyle.textContent = '${hideArtistUpsells ? '.MuiBox-root:has(a[href*="getstarted/fan-support"]) { display: none !important; }' : ''}';
                                    doc.head.appendChild(iframeStyle);
                                }

                                // 2. If we find a paywall lock, hide the entire parent wrapper
                                if (${hideArtistUpsells} && doc.querySelector('svg[aria-label="Paywalled feature"]')) {
                                    container.style.display = 'none';
                                } else {
                                    container.style.display = '';
                                }
                            }
                        } catch(e) {
                            // silently fail if iframe not fully loaded yet
                        }
                    });
                }, 1000);

                // apply custom theme CSS (content section + all) if available
                const contentCSS = \`${sections.all + (sections.all && sections.content ? '\n' : '') + sections.content || ''}\`;
                if (contentCSS.trim()) {
                    const customStyle = document.createElement('style');
                    customStyle.id = 'custom-theme-style';
                    customStyle.textContent = contentCSS;
                    
                    const existingCustomStyle = document.getElementById('custom-theme-style');
                    if (existingCustomStyle) {
                        existingCustomStyle.remove();
                    }
                    document.head.appendChild(customStyle);
                    console.log('Applied custom theme CSS');
                } else {
                    // Remove custom theme if none is selected
                    const existingCustomStyle = document.getElementById('custom-theme-style');
                    if (existingCustomStyle) {
                        existingCustomStyle.remove();
                        console.log('Removed custom theme CSS');
                    }
                }
            } catch(e) {
                console.error('Error applying theme:', e);
            }
        })();
    `;

    contentView.webContents.executeJavaScript(themeScript).catch(console.error);

    // inject into header & settings views using specific sections
    const headerCSS = sections.all + (sections.all && sections.header ? '\n' : '') + sections.header || '';
    if (headerView && headerView.webContents) {
        const headerScript = `
            (function(){
                try {
                    const css = \`${headerCSS}\`;
                    const id = 'custom-theme-style';
                    const existing = document.getElementById(id);
                    if (existing) existing.remove();
                    if (css.trim()){
                        const style = document.createElement('style');
                        style.id = id;
                        style.textContent = css;
                        document.head.appendChild(style);
                        console.log('Applied custom header theme CSS');
                    }
                } catch(e){ console.error('Header theme inject error:', e); }
            })();
        `;
        headerView.webContents.executeJavaScript(headerScript).catch(console.error);
    }

    if (settingsManager) {
        const settingsCSS = sections.all + (sections.all && sections.settings ? '\n' : '') + sections.settings || '';
        const settingsScript = `
            (function(){
                try {
                    const css = \`${settingsCSS}\`;
                    const id = 'custom-theme-style';
                    const existing = document.getElementById(id);
                    if (existing) existing.remove();
                    if (css.trim()){
                        const style = document.createElement('style');
                        style.id = id;
                        style.textContent = css;
                        document.head.appendChild(style);
                        console.log('Applied custom settings theme CSS');
                    }
                } catch(e){ console.error('Settings theme inject error:', e); }
            })();
        `;
        settingsManager.getView()?.webContents.executeJavaScript(settingsScript).catch(console.error);
    }
}

function initializeShortcuts() {
    if (!mainWindow || !contentView || !settingsManager) return;

    shortcutService.register('openSettings', 'F1', 'Open Settings', () => settingsManager.toggle());

    if (devMode) {
        shortcutService.register('devTools', 'F12', 'Open Developer Tools', () => {
            if (contentView) contentView.webContents.openDevTools();
        });
    }

    shortcutService.register('zoomIn', 'CommandOrControl+=', 'Zoom In', () => {
        if (!contentView) return;
        const zoomLevel = contentView.webContents.getZoomLevel();
        contentView.webContents.setZoomLevel(Math.min(zoomLevel + 1, 9));
    });

    shortcutService.register('zoomOut', 'CommandOrControl+-', 'Zoom Out', () => {
        if (!contentView) return;
        const zoomLevel = contentView.webContents.getZoomLevel();
        contentView.webContents.setZoomLevel(Math.max(zoomLevel - 1, -9));
    });

    shortcutService.register('zoomReset', 'CommandOrControl+0', 'Reset Zoom', () => {
        if (contentView) contentView.webContents.setZoomLevel(0);
    });

    shortcutService.register('goBack', 'CommandOrControl+B', 'Go Back', () => {
        if (contentView && contentView.webContents.navigationHistory.canGoBack()) {
            contentView.webContents.navigationHistory.goBack();
        }
    });

    shortcutService.register('goBackAlt', 'CommandOrControl+P', 'Go Back (Alternative)', () => {
        if (contentView && contentView.webContents.navigationHistory.canGoBack()) {
            contentView.webContents.navigationHistory.goBack();
        }
    });

    shortcutService.register('goForward', 'CommandOrControl+F', 'Go Forward', () => {
        if (contentView && contentView.webContents.navigationHistory.canGoForward()) {
            contentView.webContents.navigationHistory.goForward();
        }
    });

    shortcutService.register('goForwardAlt', 'CommandOrControl+N', 'Go Forward (Alternative)', () => {
        if (contentView && contentView.webContents.navigationHistory.canGoForward()) {
            contentView.webContents.navigationHistory.goForward();
        }
    });

    shortcutService.register('refresh', 'CommandOrControl+R', 'Refresh Page', () => {
        if (contentView) {
            if (headerView && headerView.webContents) {
                headerView.webContents.send('refresh-state-changed', true);
            }
            contentView.webContents.reload();
        }
    });

    console.log(`Initialized ${shortcutService.count} keyboard shortcuts`);
}

// app lifecycle handlers
app.on('ready', init);

app.on('window-all-closed', function () {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

app.on('activate', function () {
    if (mainWindow === null) {
        init();
    }
});

app.on('before-quit', () => {
    isQuitting = true;
    if (shortcutService) {
        shortcutService.destroy();
    }
    if (cacheService) {
        cacheService.flush();
    }
    if (prefetchService) {
        prefetchService.stop();
    }
    if (lyricsWindowManager) {
        lyricsWindowManager.destroy();
    }
    if (tray) {
        tray.destroy();
        tray = null;
    }
});

app.on('will-quit', () => {
    if (tray) {
        tray.destroy();
        tray = null;
    }
});

// focus window when second instance opened
app.on('second-instance', () => {
    if (!mainWindow) {
        return;
    }

    // when minimize to tray active, window is hidden
    if (!mainWindow.isVisible()) {
        mainWindow.show();
    }
    if (mainWindow.isMinimized()) {
        mainWindow.restore();
    }

    mainWindow.focus();
});

export function queueToastNotification(message: string) {
    if (mainWindow && notificationManager) {
        notificationManager.show(message);
    }
}

function setupTranslationHandlers() {
    ipcMain.handle('get-translations', () => {
        // every key that exists in en.json, translated into the current language
        const out: Record<string, string> = {};
        for (const key of Object.keys(enTranslations)) {
            out[key] = translationService.translate(key as any);
        }
        return out;
    });
}

function parseDurationToMs(time: string): number {
    if (!time) return 0;
    const isNegative = time.trim().startsWith('-');
    const raw = isNegative ? time.trim().slice(1) : time.trim();
    const parts = raw.split(':').map((p) => Number(p));
    let seconds = 0;
    for (const part of parts) {
        seconds = seconds * 60 + (isNaN(part) ? 0 : part);
    }
    const ms = seconds * 1000;
    return isNegative ? -ms : ms;
}

// setup audio event handler for track updates
function setupAudioHandler() {
    ipcMain.on('soundcloud:track-update', async (event, payload: unknown) => {
        if (!isTrustedSoundCloudSender(event)) {
            console.warn('Rejected track update from untrusted sender');
            return;
        }

        const update = validateTrackUpdatePayload(payload);
        if (!update) {
            console.warn('Rejected invalid track update payload');
            return;
        }

        const { data: result, reason } = update;

        if (devMode) {
            console.debug(`Track update received: ${reason}`);
        }

        lastTrackInfo = result;

        prefetchService?.onTrackUpdate(result);

        cacheService?.noteTrackInfo(result);

        // remember the permalink for "already heard" marks and tag open lists live
        if (result.url) {
            cacheService?.markPlayedUrl(result.url);
            try {
                const playedPath = new URL(result.url).pathname.split('?')[0];
                if (playedPath.startsWith('/')) {
                    contentView.webContents
                        .executeJavaScript(
                            `(window.__scPlayedAdd && window.__scPlayedAdd(${JSON.stringify(playedPath)}))`,
                        )
                        .catch(() => undefined);
                }
            } catch {
                // not an absolute url - nothing to mark
            }
        }

        if (pluginService) {
            pluginService.notifyTrackChange(result as unknown as Record<string, unknown>);
        }

        // Auto-show lyrics on track change when the feature is enabled —
        // the checkbox is a master switch, no toggling per track.
        if (result.title && result.author && result.duration) {
            const durationMs = parseDurationToMs(result.duration);
            if (durationMs > 0) {
                lyricsWindowManager.autoShow(result.title, result.author, durationMs);
            }
        }

        // Update lyrics time sync
        if (lyricsWindowManager.isVisible()) {
            if (result.elapsed) {
                const elapsedMs = parseDurationToMs(result.elapsed);
                lyricsWindowManager.updateTime(elapsedMs);
            }

            // Start/stop time updates based on playing state
            if (result.isPlaying) {
                lyricsWindowManager.startTimeUpdates();
            } else {
                lyricsWindowManager.stopTimeUpdates();
            }
        }

        // update services on track update
        if (result.title && result.author && result.duration) {
            await Promise.all([
                lastFmService.updateTrackInfo(
                    {
                        title: result.title,
                        author: result.author,
                        duration: result.duration,
                        elapsed: result.elapsed,
                    },
                    result.isPlaying,
                ),
                webhookService.updateTrackInfo(
                    {
                        title: result.title,
                        author: result.author,
                        duration: result.duration,
                        url: result.url,
                        artwork: result.artwork,
                        elapsed: result.elapsed,
                    },
                    result.isPlaying,
                ),
                presenceService.updatePresence(result),
            ]);
        } else {
            await presenceService.updatePresence(result);
        }

        // update rich presence preview in settings (with the exact strings Discord will show)
        if (settingsManager) {
            settingsManager.getView()?.webContents.send('presence-preview-update', {
                ...result,
                rpcPreview: presenceService.getPreviewInfo(result),
            });
        }

        if (thumbarService) {
            thumbarService.updateThumbarButtons(mainWindow, result.isPlaying, result.isLiked, contentView);
        }
    });
}
