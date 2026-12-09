import type ElectronStore = require('electron-store');
import { ActivityType } from 'discord-api-types/v10';
import { Client as DiscordClient, SetActivity } from '@xhayper/discord-rpc';
import { TranslationService } from './translationService';
import { normalizeTrackInfo } from '../utils/trackParser';
import type { TrackInfo } from '../types';

export interface Info {
    rpc: DiscordClient;
    ready: boolean;
    autoReconnect: boolean;
}

export class PresenceService {
    private store: ElectronStore;
    private info: Info;
    private displayWhenIdling: boolean;
    private displaySCSmallIcon: boolean;
    private displayButtons: boolean;
    private translationService: TranslationService;
    private logger?: (message: string) => void;
    private lastSentKey = '';
    private lastSentAt = 0;

    constructor(store: ElectronStore, translationService: TranslationService, logger?: (message: string) => void) {
        this.store = store;
        this.displayWhenIdling = store.get('displayWhenIdling', false) as boolean;
        this.displaySCSmallIcon = store.get('displaySCSmallIcon', false) as boolean;
        this.displayButtons = store.get('displayButtons', false) as boolean;
        this.translationService = translationService;
        this.logger = logger;

        this.info = {
            rpc: new DiscordClient({
                clientId: '1090770350251458592',
            }),
            ready: false,
            autoReconnect: true,
        };

        this.info.rpc.login().catch(console.error);
    }

    private log(message: string): void {
        try {
            this.logger?.(message);
        } catch {
            // logging is best-effort
        }
    }

    private parseTimeToMs(time: string): number {
        if (!time) return 0;
        const isNegative = time.trim().startsWith('-');
        const raw = isNegative ? time.trim().slice(1) : time.trim();
        const parts = raw.split(':').map((p) => Number(p));
        // Support H:MM:SS or MM:SS
        let seconds = 0;
        for (const part of parts) {
            seconds = seconds * 60 + (isNaN(part) ? 0 : part);
        }
        const ms = seconds * 1000;
        return isNegative ? -ms : ms;
    }

    private sanitizeSingleLine(value: string, max = 120): string {
        return String(value ?? '')
            .replace(/[\r\n]+/g, ' ')
            .trim()
            .slice(0, max);
    }

    private renderTemplate(template: string, info: Record<string, string>): string {
        const tpl = this.sanitizeSingleLine(template);
        if (!tpl) return '';
        return this.sanitizeSingleLine(
            tpl
                .replaceAll('{title}', info.title ?? '')
                .replaceAll('{artist}', info.artist ?? '')
                .replaceAll('{author}', info.artist ?? '')
                .replaceAll('{elapsed}', info.elapsed ?? '')
                .replaceAll('{duration}', info.duration ?? '')
                .replaceAll('{url}', info.url ?? '')
                .replaceAll('{volume}', info.volume ?? '')
                .replace(/\s{2,}/g, ' '),
            128,
        );
    }

