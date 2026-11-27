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

    constructor(
        store: ElectronStore,
        translationService: TranslationService,
        logger?: (message: string) => void,
    ) {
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

                // Discord IPC chokes on per-second activity pushes:
                // only resend when the track or the playing state actually changes.
                const dedupeKey = `${trackInfo.title}|${trackInfo.author}|${trackInfo.url}|${trackInfo.duration}`;
                if (dedupeKey === this.lastSentKey && Date.now() - this.lastSentAt < 15000) {
                    return;
                }
                this.lastSentKey = dedupeKey;
                this.lastSentAt = Date.now();

                const normalizedTrack = normalizeTrackInfo(
                    trackInfo.title,
                    trackInfo.author,
                    this.store.get('trackParserEnabled', true) as boolean,
                );

                const currentTrack = {
                    author: normalizedTrack.artist,
                    title: normalizedTrack.track,
                    url: trackInfo.url,
                };

                const [elapsedTime, totalTime] = [trackInfo.elapsed, trackInfo.duration];
                const artworkUrl = trackInfo.artwork;

                const parseTimeToMs = (time: string): number => {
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
                };

                const elapsedMilliseconds = Math.max(0, parseTimeToMs(elapsedTime));
                const parsedTotal = parseTimeToMs(totalTime);
                const totalMilliseconds =
                    parsedTotal < 0
                        ? elapsedMilliseconds + Math.abs(parsedTotal) // total time = elapsed + remaining
                        : parsedTotal;

                if (totalMilliseconds <= 0) return;

                if (!this.info.rpc.isConnected) {
                    if (await !this.info.rpc.login().catch(console.error)) {
                        return;
                    }
                }

                const now = Date.now();
                let startTimestamp = now - elapsedMilliseconds;
                let endTimestamp = startTimestamp + totalMilliseconds;
                // Discord rejects the whole packet when timestamps are junk
                if (!Number.isFinite(startTimestamp) || !Number.isFinite(endTimestamp) || endTimestamp <= startTimestamp) {
                    startTimestamp = now;
                    endTimestamp = now + totalMilliseconds;
                }

                const activity: SetActivity = {
                    type: ActivityType.Listening,
                    details: `${this.shortenString(currentTrack.title)}${currentTrack.title.length < 2 ? '⠀⠀' : ''}`,
                    state: `${this.shortenString(currentTrack.author)}${currentTrack.author.length < 2 ? '⠀⠀' : ''}`,
                    startTimestamp,
                    endTimestamp,
                    instance: false,
                };

                const largeKey = artworkUrl ? artworkUrl.replace('50x50.', '500x500.') : '';
                if (largeKey) activity.largeImageKey = largeKey;
                if (this.displaySCSmallIcon) {
                    activity.smallImageKey = 'soundcloud-logo';
                    activity.smallImageText = 'SoundCloud';
                }

                if (this.displayButtons && currentTrack.url) {
                    activity.buttons = [
                        {
                            label: this.translationService.translate('listenOnSoundcloud'),
                            url: currentTrack.url,
                        },
                    ];
                }

                this.log(
                    `rpc send: ${JSON.stringify(activity).slice(0, 600)}`,
                );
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
                this.info.rpc.user?.setActivity({
                    details: 'Listening to SoundCloud',
                    state: 'Paused',
                    largeImageKey: 'idling',
                    largeImageText: 'Paused',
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
