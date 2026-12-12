import { BrowserWindow, ipcMain, screen } from 'electron';
import * as path from 'path';
import type ElectronStore = require('electron-store');
import { LRCLibService, type LyricsResult } from './lrcLibService';

export class LyricsWindowManager {
    private window: BrowserWindow | null = null;
    private lrcLibService: LRCLibService;
    private store: ElectronStore;
    private currentLyrics: LyricsResult | null = null;
    private updateInterval: NodeJS.Timeout | null = null;
    private currentTrackKey: string = '';
    private handledTrackKey: string = '';
    private currentTrack: { trackName: string; artistName: string; duration: number } | null = null;
    private lastPayload: unknown = undefined;
    private lastKnownTime: number = 0;
    private lastUpdateTimestamp: number = 0;
    private topmostTimer: NodeJS.Timeout | null = null;

    constructor(
        userDataPath: string,
        store: ElectronStore,
        private notFoundText: () => string = () => 'Lyrics not found',
        private unsyncedText: () => string = () => 'Not synced',
        private maybeText: () => string = () => 'Maybe:',
    ) {
        this.store = store;
        this.lrcLibService = new LRCLibService(userDataPath);
        this.setupIPC();
    }

    /** Debug log switch — disabled; empty body keeps call sites for future debugging. */
    private dbg(_msg: string): void {
        // logging off
    }

    private setupIPC(): void {
        ipcMain.on('lyrics:close', () => {
            this.hide();
        });

        // User clicked a "maybe it's this one" candidate in the renderer
        ipcMain.handle('lyrics:pick', async (_event, payload: { id?: number }) => {
            const id = Number(payload && payload.id);
            const track = this.currentTrack;
            if (!id || !track) {
                this.sendPayload({ lines: [], source: 'error' });
                return { ok: false };
            }
            try {
                const lyrics = await this.lrcLibService.getLyricsById(
                    id,
                    track.trackName,
                    track.artistName,
                    track.duration,
                );
                if (lyrics && lyrics.lines.length > 0) {
                    this.currentLyrics = lyrics;
                    this.sendPayload(lyrics);
                    return { ok: true };
                }
                this.currentLyrics = null;
                this.sendPayload({ lines: [], source: 'error' });
                return { ok: false };
            } catch (error) {
                console.error('[Lyrics] pick failed:', error);
                this.currentLyrics = null;
                this.sendPayload({ lines: [], source: 'error' });
                return { ok: false };
            }
        });
    }

    public async show(focus = true): Promise<void> {
        if (this.window) {
            this.window.show();
            if (focus) this.window.focus();
            return;
        }

        const bounds = this.store.get('lyricsWindowBounds', {
            width: 500,
            height: 700,
            x: undefined,
            y: undefined,
        }) as { width: number; height: number; x?: number; y?: number };

        // Position on the right side of the primary display if no saved position
        if (bounds.x === undefined || bounds.y === undefined) {
            const primaryDisplay = screen.getPrimaryDisplay();
            const { width: screenWidth, height: screenHeight } = primaryDisplay.workAreaSize;
            bounds.x = screenWidth - bounds.width - 20;
            bounds.y = Math.floor((screenHeight - bounds.height) / 2);
        }

        const alwaysOnTop = this.store.get('lyricsAlwaysOnTop', true) as boolean;
        const opacity = (this.store.get('lyricsOpacity', 100) as number) / 100;

        this.window = new BrowserWindow({
            width: bounds.width,
            height: bounds.height,
            x: bounds.x,
            y: bounds.y,
            minWidth: 300,
            minHeight: 400,
            frame: false,
            // Transparent window: the renderer paints the #242424 background,
            // so the CSS fade on <body> fades the WHOLE window smoothly
            // (an opaque window background made the fade invisible/janky).
            transparent: true,
            alwaysOnTop,
            skipTaskbar: true,
            opacity,
            show: false,
            webPreferences: {
                preload: path.join(__dirname, 'lyricsPreload.js'),
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: false,
            },
        });

        // Windows can demote a topmost window (other topmost apps etc.) —
        // re-assert it periodically so the lyrics window never sinks behind
        // everything and becomes unreachable (it has no taskbar icon).
        this.startTopmostGuard();

        // Show as soon as content loads, then replay the last lyrics payload —
        // messages sent before the renderer is ready are lost, which used to
        // leave the window stuck on "Loading lyrics...".
        this.window.webContents.on('did-finish-load', () => {
            this.window?.show();
            this.reassertTopmost();
            this.pushSettings();
            if (this.lastPayload !== undefined) {
                this.sendPayload(this.lastPayload);
            }
        });

        this.window.loadFile(path.join(__dirname, 'lyrics.html'));

        this.window.on('close', () => {
            if (this.window) {
                const bounds = this.window.getBounds();
                this.store.set('lyricsWindowBounds', bounds);
            }
            this.stopTimeUpdates();
            this.stopTopmostGuard();
            this.window = null;
        });
    }

    private startTopmostGuard(): void {
        this.stopTopmostGuard();
        this.topmostTimer = setInterval(() => this.reassertTopmost(), 3000);
    }

    private stopTopmostGuard(): void {
        if (this.topmostTimer) {
            clearInterval(this.topmostTimer);
            this.topmostTimer = null;
        }
    }

    private reassertTopmost(): void {
        if (!this.window || this.window.isDestroyed()) return;
        try {
            const flag = !!this.store.get('lyricsAlwaysOnTop', true);
            this.window.setAlwaysOnTop(flag, flag ? 'screen-saver' : 'normal');
        } catch {
            // window may be closing
        }
    }

