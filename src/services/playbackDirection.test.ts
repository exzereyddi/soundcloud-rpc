import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installPlaybackDirection } from './playbackDirection';

describe('native playback direction (silent fixtures)', () => {
    let page: any,
        player: any,
        queue: any,
        rows: any[],
        current: any,
        events: Map<string, any>,
        added: Set<() => void>,
        repeat: string;
    let originalNext: any, originalPrev: any, adActive: boolean;
    beforeEach(() => {
        vi.useFakeTimers();
        events = new Map();
        added = new Set();
        repeat = 'none';
        adActive = false;
        rows = [{ sound: { id: 1 } }, { sound: { id: 2 } }, { sound: { id: 3 } }];
        current = rows[1];
        queue = {
            get length() {
                return rows.length;
            },
            indexOf: (item: unknown) => rows.indexOf(item),
            at: (i: number) => rows[i],
            on: vi.fn((_n: string, fn: () => void) => added.add(fn)),
            off: vi.fn((_n: string, fn: () => void) => added.delete(fn)),
        };
        originalNext = vi.fn();
        originalPrev = vi.fn();
        player = {
            playNext: originalNext,
            playPrev: originalPrev,
            getQueue: () => queue,
            getCurrentQueueItem: () => current,
            getCurrentSound: vi.fn(() => current.sound),
            setCurrentItem: vi.fn((item: unknown) => {
                current = item;
            }),
            hasMoreBehind: vi.fn(() => false),
            hasMoreAhead: vi.fn(() => false),
            pullPrev: vi.fn(),
            getQueueState: () => ({ repeatMode: repeat }),
            getState: vi.fn(() => false),
            toggleShuffle: vi.fn(),
        };
        const runtime = {
            c: {
                unknown: { exports: {} },
                player: { exports: player },
                ads: { exports: { isAdBreakActive: () => adActive } },
            },
        };
        const chunks: any[] = [];
        chunks.push = vi.fn((chunk: any) => {
            chunk[2](runtime);
            return 1;
        });
        page = {
            webpackJsonp: chunks,
            soundcloudAPI: {
                getPlaybackDirectionPreferences: vi.fn(async () => ({ direction: 'down', language: 'ru' })),
                setPlaybackDirection: vi.fn(async () => true),
            },
        };
        vi.stubGlobal('window', page);
        vi.stubGlobal('location', { pathname: '/feed' });
        vi.stubGlobal('document', {
            body: null,
            head: null,
            hidden: false,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            getElementById: () => null,
        });
        vi.stubGlobal(
            'MutationObserver',
            class {
                observe() {}
                disconnect() {}
            },
        );
        vi.stubGlobal('addEventListener', (name: string, fn: unknown) => events.set(name, fn));
        vi.stubGlobal('removeEventListener', vi.fn());
    });
    afterEach(() => {
        events.get('pagehide')?.();
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });
    it('does not start or seek playback when installed or when the direction button is changed', () => {
        installPlaybackDirection();
        page.__scPlaybackDirection.setDirection('up');
        expect(player.setCurrentItem).not.toHaveBeenCalled();
        expect(originalNext).not.toHaveBeenCalled();
        expect(originalPrev).not.toHaveBeenCalled();
        expect(page.soundcloudAPI.setPlaybackDirection).toHaveBeenCalledWith('up');
    });
    it('leaves normal next and previous behavior intact in downward mode', () => {
        installPlaybackDirection();
        player.playNext({ userInitiated: true });
        player.playPrev({ userInitiated: true });
        expect(originalNext).toHaveBeenCalledOnce();
        expect(originalPrev).toHaveBeenCalledOnce();
    });
    it('moves to the preceding queue entry at natural completion without restarting the completed track', () => {
        installPlaybackDirection();
        page.__scPlaybackDirection.setDirection('up');
        player.playNext();
        expect(current).toBe(rows[0]);
        expect(originalPrev).not.toHaveBeenCalled();
        expect(originalNext).not.toHaveBeenCalled();
        expect(player.setCurrentItem).toHaveBeenCalledWith(rows[0], { seek: 0 });
    });
    it('reverses both manual skip controls', () => {
        installPlaybackDirection();
        page.__scPlaybackDirection.setDirection('up');
        player.playNext({ userInitiated: true });
        player.playPrev({ userInitiated: true });
        expect(current).toBe(rows[0]);
        expect(originalNext).toHaveBeenCalledWith({ userInitiated: true });
        expect(originalPrev).not.toHaveBeenCalled();
    });
    it('preserves repeat-one for natural endings but allows a deliberate skip', () => {
        repeat = 'one';
        installPlaybackDirection();
        page.__scPlaybackDirection.setDirection('up');
        player.playNext();
        expect(originalNext).toHaveBeenCalledOnce();
        expect(player.setCurrentItem).not.toHaveBeenCalled();
        player.playNext({ userInitiated: true });
        expect(current).toBe(rows[0]);
    });
    it('does not change queue entries while the native player is handling an advertisement', () => {
        adActive = true;
        installPlaybackDirection();
        page.__scPlaybackDirection.setDirection('up');
        player.playNext();
        expect(originalNext).toHaveBeenCalledOnce();
        expect(player.setCurrentItem).not.toHaveBeenCalled();
    });
    it('stops at the top without wrapping or fetching unrelated recommendations', () => {
        current = rows[0];
        installPlaybackDirection();
        page.__scPlaybackDirection.setDirection('up');
        player.playNext();
        expect(player.setCurrentItem).not.toHaveBeenCalled();
        expect(originalNext).not.toHaveBeenCalled();
        expect(player.pullPrev).not.toHaveBeenCalled();
    });
    it('loads one native preceding entry when reaching a backfill boundary', () => {
        current = rows[0];
        player.hasMoreBehind.mockReturnValue(true);
        installPlaybackDirection();
        page.__scPlaybackDirection.setDirection('up');
        player.playNext();
        expect(player.pullPrev).toHaveBeenCalledWith(1);
        const prior = { sound: { id: 0 } };
        rows.unshift(prior);
        for (const cb of [...added]) cb();
        expect(current).toBe(prior);
        expect(added.size).toBe(0);
    });
    it('cancels a pending upward skip if the user picks another track', () => {
        current = rows[0];
        player.hasMoreBehind.mockReturnValue(true);
        installPlaybackDirection();
        page.__scPlaybackDirection.setDirection('up');
        player.playNext();
        current = rows[2];
        rows.unshift({ sound: { id: 0 } });
        for (const cb of [...added]) cb();
        expect(player.setCurrentItem).not.toHaveBeenCalled();
        expect(added.size).toBe(0);
    });
    it('cancels a pending backfill on direction change', () => {
        current = rows[0];
        player.hasMoreBehind.mockReturnValue(true);
        installPlaybackDirection();
        page.__scPlaybackDirection.setDirection('up');
        player.playNext();
        page.__scPlaybackDirection.setDirection('down');
        expect(added.size).toBe(0);
    });
    it('wraps a fully loaded queue only when repeat-all is selected', () => {
        current = rows[0];
        repeat = 'all';
        installPlaybackDirection();
        page.__scPlaybackDirection.setDirection('up');
        player.playNext();
        expect(current).toBe(rows[2]);
    });
    it('restores a saved upward preference without starting audio', async () => {
        page.soundcloudAPI.getPlaybackDirectionPreferences.mockResolvedValue({ direction: 'up', language: 'ru' });
        installPlaybackDirection();
        await Promise.resolve();
        expect(page.__scPlaybackDirection.status()).toEqual({ direction: 'up', ready: true });
        expect(player.setCurrentItem).not.toHaveBeenCalled();
    });
    it('rolls back a direction change that could not be saved', async () => {
        page.soundcloudAPI.setPlaybackDirection.mockResolvedValue(false);
        installPlaybackDirection();
        page.__scPlaybackDirection.setDirection('up');
        await Promise.resolve();
        expect(page.__scPlaybackDirection.status().direction).toBe('down');
    });
    it('restores the original player methods on teardown', () => {
        installPlaybackDirection();
        page.__scPlaybackDirection.dispose();
        expect(player.playNext).toBe(originalNext);
        expect(player.playPrev).toBe(originalPrev);
    });
});