    /**
     * Everything Discord will display for a track, computed once per state:
     * shared between the actual RPC sender and the settings preview so the
     * preview always shows exactly what Discord users will see.
     */
    buildDisplay(trackInfo: TrackInfo): {
        details: string;
        state: string;
        largeImageKey?: string;
        largeImageText?: string;
        smallImageKey?: string;
        smallImageText?: string;
        buttons: Array<{ label: string; url: string }>;
        startTimestamp?: number;
        endTimestamp?: number;
        progressType: 'bar' | 'text' | 'none';
    } {
        const normalizedTrack = normalizeTrackInfo(
            trackInfo.title,
            trackInfo.author,
            this.store.get('trackParserEnabled', true) as boolean,
        );
        const hideTitles = !!this.store.get('rpcHideTitles', false);

        let details: string;
        let state: string;
        if (hideTitles) {
            details = this.translationService.translate('listeningToSoundcloud');
            state = '';
        } else {
            const info = {
                title: normalizedTrack.track,
                artist: normalizedTrack.artist,
                elapsed: trackInfo.elapsed,
                duration: trackInfo.duration,
                url: trackInfo.url,
                volume:
                    typeof trackInfo.volume === 'number' && trackInfo.volume >= 0
                        ? `${Math.round(trackInfo.volume * 100)}%`
                        : '',
            };
            
            details =
                this.renderTemplate(String(this.store.get('rpcDetailsTemplate', '')), info) || normalizedTrack.track;
            state = this.renderTemplate(String(this.store.get('rpcStateTemplate', '')), info) || normalizedTrack.artist;
            
            // the parser couldn't split the page title and it already holds the artist:
            // showing the artist as a second line would duplicate it — drop it
            const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
            if (state && !this.store.get('rpcStateTemplate') && norm(details).includes(norm(state))) {
                state = '';
            }
        }

        let progressType = String(this.store.get('rpcProgressType', 'bar')) as 'bar' | 'text' | 'none';
        if (!['bar', 'text', 'none'].includes(progressType)) progressType = 'bar';

        const elapsedMilliseconds = Math.max(0, this.parseTimeToMs(trackInfo.elapsed));
        const parsedTotal = this.parseTimeToMs(trackInfo.duration);
        const totalMilliseconds = parsedTotal < 0 ? elapsedMilliseconds + Math.abs(parsedTotal) : parsedTotal;

        let startTimestamp: number | undefined;
        let endTimestamp: number | undefined;
        if (progressType === 'bar' && totalMilliseconds > 0) {
            const now = Date.now();
            startTimestamp = now - elapsedMilliseconds;
            endTimestamp = startTimestamp + totalMilliseconds;
            // Discord rejects the whole packet when timestamps are junk
            if (!Number.isFinite(startTimestamp) || !Number.isFinite(endTimestamp) || endTimestamp <= startTimestamp) {
                startTimestamp = now;
                endTimestamp = now + totalMilliseconds;
            }
        }
        if (progressType === 'text' && trackInfo.elapsed && trackInfo.duration) {
            state = this.sanitizeSingleLine(
                `${state} · ${trackInfo.elapsed} / ${trackInfo.duration.replace(/^-/, '')}`,
                128,
            );
        }

        // large image: full artwork / SoundCloud logo / nothing.
        // (external https URLs don't render as RPC images -> the url mode is gone)
        let imageType = String(this.store.get('rpcImageType', 'artwork'));
        if (!['artwork', 'logo', 'none'].includes(imageType)) imageType = 'artwork';
        let largeImageKey: string | undefined;
        if (imageType === 'artwork' && trackInfo.artwork) {
            largeImageKey = trackInfo.artwork.replace('50x50.', '500x500.');
        } else if (imageType === 'logo') {
            largeImageKey = 'soundcloud-logo';
        }

        const buttons: Array<{ label: string; url: string }> = [];
        if (this.displayButtons) {
            if (trackInfo.url) {
                buttons.push({ label: this.translationService.translate('listenOnSoundcloud'), url: trackInfo.url });
            }
            const label = this.sanitizeSingleLine(String(this.store.get('rpcCustomButtonLabel', '')), 32);
            const url = this.sanitizeSingleLine(String(this.store.get('rpcCustomButtonUrl', '')), 400);
            if (label && /^https:\/\//.test(url) && buttons.length < 2) {
                buttons.push({ label, url });
            }
        }

        return {
            details,
            state,
            largeImageKey,
            // largeImageText intentionally NOT set: current Discord clients render
            // it as a visible line, which duplicates the artist/state line
            smallImageKey: this.displaySCSmallIcon ? 'soundcloud-logo' : undefined,
            smallImageText: this.displaySCSmallIcon ? 'SoundCloud' : undefined,
            buttons,
            startTimestamp,
            endTimestamp,
            progressType,
        };
    }

    /** Same display info for the settings preview ("what Discord will show"). */
    getPreviewInfo(
        trackInfo: TrackInfo,
    ): (ReturnType<PresenceService['buildDisplay']> & { playing: true }) | { playing: false; idleLabel: string } {
        if (trackInfo.isPlaying && trackInfo.title) {
            return { playing: true, ...this.buildDisplay(trackInfo) };
        }
        const idle = this.sanitizeSingleLine(String(this.store.get('rpcIdleText', '')), 60);
        return { playing: false, idleLabel: idle || this.translationService.translate('paused') };
    }

