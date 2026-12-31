import { readPreferences } from '../settings/readPreferences';
import type ElectronStore = require('electron-store');
import { ActivityType } from 'discord-api-types/v10';
import { Client as DiscordClient, SetActivity } from '@xhayper/discord-rpc';
import { TranslationService } from './translationService';
import { normalizeTrackInfo } from '../utils/trackParser';
import type { TrackInfo } from '../types';

/** Request a 500px SoundCloud image for Discord instead of the player thumbnail. */
export function presenceArtwork(raw: string): string {
    try {
        const url = new URL(raw);
        if (url.protocol !== 'https:' || !/(^|\.)sndcdn\.com$/.test(url.hostname)) return raw;
        url.pathname = url.pathname.replace(/-(?:large|small|tiny|t?\d+x\d+)\.(jpe?g|png|webp)$/i, '-t500x500.$1');
        return url.href;
    } catch {
        return raw;
    }
}

/** Remove the retired loudness placeholder from older saved templates. */
export function normalizeRpcTemplate(raw: unknown): string {
    return String(raw ?? '')
        .replace(/(?:\u{1F50A}\s*)?\{volume\}/gu, '')
        .trim();
}

export interface Info {
    rpc: DiscordClient;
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
    private connection: Promise<boolean> | null = null;
    private presenceVersion = 0;
    private pausedAt: number | null = null;

    constructor(store: ElectronStore, translationService: TranslationService, logger?: (message: string) => void) {
        this.store = store;
        const get = readPreferences(store);
        this.displayWhenIdling = get('displayWhenIdling', false) as boolean;
        this.displaySCSmallIcon = get('displaySCSmallIcon', false) as boolean;
        this.displayButtons = get('displayButtons', false) as boolean;
        this.translationService = translationService;
        this.logger = logger;

        this.info = {
            rpc: new DiscordClient({
                clientId: '1090770350251458592',
            }),
        };

        void this.ensureConnected();
    }

    private ensureConnected(): Promise<boolean> {
        if (this.info.rpc.isConnected) return Promise.resolve(true);
        if (!this.connection) {
            this.connection = (async () => {
                try {
                    await this.info.rpc.login();
                    return this.info.rpc.isConnected;
                } catch (error) {
                    console.error(error);
                    return false;
                }
            })().finally(() => {
                this.connection = null;
            });
        }
        return this.connection;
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
        const get = readPreferences(this.store);
        const normalizedTrack = normalizeTrackInfo(
            trackInfo.title,
            trackInfo.author,
            get('trackParserEnabled', true) as boolean,
        );
        const hideTitles = !!get('rpcHideTitles', false);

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
            };

            details =
                get('rpcDetailsTemplate') === '{none}'
                    ? ''
                    : this.renderTemplate(normalizeRpcTemplate(get('rpcDetailsTemplate')), info) ||
                      normalizedTrack.track;
            state =
                get('rpcStateTemplate') === '{none}'
                    ? ''
                    : this.renderTemplate(normalizeRpcTemplate(get('rpcStateTemplate')), info) ||
                      normalizedTrack.artist;

