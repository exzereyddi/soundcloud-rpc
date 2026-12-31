import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PresenceService, presenceArtwork, normalizeRpcTemplate } from './presenceService';
import { TranslationService } from './translationService';

const fixture = vi.hoisted(() => ({ clients: [] as any[] }));
vi.mock('@xhayper/discord-rpc', () => ({
    Client: class {
        isConnected = false;
        finish!: () => void;
        fail!: () => void;
        user = { setActivity: vi.fn(), clearActivity: vi.fn() };
        login = vi.fn(
            () =>
                new Promise<void>((resolve, reject) => {
                    this.finish = () => {
                        this.isConnected = true;
                        resolve();
                    };
                    this.fail = () => reject(new Error('fixture connection failure'));
                }),
        );
        constructor() {
            fixture.clients.push(this);
        }
    },
}));
const track = (title: string) => ({
    title,
    author: 'Fixture',
    duration: '0:10',
    elapsed: '0:04',
    url: 'https://soundcloud.com/fixture/' + title,
    artwork: '',
    isPlaying: true,
    isLiked: false,
});
beforeEach(() => {
    fixture.clients.length = 0;
});
function service() {
    return new PresenceService(
        { get: (key: string, fallback: unknown) => (key === 'discordRichPresence' ? true : fallback) } as any,
        new TranslationService('en'),
    );
}
describe('RPC connection and stale updates', () => {
    it.each(['large', 't50x50', '50x50', 't200x200', 't500x500'])(
        'upgrades %s artwork without changing the image identity',
        (size) => {
            expect(presenceArtwork('https://i1.sndcdn.com/artworks-fixture-' + size + '.jpg?tag=1')).toBe(
                'https://i1.sndcdn.com/artworks-fixture-t500x500.jpg?tag=1',
            );
        },
    );
    it('reads one fresh preference snapshot per display, including changed template text', () => {
        let template = 'First {title}';
        const snapshot = vi.fn(() => ({ rpcDetailsTemplate: template, trackParserEnabled: false }));
        const presence = new PresenceService(
            {
                get store() {
                    return snapshot();
                },
            } as any,
            new TranslationService('en'),
        );
        snapshot.mockClear();
        expect(presence.buildDisplay(track('A')).details).toBe('First A');
        template = 'Next {title}';
        expect(presence.buildDisplay(track('A')).details).toBe('Next A');
        expect(snapshot).toHaveBeenCalledTimes(2);
    });
    it('keeps listening type, title and cover with a pause timer', async () => {
        const presence = new PresenceService(
            {
                get: (k: string, f: unknown) => (k === 'displayWhenIdling' || k === 'discordRichPresence' ? true : f),
            } as any,
            new TranslationService('ru'),
        );
        const client = fixture.clients[0];
        client.finish();
        await presence.updatePresence({
            ...track('Song'),
            artwork: 'https://i1.sndcdn.com/artworks-fixture-large.jpg',
            isPlaying: false,
        });
        const activity = client.user.setActivity.mock.calls[0][0];
        expect(activity.type).toBe(2);
        expect(activity.state).toContain('Song');
        expect(activity.details).toBe('\u041f\u0430\u0443\u0437\u0430');
        expect(activity.largeImageText).toBeUndefined();
        expect(activity.largeImageKey).toBe('https://i1.sndcdn.com/artworks-fixture-t500x500.jpg');
        expect(activity.startTimestamp).toBeTypeOf('number');
        expect(activity.endTimestamp).toBeUndefined();
    });
    it('keeps the same pause start across updates and resets it after playback', async () => {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(100000);
        try {
            const presence = new PresenceService(
                {
                    get: (k: string, f: unknown) =>
                        k === 'displayWhenIdling' || k === 'discordRichPresence' ? true : f,
                } as any,
                new TranslationService('ru'),
            );
            const client = fixture.clients[0];
            client.finish();
            await presence.updatePresence({ ...track('Song'), isPlaying: false });
            expect(client.user.setActivity.mock.lastCall[0].startTimestamp).toBe(100000);
            clock.mockReturnValue(120000);
            await presence.updatePresence({ ...track('Song'), isPlaying: false });
            expect(client.user.setActivity.mock.lastCall[0].startTimestamp).toBe(100000);
            await presence.updatePresence(track('Song'));
            clock.mockReturnValue(140000);
            await presence.updatePresence({ ...track('Song'), isPlaying: false });
            expect(client.user.setActivity.mock.lastCall[0].startTimestamp).toBe(140000);
            expect(client.user.setActivity.mock.lastCall[0].endTimestamp).toBeUndefined();
        } finally {
            clock.mockRestore();
        }
    });
    it('customizes header, swaps lines and hides the small icon on pause', async () => {
        const values: Record<string, unknown> = {
            discordRichPresence: true,
            displayWhenIdling: true,
            displaySCSmallIcon: false,
            rpcHeaderPreset: 'custom',
            rpcHeaderText: 'My music',
            rpcSwapLines: true,
            rpcPauseOrder: 'title-first',
            trackParserEnabled: false,
        };
        const presence = new PresenceService(
            { get: (k: string, f: unknown) => values[k] ?? f } as any,
            new TranslationService('ru'),
        );
        const client = fixture.clients[0];
        client.finish();
        await presence.updatePresence(track('Song'));
        let a = client.user.setActivity.mock.lastCall[0];
        expect(a.name).toBe('My music');
        expect(a.details).toBe('Fixture');
        expect(a.state).toBe('Song');
        values.rpcSwapLines = false;
        await presence.updatePresence({ ...track('Song'), isPlaying: false });
        a = client.user.setActivity.mock.lastCall[0];
        expect(a.details).toBe('Song');
        expect(a.smallImageKey).toBeUndefined();
        expect(presence.getPreviewInfo({ ...track('Song'), isPlaying: false })).toMatchObject({
            name: 'My music',
            details: 'Song',
            smallImageKey: undefined,
        });
    });
    it('omits hidden lines and removes the retired loudness variable', async () => {
        expect(normalizeRpcTemplate('\u{1F50A} {volume}')).toBe('');
        expect(normalizeRpcTemplate('{title} {volume}')).toBe('{title}');
        const values: Record<string, unknown> = {
            discordRichPresence: true,
            displayWhenIdling: true,
            rpcDetailsTemplate: '{none}',
            rpcStateTemplate: '{none}',
        };
        const presence = new PresenceService(
            { get: (k: string, f: unknown) => values[k] ?? f } as any,
            new TranslationService('en'),
        );
        const client = fixture.clients[0];
        client.finish();
        await presence.updatePresence(track('Song'));
        expect(client.user.setActivity.mock.lastCall[0].details).toBeUndefined();
        expect(client.user.setActivity.mock.lastCall[0].state).toBeUndefined();
        await presence.updatePresence({ ...track('Song'), isPlaying: false });
        expect(client.user.setActivity.mock.lastCall[0].details).toBeUndefined();
        expect(client.user.setActivity.mock.lastCall[0].state).toBeUndefined();
    });
    it('shares the pending login and sends only the latest track once connected', async () => {
        const presence = service(),
            client = fixture.clients[0];
        const first = presence.updatePresence(track('A'));
        const second = presence.updatePresence(track('B'));
        expect(client.login).toHaveBeenCalledTimes(1);
        expect(client.user.setActivity).not.toHaveBeenCalled();
        client.finish();
        await Promise.all([first, second]);
        expect(client.user.setActivity).toHaveBeenCalledTimes(1);
        expect(client.user.setActivity.mock.calls[0][0].details).toContain('B');
    });
    it('does not resurrect a cleared activity after a delayed login', async () => {
        const presence = service(),
            client = fixture.clients[0];
        const update = presence.updatePresence(track('A'));
        presence.clearActivity();
        client.finish();
        await update;
        expect(client.user.setActivity).not.toHaveBeenCalled();
        await presence.updatePresence(track('A'));
        expect(client.user.setActivity).toHaveBeenCalledTimes(1);
    });
    it('can retry the same track after login fails without a false dedupe hit', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const presence = service(),
                client = fixture.clients[0];
            const first = presence.updatePresence(track('A'));
            client.fail();
            await first;
            expect(client.user.setActivity).not.toHaveBeenCalled();
            const retry = presence.updatePresence(track('A'));
            expect(client.login).toHaveBeenCalledTimes(2);
            client.finish();
            await retry;
            expect(client.user.setActivity).toHaveBeenCalledTimes(1);
        } finally {
            error.mockRestore();
        }
    });
});
