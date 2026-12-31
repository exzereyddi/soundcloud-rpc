import { afterEach, describe, expect, it, vi } from 'vitest';
import { LyricsWindowManager } from './lyricsWindowManager';
import { ipcMain } from 'electron';
const fixtures = vi.hoisted(() => ({ windows: [] as any[], getLyrics: vi.fn(), getLyricsById: vi.fn() }));
vi.mock('./lrcLibService', () => ({
    LRCLibService: class {
        getLyrics(...args: unknown[]) {
            return fixtures.getLyrics(...args);
        }
        getLyricsById(...args: unknown[]) {
            return fixtures.getLyricsById(...args);
        }
    },
}));
vi.mock('electron', async () => {
    const { EventEmitter } = await import('node:events');
    class Window extends EventEmitter {
        webContents = Object.assign(new EventEmitter(), { send: vi.fn() });
        visible = false;
        show = vi.fn(() => {
            this.visible = true;
        });
        showInactive = vi.fn(() => {
            this.visible = true;
        });
        focus = vi.fn();
        setSkipTaskbar = vi.fn();
        setAlwaysOnTop = vi.fn();
        setOpacity = vi.fn();
        loadFile = vi.fn();
        constructor(public options: any) {
            super();
            fixtures.windows.push(this);
        }
        isDestroyed() {
            return false;
        }
        isVisible() {
            return this.visible;
        }
        getBounds() {
            return { width: 500, height: 700 };
        }
        close() {
            this.visible = false;
            this.emit('close');
        }
    }
    return {
        BrowserWindow: Window,
        ipcMain: { on: vi.fn(), handle: vi.fn() },
        screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1920, height: 1080 } }) },
    };
});
describe('lyrics window focus and topmost modes', () => {
    let manager: LyricsWindowManager | undefined;
    afterEach(() => {
        manager?.destroy();
        manager = undefined;
        fixtures.windows.length = 0;
        vi.useRealTimers();
    });
    it('does not load artwork while closed and reuses a resolved cached cover', async () => {
        const resolver = vi.fn(async () => ({
            image: 'data:image/png;base64,QQ==',
            colors: ['#123456', '#345678', '#567890'],
        }));
        manager = new LyricsWindowManager('fixture', {
            get: (_key: string, fallback: unknown) => fallback,
            set: vi.fn(),
        } as any);
        manager.setArtworkResolver(resolver);
        manager.updateAppearance('A', 'Artist', 'https://i1.sndcdn.com/artworks-A.jpg', 10000);
        expect(resolver).not.toHaveBeenCalled();
        await manager.show(false);
        fixtures.windows[0].webContents.emit('did-finish-load');
        await Promise.resolve();
        for (let i = 0; i < 20; i++)
            manager.updateAppearance('A', 'Artist', 'https://i1.sndcdn.com/artworks-A.jpg', 10000);
        expect(resolver).toHaveBeenCalledOnce();
        const payload = fixtures.windows[0].webContents.send.mock.calls
            .filter(([name]: any[]) => name === 'lyrics:appearance')
            .at(-1)[1];
        expect(payload).toMatchObject({ trackName: 'A', artwork: 'data:image/png;base64,QQ==', duration: 10000 });
    });
    it('never applies an old cover after a track switch', async () => {
        let finishA!: (value: unknown) => void;
        const resolver = vi.fn((url: string) =>
            url.endsWith('A')
                ? new Promise<any>((resolve) => {
                      finishA = resolve;
                  })
                : Promise.resolve({ image: 'data:image/png;base64,Qg==', colors: ['#112233', '#334455', '#556677'] }),
        );
        manager = new LyricsWindowManager('fixture', {
            get: (_key: string, fallback: unknown) => fallback,
            set: vi.fn(),
        } as any);
        manager.setArtworkResolver(resolver);
        await manager.show(false);
        manager.updateAppearance('A', 'Artist', 'https://i1.sndcdn.com/A', 10000);
        manager.updateAppearance('B', 'Artist', 'https://i1.sndcdn.com/B', 10000);
        await Promise.resolve();
        finishA({ image: 'data:image/png;base64,QQ==', colors: ['#ff0000', '#ff1111', '#ff2222'] });
        await Promise.resolve();
        const payload = fixtures.windows[0].webContents.send.mock.calls
            .filter(([name]: any[]) => name === 'lyrics:appearance')
            .at(-1)[1];
        expect(payload).toMatchObject({ trackName: 'B', artwork: 'data:image/png;base64,Qg==' });
    });
    it.each(['success', 'failure', 'empty'])('ignores a stale candidate %s after the track changes', async (result) => {
        const current = { synced: true, source: 'fixture-B', lines: [{ time: 0, text: 'Fixture B' }] };
        fixtures.getLyrics.mockResolvedValue(current);
        let finish!: (value: any) => void;
        let fail!: (error: Error) => void;
        fixtures.getLyricsById.mockImplementationOnce(
            () =>
                new Promise((resolve, reject) => {
                    finish = resolve;
                    fail = reject;
                }),
        );
        manager = new LyricsWindowManager('fixture', { get: (_key: string, fallback: unknown) => fallback } as any);
        await manager.loadLyrics('A', 'Fixture', 10000);
        const pick = vi
            .mocked(ipcMain.handle)
            .mock.calls.filter(([name]) => name === 'lyrics:pick')
            .at(-1)![1];
        const pending = pick({} as any, { id: 123 });
        await manager.loadLyrics('B', 'Fixture', 10000);
        if (result === 'failure') fail(new Error('fixture stale failure'));
        else
            finish(
                result === 'empty'
                    ? null
                    : { synced: true, source: 'fixture-A', lines: [{ time: 0, text: 'Fixture A' }] },
            );
        expect(await pending).toEqual({ ok: false });
        expect((manager as any).currentLyrics).toEqual(current);
        expect((manager as any).lastPayload.source).toBe('fixture-B');
    });
    it('replays the current playback clock when lyrics arrive after the initial hidden-window event', async () => {
        vi.useFakeTimers();
        const store: any = { get: (_key: string, fallback: unknown) => fallback, set: vi.fn() };
        fixtures.getLyrics.mockResolvedValue({
            synced: true,
            source: 'fixture',
            lines: [
                { time: 0, text: 'Fixture one' },
                { time: 15000, text: 'Fixture two' },
            ],
        });
        manager = new LyricsWindowManager('fixture', store);
        await manager.show(false);
        const window = fixtures.windows[0];
        expect(manager.isVisible()).toBe(false);
        manager.updateTime(0);
        manager.startTimeUpdates();
        await vi.advanceTimersByTimeAsync(17000);
        await manager.loadLyrics('fixture', 'fixture', 60000);
        expect(window.webContents.send).toHaveBeenLastCalledWith('lyrics:time-update', 17000);
        window.webContents.emit('did-finish-load');
        expect(window.webContents.send).toHaveBeenLastCalledWith('lyrics:time-update', 17000);
        await vi.advanceTimersByTimeAsync(100);
        expect(window.webContents.send).toHaveBeenLastCalledWith('lyrics:time-update', 17100);
        manager.stopTimeUpdates();
        await vi.advanceTimersByTimeAsync(5000);
        window.webContents.emit('did-finish-load');
        expect(window.webContents.send).toHaveBeenLastCalledWith('lyrics:time-update', 17100);
        manager.startTimeUpdates();
        await vi.advanceTimersByTimeAsync(50);
        manager.startTimeUpdates();
        await vi.advanceTimersByTimeAsync(50);
        expect(window.webContents.send).toHaveBeenLastCalledWith('lyrics:time-update', 17200);
    });
    it('keeps a normal lyrics window available in taskbar and does not demote it on every timer tick', async () => {
        vi.useFakeTimers();
        const values: Record<string, unknown> = { lyricsAlwaysOnTop: false };
        const store: any = { get: (key: string, fallback: unknown) => values[key] ?? fallback, set: vi.fn() };
        manager = new LyricsWindowManager('fixture', store);
        await manager.show(false);
        const window = fixtures.windows[0];
        expect(window.options).toMatchObject({ alwaysOnTop: false, skipTaskbar: false });
        window.webContents.emit('did-finish-load');
        window.emit('blur');
        await vi.advanceTimersByTimeAsync(9000);
        expect(window.isVisible()).toBe(true);
        expect(window.showInactive).toHaveBeenCalledOnce();
        expect(window.focus).not.toHaveBeenCalled();
        expect(window.setAlwaysOnTop).not.toHaveBeenCalled();
        values.lyricsAlwaysOnTop = true;
        manager.applySettings();
        expect(window.setSkipTaskbar).toHaveBeenLastCalledWith(true);
        values.lyricsAlwaysOnTop = false;
        manager.applySettings();
        expect(window.setSkipTaskbar).toHaveBeenLastCalledWith(false);
        expect(window.setAlwaysOnTop.mock.calls.filter(([flag]: [boolean]) => !flag)).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(6000);
        expect(window.setAlwaysOnTop.mock.calls.filter(([flag]: [boolean]) => !flag)).toHaveLength(1);
    });
});
