import { app, ipcMain, Notification, shell, type BrowserView } from 'electron';
import * as crypto from 'crypto';
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, watch, mkdirSync } from 'fs';
import path, { join, basename, extname } from 'path';
import type ElectronStore from 'electron-store';
import { EventEmitter } from 'events';
import { parseMetadata, type FileMetadata } from '../utils/metadataParser';
import { Script, createContext, type Context } from 'vm';

export interface PluginInfo {
    id: string;
    filePath: string;
    metadata: FileMetadata;
    enabled: boolean;
}

interface PluginRuntime {
    context: Context;
    exports: PluginExports;
}

interface PluginExports {
    onEnable?: () => void;
    onDisable?: () => void;
    onTrackChange?: (track: Record<string, unknown>) => void;
    onThemeChange?: (isDark: boolean) => void;
    contentScript?: () => string;
}

export class PluginService {
    private store: ElectronStore;
    private plugins: Map<string, PluginInfo> = new Map();
    private runtimes: Map<string, PluginRuntime> = new Map();
    private pluginsPath: string;
    private emitter = new EventEmitter();
    private stopWatching?: () => void;
    private contentView: BrowserView | null = null;
    private lastTrack: Record<string, unknown> | null = null;
    private notifyImageResolver?: (url: string) => Promise<Electron.NativeImage | null>;

    constructor(store: ElectronStore) {
        this.store = store;
        // assign dynamic environment path
        this.pluginsPath = this.getPluginsPath();
        this.ensurePluginsDirectory();
        this.scanPlugins();
        this.setupIpcHandlers();
        this.startWatching();
        this.enableSavedPlugins();
    }

    private ensurePluginsDirectory(): void {
        try {
            if (!existsSync(this.pluginsPath)) {
                mkdirSync(this.pluginsPath, { recursive: true });
            }
            this.seedBundledPlugins();
        } catch (error) {
            console.error('Failed to create plugins directory:', error);
        }
    }

    /** Hashes of previously bundled plugin versions we are allowed to auto-upgrade. */
    private static readonly KNOWN_OLD_PLUGIN_HASHES: Record<string, string[]> = {
        'track-toast.js': ['A5319C7A194379612EFAEBD62CC2153508309E77B2CC7D8212F3AA3CF2819F4F'],
    };

    /** Copies bundled example plugins into the user plugins folder on first run. */
    private seedBundledPlugins(): void {
        try {
            const bundledDir = app.isPackaged
                ? join(process.resourcesPath, 'assets', 'plugins')
                : join(app.getAppPath(), 'assets', 'plugins');
            if (!existsSync(bundledDir)) return;
            const existing = readdirSync(this.pluginsPath).filter((f) => extname(f).toLowerCase() === '.js');
            if (existing.length > 0) {
                // not a fresh folder anymore: only auto-upgrade bundled plugins the user never touched
                for (const file of readdirSync(bundledDir)) {
                    if (extname(file).toLowerCase() !== '.js') continue;
                    const dest = join(this.pluginsPath, file);
                    if (!existsSync(dest)) continue;
                    try {
                        const currentHash = crypto
                            .createHash('sha256')
                            .update(readFileSync(dest))
                            .digest('hex')
                            .toUpperCase();
                        const newContent = readFileSync(join(bundledDir, file));
                        const newHash = crypto.createHash('sha256').update(newContent).digest('hex').toUpperCase();
                        if (
                            PluginService.KNOWN_OLD_PLUGIN_HASHES[file]?.includes(currentHash) &&
                            currentHash !== newHash
                        ) {
                            writeFileSync(dest, newContent);
                            console.log(`Upgraded bundled plugin to the new version: ${file}`);
                        }
                    } catch {
                        // ignore single plugin upgrade failure
                    }
                }
                return;
            }
            for (const file of readdirSync(bundledDir)) {
                if (extname(file).toLowerCase() !== '.js') continue;
                try {
                    writeFileSync(join(this.pluginsPath, file), readFileSync(join(bundledDir, file), 'utf-8'));
                    console.log(`Seeded bundled plugin: ${file}`);
                } catch {
                    // ignore single plugin copy failure
                }
            }
        } catch (error) {
            console.error('Failed to seed bundled plugins:', error);
        }
    }