    async updatePresence(trackInfo: TrackInfo): Promise<void> {
        try {
            if (!this.store.get('discordRichPresence')) {
                this.clearActivity();
                return;
            }

            if (trackInfo.isPlaying) {
                if (!trackInfo.title || !trackInfo.author) {
                    console.log('Incomplete track info:', trackInfo);
                    return;
                }

                const display = this.buildDisplay(trackInfo);

                // Discord IPC chokes on per-second activity pushes: resend only
                // when the track or the rendered output actually changes.
                // Volume is stripped from the key: dragging the volume slider must
                // not break the throttle (updates still land within the window).
                const volumeStr =
                    typeof trackInfo.volume === 'number' && trackInfo.volume >= 0
                        ? `${Math.round(trackInfo.volume * 100)}%`
                        : '';
                const stripVolume = (s: string) => (volumeStr ? s.split(volumeStr).join('{v}') : s);
                const dedupeKey = [
                    trackInfo.title,
                    trackInfo.author,
                    trackInfo.url,
                    trackInfo.duration,
                    stripVolume(display.details),
                    stripVolume(display.state),
                    display.largeImageKey,
                ].join('|');
                if (dedupeKey === this.lastSentKey && Date.now() - this.lastSentAt < 15000) {
                    return;
                }
                this.lastSentKey = dedupeKey;
                this.lastSentAt = Date.now();

                if (!this.info.rpc.isConnected) {
                    if (await !this.info.rpc.login().catch(console.error)) {
                        return;
                    }
                }

                // last-line defense: the two activity lines must never print the same text,
                // whatever the page title/parser/template produced
                const finalDetails = this.shortenString(display.details);
                let finalState = this.shortenString(display.state);
                const similar = (a: string, b: string) => {
                    const n = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
                    return !!a && !!b && (n(a) === n(b) || n(a).includes(n(b)));
                };
                if (similar(finalDetails, finalState)) finalState = '';

                const activity: SetActivity = {
                    type: ActivityType.Listening,
                    details: `${finalDetails}${finalDetails.length < 2 ? '⠀⠀' : ''}`,
                    state: `${finalState}${finalState.length < 2 ? '⠀⠀' : ''}`,
                    instance: false,
                };
                if (display.startTimestamp && display.endTimestamp) {
                    activity.startTimestamp = display.startTimestamp;
                    activity.endTimestamp = display.endTimestamp;
                }
                if (display.largeImageKey) activity.largeImageKey = display.largeImageKey;
                if (display.largeImageText) activity.largeImageText = display.largeImageText;
                if (display.smallImageKey) activity.smallImageKey = display.smallImageKey;
                if (display.smallImageText) activity.smallImageText = display.smallImageText;
                if (display.buttons.length) activity.buttons = display.buttons;

                this.log(`rpc send: ${JSON.stringify(activity).slice(0, 600)}`);
                try {
                    const maybePromise = this.info.rpc.user?.setActivity(activity);
                    if (maybePromise && typeof (maybePromise as any).catch === 'function') {
                        (maybePromise as Promise<unknown>).catch((e: any) => {
                            this.log(`rpc error: ${String(e?.message ?? e)}`);
                        });
                    }
                } catch (e: any) {
                    this.log(`rpc throw: ${String(e?.message ?? e)}`);
                }
            } else if (this.displayWhenIdling && this.store.get('discordRichPresence')) {
                this.lastSentKey = '';
                this.lastSentAt = 0;
                const idle = this.sanitizeSingleLine(String(this.store.get('rpcIdleText', '')), 60);
                const pausedLabel = idle || this.translationService.translate('paused');
                
                this.info.rpc.user?.setActivity({
                    details: this.translationService.translate('listeningToSoundcloud'),
                    state: pausedLabel,
                    largeImageKey: 'idling',
                    largeImageText: pausedLabel,
                    smallImageKey: 'soundcloud-logo',
                    smallImageText: 'SoundCloud',
                    instance: false,
                });
            } else {
                this.lastSentKey = '';
                this.lastSentAt = 0;
                this.info.rpc.user?.clearActivity();
            }
        } catch (error) {
            console.error('Error during RPC update:', error);
        }
    }

    public updateDisplaySettings(
        displayWhenIdling: boolean,
        displaySCSmallIcon: boolean,
        displayButtons?: boolean,
    ): void {
        this.displayWhenIdling = displayWhenIdling;
        this.displaySCSmallIcon = displaySCSmallIcon;
        if (displayButtons !== undefined) {
            this.displayButtons = displayButtons;
        }
    }

    public setStatusDisplayType(_statusDisplayType: number): void {
        // kept for settings compatibility; the value is no longer sent to Discord
    }

    public async reconnect(): Promise<void> {
        await this.info.rpc.login().catch(console.error);
    }

    public isConnected(): boolean {
        return this.info.rpc.isConnected;
    }

    public clearActivity(): void {
        this.info.rpc.user?.clearActivity();
    }

    private shortenString(str: string): string {
        return str.length > 128 ? str.substring(0, 128) + '...' : str;
    }
}