            // the parser couldn't split the page title and it already holds the artist:
            // showing the artist as a second line would duplicate it — drop it
            const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
            if (state && !get('rpcStateTemplate') && norm(details).includes(norm(state))) {
                state = '';
            }
        }

        let progressType = String(get('rpcProgressType', 'bar')) as 'bar' | 'text' | 'none';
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
        // External SoundCloud artwork URLs are supported by the Discord client.
        let imageType = String(get('rpcImageType', 'artwork'));
        if (!['artwork', 'logo', 'none'].includes(imageType)) imageType = 'artwork';
        let largeImageKey: string | undefined;
        if (imageType === 'artwork' && trackInfo.artwork) {
            largeImageKey = presenceArtwork(trackInfo.artwork);
        } else if (imageType === 'logo') {
            largeImageKey = 'soundcloud-logo';
        }

        const buttons: Array<{ label: string; url: string }> = [];
        if (this.displayButtons) {
            if (trackInfo.url) {
                buttons.push({ label: this.translationService.translate('listenOnSoundcloud'), url: trackInfo.url });
            }
            const label = this.sanitizeSingleLine(String(get('rpcCustomButtonLabel', '')), 32);
            const url = this.sanitizeSingleLine(String(get('rpcCustomButtonUrl', '')), 400);
            if (label && /^https:\/\//.test(url) && buttons.length < 2) {
                buttons.push({ label, url });
            }
        }

        if (get('rpcSwapLines', false)) [details, state] = [state, details];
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

    private activityName(track: TrackInfo): string {
        const get = readPreferences(this.store);
        const choice = get('rpcHeaderPreset', 'default');
        const text =
            choice === 'title'
                ? track.title
                : choice === 'artist'
                  ? track.author
                  : choice === 'custom'
                    ? String(get('rpcHeaderText', 'SoundCloud'))
                    : 'SoundCloud';
        return this.sanitizeSingleLine(text, 64) || 'SoundCloud';
    }
    private pausedDisplay(track: TrackInfo) {
        const display = this.buildDisplay(track);
        const pause =
            this.sanitizeSingleLine(String(this.store.get('rpcIdleText', '')), 60) ||
            this.translationService.translate('paused');
        const title = track.title
            ? display.details || track.title
            : this.translationService.translate('listeningToSoundcloud');
        const titleFirst = this.store.get('rpcPauseOrder', 'pause-first') === 'title-first';
        return {
            details: this.store.get('rpcDetailsTemplate') === '{none}' ? '' : titleFirst ? title : pause,
            state: this.store.get('rpcStateTemplate') === '{none}' ? '' : titleFirst ? pause : title,
            largeImageKey: display.largeImageKey,
            smallImageKey: this.displaySCSmallIcon ? 'soundcloud-logo' : undefined,
        };
    }

    /** Same display info for the settings preview ("what Discord will show"). */
    getPreviewInfo(trackInfo: TrackInfo):
        | (ReturnType<PresenceService['buildDisplay']> & { playing: true; name: string })
        | {
              playing: false;
              idleLabel: string;
              details: string;
              state: string;
              largeImageKey?: string;
              smallImageKey?: string;
              name: string;
          } {
        if (trackInfo.isPlaying && trackInfo.title) {
            return { playing: true, ...this.buildDisplay(trackInfo), name: this.activityName(trackInfo) };
        }
        return {
            playing: false,
            idleLabel: this.translationService.translate('paused'),
            ...this.pausedDisplay(trackInfo),
            name: this.activityName(trackInfo),
        };
    }

    async updatePresence(trackInfo: TrackInfo): Promise<void> {
        const version = ++this.presenceVersion;
        if (trackInfo.isPlaying) this.pausedAt = null;
        else this.pausedAt ??= Date.now();
        try {
            if (!this.store.get('discordRichPresence')) {
                this.clearActivity();
                return;
            }

            if (trackInfo.isPlaying) {
                if (!trackInfo.title || !trackInfo.author) {
                    return;
                }

                const display = this.buildDisplay(trackInfo);

                // Discord IPC chokes on per-second activity pushes: resend only
                // when the track or the rendered output actually changes.
                const dedupeKey = [
                    trackInfo.title,
                    trackInfo.author,
                    trackInfo.url,
                    trackInfo.duration,
                    display.details,
                    display.state,
                    this.activityName(trackInfo),
                    display.largeImageKey,
                    display.progressType,
                    display.smallImageKey,
                    JSON.stringify(display.buttons),
                ].join('|');
                if (dedupeKey === this.lastSentKey && Date.now() - this.lastSentAt < 15000) {
                    return;
                }
                if (!(await this.ensureConnected()) || version !== this.presenceVersion) return;
                this.lastSentKey = dedupeKey;
                this.lastSentAt = Date.now();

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
                    name: this.activityName(trackInfo),
                    type: ActivityType.Listening,
                    details: finalDetails || undefined,
                    state: finalState || undefined,
                    statusDisplayType: 2,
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
                if (!(await this.ensureConnected()) || version !== this.presenceVersion) return;
                this.lastSentKey = '';
                this.lastSentAt = 0;
                const display = this.pausedDisplay(trackInfo);

                this.info.rpc.user?.setActivity({
                    name: this.activityName(trackInfo),
                    type: ActivityType.Listening,
                    statusDisplayType: 2,
                    startTimestamp: this.pausedAt ?? Date.now(),
                    details: display.details || undefined,
                    state: display.state || undefined,
                    largeImageKey: display.largeImageKey,
                    smallImageKey: display.smallImageKey,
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

    public isConnected(): boolean {
        return this.info.rpc.isConnected;
    }

    public clearActivity(): void {
        this.presenceVersion++;
        this.pausedAt = null;
        this.lastSentKey = '';
        this.lastSentAt = 0;
        this.info.rpc.user?.clearActivity();
    }

    private shortenString(str: string): string {
        return str.length > 128 ? str.substring(0, 128) + '...' : str;
    }
}