    private scanPlugins(): void {
        try {
            if (!existsSync(this.pluginsPath)) return;

            const enabledMap = (this.store.get('enabledPlugins', {}) as Record<string, boolean>) || {};
            const files = readdirSync(this.pluginsPath);

            for (const file of files) {
                const filePath = join(this.pluginsPath, file);
                const stat = statSync(filePath);

                if (!stat.isFile() || extname(file).toLowerCase() !== '.js') continue;

                try {
                    const source = readFileSync(filePath, 'utf-8');
                    const metadata = parseMetadata(source, 'js');
                    const id = basename(file, '.js');

                    if (!metadata.name) metadata.name = id;

                    this.plugins.set(id, {
                        id,
                        filePath,
                        metadata,
                        enabled: !!enabledMap[id],
                    });
                } catch (error) {
                    console.error(`Failed to load plugin ${file}:`, error);
                }
            }
        } catch (error) {
            console.error('Failed to scan plugins:', error);
        }
    }

    private startWatching(): void {
        try {
            if (!existsSync(this.pluginsPath)) return;
            if (this.stopWatching) {
                this.stopWatching();
                this.stopWatching = undefined;
            }

            const watcher = watch(this.pluginsPath, { persistent: true }, (_eventType, filename) => {
                if (!filename || extname(filename).toLowerCase() !== '.js') return;
                Promise.resolve().then(() => this.refreshPlugins());
            });

            this.stopWatching = () => {
                try {
                    watcher.close();
                } catch {}
            };
        } catch (error) {
            console.error('Failed to watch plugins folder:', error);
        }
    }

    private enableSavedPlugins(): void {
        for (const [id, plugin] of this.plugins) {
            if (plugin.enabled) {
                this.activatePlugin(id);
            }
        }
    }

    private activatePlugin(id: string): boolean {
        const plugin = this.plugins.get(id);
        if (!plugin) return false;

        try {
            if (this.runtimes.has(id)) return true;

            const source = readFileSync(plugin.filePath, 'utf-8');
            const pluginExports: PluginExports = {};

            const sandbox = {
                module: { exports: pluginExports },
                exports: pluginExports,
                console: {
                    log: (...args: unknown[]) => console.log(`[plugin:${id}]`, ...args),
                    warn: (...args: unknown[]) => console.warn(`[plugin:${id}]`, ...args),
                    error: (...args: unknown[]) => console.error(`[plugin:${id}]`, ...args),
                },
                setTimeout,
                clearTimeout,
                setInterval,
                clearInterval,
                // real capabilities for plugin authors
                notify: async (title: unknown, body: unknown, imageUrl?: unknown) => {
                    try {
                        let icon: Electron.NativeImage | undefined;
                        const url = String(imageUrl ?? '').trim();
                        if (url && this.notifyImageResolver) {
                            const resolved = await this.notifyImageResolver(url).catch(() => null);
                            if (resolved) icon = resolved;
                        }
                        new Notification({
                            title: String(title ?? 'SoundCloud').slice(0, 80),
                            body: String(body ?? '').slice(0, 250),
                            ...(icon ? { icon } : {}),
                            silent: true,
                        }).show();
                    } catch (error) {
                        console.error(`[plugin:${id}] notify failed:`, error);
                    }
                },
                getTrackInfo: () => this.lastTrack,
                openExternal: (url: unknown) => {
                    const value = String(url ?? '');
                    if (/^https:\/\//i.test(value)) shell.openExternal(value);
                },
            };

            const context = createContext(sandbox);
            const script = new Script(source, { filename: plugin.filePath });
            script.runInContext(context);

            const resolved = sandbox.module.exports || sandbox.exports;
            this.runtimes.set(id, { context, exports: resolved });

            try {
                resolved.onEnable?.();
            } catch (e) {
                console.error(`[plugin:${id}] onEnable error:`, e);
            }

            this.injectContentScript(id, resolved);

            return true;
        } catch (error) {
            console.error(`Failed to activate plugin ${id}:`, error);
            return false;
        }
    }

    private deactivatePlugin(id: string): void {
        const runtime = this.runtimes.get(id);
        if (!runtime) return;

        try {
            runtime.exports.onDisable?.();
        } catch (e) {
            console.error(`[plugin:${id}] onDisable error:`, e);
        }

        this.removeContentScript(id);
        this.runtimes.delete(id);
    }

    private injectContentScript(id: string, exports: PluginExports): void {
        if (!this.contentView) return;

        let code: string | undefined;
        try {
            code = exports.contentScript?.();
        } catch (e) {
            console.error(`[plugin:${id}] contentScript() error:`, e);
            return;
        }
        if (!code || !code.trim()) return;

        const escaped = code.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$/g, '\\$');
        const wrapped = `
            (function(){
                try {
                    var existing = document.getElementById('scrpc-plugin-${id}');
                    if (existing) existing.remove();
                    var s = document.createElement('script');
                    s.id = 'scrpc-plugin-${id}';
                    s.textContent = \`${escaped}\`;
                    document.head.appendChild(s);
                } catch(e) { console.error('[plugin:${id}] inject error:', e); }
            })();
        `;

        this.contentView.webContents.executeJavaScript(wrapped).catch((e: Error) => {
            console.error(`[plugin:${id}] content script injection failed:`, e);
        });
    }