    public hide(): void {
        if (this.window) {
            this.window.close();
        }
    }

    /**
     * Auto mode for track changes: open the window (without stealing focus)
     * and search for lyrics — only once per track, so a manual close or the
     * "not found" auto-hide is not undone by the next play/pause event.
     */
    public async autoShow(trackName: string, artistName: string, duration: number): Promise<void> {
        if (!this.store.get('lyricsEnabled', false)) return;
        const trackKey = `${trackName}|${artistName}|${duration}`;
        if (trackKey === this.handledTrackKey) return;
        this.handledTrackKey = trackKey;
        await this.show(false);
        await this.loadLyrics(trackName, artistName, duration);
    }

    /**
     * Send a payload to the renderer, remembering it for replays.
     * A "not found" payload carries `hideAfter` (ms) — the renderer runs the
     * timer and the CSS fade itself, so the main process never touches
     * window opacity frame by frame (that used to stutter on Windows).
     */
    private sendPayload(payload: unknown): void {
        if (payload && typeof payload === 'object' && (payload as { notFound?: boolean }).notFound) {
            const delaySec = Number(this.store.get('lyricsHideDelay', 2)) || 2;
            (payload as { hideAfter?: number }).hideAfter = Math.max(0.1, delaySec) * 1000;
        }
        this.lastPayload = payload;
        this.window?.webContents.send('lyrics:update', payload);
    }

    /** Live-apply appearance settings from the store to the open window. */
    public applySettings(): void {
        if (!this.window) return;
        try {
            const opacity = (this.store.get('lyricsOpacity', 100) as number) / 100;
            this.window.setOpacity(Math.min(1, Math.max(0.2, opacity)));
            this.reassertTopmost();
            this.pushSettings();
        } catch (error) {
            console.error('[Lyrics] applySettings failed:', error);
        }
    }

    private pushSettings(): void {
        const fontSize = this.store.get('lyricsFontSize', 18) as number;
        this.window?.webContents.send('lyrics:settings', { fontSize });
    }

    public toggle(): void {
        if (this.window && this.window.isVisible()) {
            this.hide();
        } else {
            this.show();
        }
    }

    public isVisible(): boolean {
        return this.window !== null && this.window.isVisible();
    }

    public async loadLyrics(trackName: string, artistName: string, duration: number): Promise<void> {
        // Create unique key for this track
        const trackKey = `${trackName}|${artistName}|${duration}`;
        this.currentTrack = { trackName, artistName, duration };
        this.dbg(`loadLyrics '${artistName} - ${trackName}' key=${trackKey}`);

        // Skip if same track is already loaded
        if (trackKey === this.currentTrackKey) {
            this.dbg('skip: same track already loaded');
            return;
        }

        this.currentTrackKey = trackKey;

        // Send loading state with track info
        this.sendPayload({ loading: true, trackName, artistName });

        try {
            const lyrics = await this.lrcLibService.getLyrics(trackName, artistName, duration);

            // Check if track changed during fetch
            if (trackKey !== this.currentTrackKey) {
                this.dbg('discard: track changed during fetch');
                return; // Track changed, discard result
            }

            if (lyrics && lyrics.lines.length > 0) {
                this.dbg(`branch: LYRICS source=${lyrics.source} synced=${lyrics.synced} lines=${lyrics.lines.length}`);
                this.currentLyrics = lyrics;
                // Plain (Genius) text carries the localized "not synced" badge
                this.sendPayload(
                    lyrics.synced === false ? { ...lyrics, unsyncedMessage: this.unsyncedText() } : lyrics,
                );
                return;
            }

            // Neither LRCLib nor Genius had text — offer candidates to pick from
            const candidates = await this.lrcLibService.getCandidates(trackName, artistName, duration);
            if (trackKey !== this.currentTrackKey) {
                return;
            }

            if (candidates.length > 0) {
                this.dbg(`branch: CANDIDATES count=${candidates.length}`);
                this.currentLyrics = null;
                this.sendPayload({ candidates, messages: { title: this.maybeText() } });
                return;
            }

            this.dbg('branch: NOT FOUND (auto-hide scheduled)');
            this.currentLyrics = null;
            this.sendPayload({
                notFound: true,
                trackName,
                artistName,
                message: this.notFoundText(),
            });
        } catch (error) {
            console.error('Failed to load lyrics:', error);
            this.dbg(`branch: ERROR ${(error as Error).message}`);
            if (trackKey !== this.currentTrackKey) return;
            this.currentLyrics = null;
            this.sendPayload({ lines: [], source: 'error' });
        }
    }

    public updateTime(currentTimeMs: number): void {
        this.lastKnownTime = currentTimeMs;
        this.lastUpdateTimestamp = Date.now();

        if (this.window && this.currentLyrics) {
            this.window.webContents.send('lyrics:time-update', currentTimeMs);
        }
    }

    public startTimeUpdates(): void {
        this.stopTimeUpdates();

        this.updateInterval = setInterval(() => {
            // Calculate elapsed time since last update
            const elapsed = Date.now() - this.lastUpdateTimestamp;
            const currentTime = this.lastKnownTime + elapsed;

            if (this.window && this.currentLyrics) {
                this.window.webContents.send('lyrics:time-update', currentTime);
            }
        }, 100);
    }

    public stopTimeUpdates(): void {
        if (this.updateInterval) {
            clearInterval(this.updateInterval);
            this.updateInterval = null;
        }
    }

    public destroy(): void {
        this.stopTimeUpdates();
        this.stopTopmostGuard();
        if (this.window) {
            this.window.close();
            this.window = null;
        }
    }
}