    private removeContentScript(id: string): void {
        if (!this.contentView) return;

        const cleanup = `
            (function(){
                var el = document.getElementById('scrpc-plugin-${id}');
                if (el) el.remove();
                if (window.__scrpc_cleanup_${id.replace(/[^a-zA-Z0-9_]/g, '_')}) {
                    try { window.__scrpc_cleanup_${id.replace(/[^a-zA-Z0-9_]/g, '_')}(); } catch(e) {}
                    delete window.__scrpc_cleanup_${id.replace(/[^a-zA-Z0-9_]/g, '_')};
                }
            })();
        `;

        this.contentView.webContents.executeJavaScript(cleanup).catch(() => {});
    }

    public setContentView(view: BrowserView): void {
        this.contentView = view;
    }

    /** main wires this to the artwork cache so notify() can show cover art */
    public setNotifyImageResolver(resolver: (url: string) => Promise<Electron.NativeImage | null>): void {
        this.notifyImageResolver = resolver;
    }

    public injectAllContentScripts(): void {
        for (const [id, runtime] of this.runtimes) {
            this.injectContentScript(id, runtime.exports);
        }
    }

    private persistEnabledState(): void {
        const map: Record<string, boolean> = {};
        for (const [id, plugin] of this.plugins) {
            if (plugin.enabled) map[id] = true;
        }
        this.store.set('enabledPlugins', map);
    }

    public setPluginEnabled(id: string, enabled: boolean): boolean {
        const plugin = this.plugins.get(id);
        if (!plugin) return false;

        plugin.enabled = enabled;
        this.persistEnabledState();

        if (enabled) {
            return this.activatePlugin(id);
        } else {
            this.deactivatePlugin(id);
            return true;
        }
    }

    public getPlugins(): PluginInfo[] {
        return Array.from(this.plugins.values());
    }

    public refreshPlugins(): void {
        const previouslyEnabled = new Set<string>();
        for (const [id, plugin] of this.plugins) {
            if (plugin.enabled) previouslyEnabled.add(id);
        }

        for (const id of this.runtimes.keys()) {
            this.deactivatePlugin(id);
        }

        this.plugins.clear();
        this.scanPlugins();

        for (const id of previouslyEnabled) {
            const plugin = this.plugins.get(id);
            if (plugin) {
                plugin.enabled = true;
                this.activatePlugin(id);
            }
        }

        this.persistEnabledState();
        this.emitter.emit('plugins-changed');
    }

    public notifyTrackChange(track: Record<string, unknown>): void {
        this.lastTrack = { ...track };
        for (const [id, runtime] of this.runtimes) {
            try {
                runtime.exports.onTrackChange?.({ ...track });
            } catch (e) {
                console.error(`[plugin:${id}] onTrackChange error:`, e);
            }
        }
    }

    public notifyThemeChange(isDark: boolean): void {
        for (const [id, runtime] of this.runtimes) {
            try {
                runtime.exports.onThemeChange?.(isDark);
            } catch (e) {
                console.error(`[plugin:${id}] onThemeChange error:`, e);
            }
        }
    }

    public getPluginsPath(): string {
        // route dev mode to workspace folder &&& production mode to user profile
        return app.isPackaged ? path.join(app.getPath('userData'), 'plugins') : path.join(process.cwd(), 'plugins');
    }

    public onPluginsChanged(listener: () => void): () => void {
        this.emitter.on('plugins-changed', listener);
        return () => this.emitter.off('plugins-changed', listener);
    }

    private setupIpcHandlers(): void {
        ipcMain.handle('get-plugins', () => {
            return this.getPlugins().map((p) => ({
                id: p.id,
                metadata: p.metadata,
                enabled: p.enabled,
            }));
        });

        ipcMain.handle('set-plugin-enabled', (_, id: string, enabled: boolean) => {
            return this.setPluginEnabled(id, enabled);
        });

        ipcMain.handle('get-plugins-folder-path', () => {
            return this.pluginsPath;
        });

        ipcMain.handle('refresh-plugins', () => {
            this.refreshPlugins();
            return this.getPlugins().map((p) => ({
                id: p.id,
                metadata: p.metadata,
                enabled: p.enabled,
            }));
        });
    }
}
