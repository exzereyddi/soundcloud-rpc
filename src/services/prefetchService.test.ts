import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TrackInfo } from '../types';
import {
    MAX_PREFETCH_ATTEMPTS,
    PrefetchService,
    buildTrackListScript,
    parseTimeToMs,
    pickNextTrack,
    pickTranscoding,
    shouldPrefetch,
    trackPathname,
    withClientId,
    type PrefetchServiceDeps,
} from './prefetchService';

const nextTrackJson = {
    urn: 'soundcloud:tracks:42',
    id: 42,
    media: {
        transcodings: [
            {
                url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:42/uuid-abr/stream/hls',
                preset: 'abr_sq',
                format: { protocol: 'hls', mime_type: 'audio/mpegurl' },
            },
            {
                url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:42/uuid-160/stream/hls',
                preset: 'aac_160k',
                format: { protocol: 'hls', mime_type: 'audio/mp4; codecs="mp4a.40.2"' },
            },
        ],
    },
};

function trackInfo(overrides: Partial<TrackInfo> = {}): TrackInfo {
    return {
        title: 'Current',
        author: 'Artist',
        artwork: '',
        elapsed: '0:00',
        duration: '5:00',
        isPlaying: true,
        isLiked: false,
        url: 'https://soundcloud.com/artist/current',
        ...overrides,
    };
}

function makeCache() {
    return {
        getClientId: vi.fn(() => 'cid123'),
        getLastMediaKind: vi.fn((): 'progressive' | 'hls' | null => 'hls'),
        isTrackCached: vi.fn(() => false),
        hasCacheRoom: vi.fn(() => true),
        prefetchAudio: vi.fn((_urn: string, _kind: string, _url: string, _token?: unknown) => Promise.resolve(true)),
    };
}

function makeDeps() {
    const storeData: Record<string, unknown> = { prefetchNextEnabled: true, cacheAudioEnabled: true };
    return {
        storeData,
        store: { get: (key: string, defaultValue?: unknown) => (key in storeData ? storeData[key] : defaultValue) },
        cache: makeCache(),
        fetchJson: vi.fn((): Promise<unknown> => Promise.resolve(nextTrackJson)),
        evalPage: vi.fn(
            (): Promise<unknown> =>
                Promise.resolve([
                    { path: '/artist/current', id: '1' },
                    { path: '/artist/next', id: '42' },
                ]),
        ),
        isValidTrackPath: vi.fn(() => true),
    };
}

/** Lets the run() promise chain settle (fake timers do not flush macrotasks). */
function flushPromises(): Promise<void> {
    return new Promise<void>((resolve) => {
        setImmediate(resolve);
    });
}

describe('shouldPrefetch', () => {
    it('ignores tracks shorter than 60 seconds', () => {
        expect(shouldPrefetch(59_999, 59_999)).toBe(false);
        expect(shouldPrefetch(30_000, 30_000)).toBe(false);
    });

    it('stays quiet before the 25 second mark', () => {
        expect(shouldPrefetch(24_999, 300_000)).toBe(false);
        expect(shouldPrefetch(0, 300_000)).toBe(false);
    });

    it('fires at 25 seconds for a long track', () => {
        expect(shouldPrefetch(25_000, 300_000)).toBe(true);
        expect(shouldPrefetch(120_000, 300_000)).toBe(true);
    });

    it('fires for a 60 second track once the threshold passes', () => {
        expect(shouldPrefetch(24_999, 60_000)).toBe(false);
        expect(shouldPrefetch(25_000, 60_000)).toBe(true);
        expect(shouldPrefetch(42_000, 60_000)).toBe(true);
    });

    it('rejects garbage timings', () => {
        expect(shouldPrefetch(NaN, 300_000)).toBe(false);
        expect(shouldPrefetch(30_000, NaN)).toBe(false);
        expect(shouldPrefetch(-5_000, 300_000)).toBe(false);
    });
});

describe('pickNextTrack', () => {
    const items = [
        { path: '/a/one', id: '1' },
        { path: '/a/two', id: '2' },
        { path: '/a/three', id: '3' },
    ];
    it('prefetches toward the preceding visible item when playback goes upward', () => {
        expect(pickNextTrack(items, '/a/two', 'up')).toEqual(items[0]);
        expect(pickNextTrack(items, '/a/one', 'up')).toBeNull();
        expect(pickNextTrack([...items, items[0]], '/a/three', 'up')).toEqual(items[1]);
    });

    it('returns the item after the current one', () => {
        expect(pickNextTrack(items, '/a/two')).toEqual({ path: '/a/three', id: '3' });
    });

    it('returns null for the last item', () => {
        expect(pickNextTrack(items, '/a/three')).toBeNull();
    });

    it('returns null when the current track is not in the list', () => {
        expect(pickNextTrack(items, '/a/other')).toBeNull();
    });

    it('drops duplicates and keeps the first occurrence', () => {
        const dup = [...items, { path: '/a/one', id: '1' }];
        expect(pickNextTrack(dup, '/a/one')).toEqual({ path: '/a/two', id: '2' });
    });

    it('skips malformed entries', () => {
        const messy = [null, { path: 7 }, { path: '' }, ...items] as unknown as typeof items;
        expect(pickNextTrack(messy, '/a/one')).toEqual({ path: '/a/two', id: '2' });
    });

    it('returns null for non-array input', () => {
        expect(pickNextTrack(null, '/a/one')).toBeNull();
        expect(pickNextTrack(undefined, '/a/one')).toBeNull();
        expect(pickNextTrack('nope' as unknown as typeof items, '/a/one')).toBeNull();
        expect(pickNextTrack(items, '')).toBeNull();
    });
});

describe('pickTranscoding', () => {
    const progressive = {
        url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:1/p/stream/progressive',
        format: { protocol: 'progressive', mime_type: 'audio/mpeg' },
    };
    const hlsMp4 = {
        url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:1/h/stream/hls',
        format: { protocol: 'hls', mime_type: 'audio/mp4; codecs="mp4a.40.2"' },
    };
    const hlsAbr = {
        url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:1/a/stream/hls',
        format: { protocol: 'hls', mime_type: 'audio/mpegurl' },
    };

    it('reads the protocol from format (real api-v2 shape) and prefers fMP4 HLS', () => {
        const picked = pickTranscoding([hlsAbr, hlsMp4], 'hls');
        expect(picked).toEqual({ url: hlsMp4.url, kind: 'hls' });
    });

    it('prefers the protocol the player used', () => {
        expect(pickTranscoding([hlsMp4, progressive], 'progressive')).toEqual({
            url: progressive.url,
            kind: 'progressive',
        });
        expect(pickTranscoding([progressive, hlsMp4], 'hls')).toEqual({ url: hlsMp4.url, kind: 'hls' });
    });

    it('falls back to progressive when the preferred protocol is missing', () => {
        expect(pickTranscoding([progressive], 'hls')).toEqual({ url: progressive.url, kind: 'progressive' });
    });

    it('falls back to progressive over a non-media HLS preset', () => {
        expect(pickTranscoding([hlsAbr, progressive], null)).toEqual({ url: progressive.url, kind: 'progressive' });
    });

    it('accepts a legacy top-level protocol/mimeType shape', () => {
        const legacy = {
            url: 'https://api-v2.soundcloud.com/media/x/stream/progressive',
            protocol: 'progressive',
            mimeType: 'audio/mpeg',
        };
        expect(pickTranscoding([legacy], null)).toEqual({ url: legacy.url, kind: 'progressive' });
    });

    it('rejects urls that are not api-v2 media endpoints', () => {
        const bad = [
            { url: 'https://evil.example/media/x/stream/hls', format: { protocol: 'hls', mime_type: 'audio/mp4' } },
            {
                url: 'http://api-v2.soundcloud.com/media/x/stream/hls',
                format: { protocol: 'hls', mime_type: 'audio/mp4' },
            },
            { url: 'https://api-v2.soundcloud.com/tracks/1', format: { protocol: 'hls', mime_type: 'audio/mp4' } },
        ];
        expect(pickTranscoding(bad, null)).toBeNull();
    });

    it('returns null for garbage input', () => {
        expect(pickTranscoding(null)).toBeNull();
        expect(pickTranscoding([])).toBeNull();
        expect(pickTranscoding('x')).toBeNull();
        expect(pickTranscoding([{ url: 5, format: { protocol: 'hls' } }])).toBeNull();
    });
});

describe('parseTimeToMs', () => {
    it('parses MM:SS and H:MM:SS', () => {
        expect(parseTimeToMs('2:07')).toBe(127_000);
        expect(parseTimeToMs('1:02:03')).toBe(3_723_000);
    });

    it('handles negative and empty values', () => {
        expect(parseTimeToMs('-0:30')).toBe(-30_000);
        expect(parseTimeToMs('')).toBe(0);
        expect(parseTimeToMs('junk')).toBe(0);
    });
});

describe('trackPathname', () => {
    it('keeps the two-segment path and drops query/hash/trailing slash', () => {
        expect(trackPathname('https://soundcloud.com/artist/track?in=playlist&t=1')).toBe('/artist/track');
        expect(trackPathname('https://soundcloud.com/artist/track/')).toBe('/artist/track');
    });

    it('returns null for empty, root and invalid urls', () => {
        expect(trackPathname('')).toBeNull();
        expect(trackPathname('https://soundcloud.com/')).toBeNull();
        expect(trackPathname('not a url')).toBeNull();
    });
});

describe('withClientId', () => {
    it('appends client_id when missing', () => {
        expect(withClientId('https://x/media/y/stream/hls', 'abc')).toBe('https://x/media/y/stream/hls?client_id=abc');
    });

    it('keeps an existing query and an existing client_id', () => {
        expect(withClientId('https://x/media/y/stream/hls?a=1', 'abc')).toBe(
            'https://x/media/y/stream/hls?a=1&client_id=abc',
        );
        expect(withClientId('https://x/media/y?client_id=old', 'abc')).toBe('https://x/media/y?client_id=old');
    });

    it('is a no-op without a client id', () => {
        expect(withClientId('https://x/y', '')).toBe('https://x/y');
    });
});

describe('buildTrackListScript', () => {
    it('embeds the current path and the list selectors', () => {
        const script = buildTrackListScript('/artist/current');
        expect(script).toContain('"/artist/current"');
        expect(script).toContain('soundTitle__title');
        expect(script).toContain('playableTile__heading');
        expect(script).toContain('data-sound-id');
    });
});

describe('PrefetchService', () => {
    let created: PrefetchService[] = [];

    function createSvc(deps: PrefetchServiceDeps): PrefetchService {
        const svc = new PrefetchService(deps);
        created.push(svc);
        return svc;
    }

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    });

    afterEach(() => {
        for (const svc of created) svc.stop();
        created = [];
        vi.useRealTimers();
    });

    it('starts the prefetch once the threshold is reached', async () => {
        const deps = makeDeps();
        const svc = createSvc(deps);
        svc.onTrackUpdate(trackInfo());

        await vi.advanceTimersByTimeAsync(24_000);
        expect(deps.evalPage).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(2_000);
        await flushPromises();
        expect(deps.evalPage).toHaveBeenCalledTimes(1);
        expect(deps.fetchJson).toHaveBeenCalledWith('https://api-v2.soundcloud.com/tracks/42?client_id=cid123');
        expect(deps.cache.prefetchAudio).toHaveBeenCalledWith(
            'soundcloud:tracks:42',
            'hls',
            'https://api-v2.soundcloud.com/media/soundcloud:tracks:42/uuid-160/stream/hls?client_id=cid123',
            expect.objectContaining({ cancelled: false }),
        );
    });

    it('never prefetches tracks shorter than a minute', async () => {
        const deps = makeDeps();
        const svc = createSvc(deps);
        svc.onTrackUpdate(trackInfo({ duration: '0:40' }));
        await vi.advanceTimersByTimeAsync(60_000);
        expect(deps.evalPage).not.toHaveBeenCalled();
    });

    it('honours the prefetchNextEnabled toggle live', async () => {
        const deps = makeDeps();
        deps.storeData.prefetchNextEnabled = false;
        const svc = createSvc(deps);
        svc.onTrackUpdate(trackInfo());
        await vi.advanceTimersByTimeAsync(30_000);
        expect(deps.evalPage).not.toHaveBeenCalled();
    });

    it('stays off while audio caching is disabled', async () => {
        const deps = makeDeps();
        deps.storeData.cacheAudioEnabled = false;
        const svc = createSvc(deps);
        svc.onTrackUpdate(trackInfo());
        await vi.advanceTimersByTimeAsync(30_000);
        expect(deps.evalPage).not.toHaveBeenCalled();
    });

    it('freezes progress while paused and resumes on play', async () => {
        const deps = makeDeps();
        const svc = createSvc(deps);
        svc.onTrackUpdate(trackInfo());
        await vi.advanceTimersByTimeAsync(10_000);

        svc.onTrackUpdate(trackInfo({ isPlaying: false, elapsed: '0:10' }));
        await vi.advanceTimersByTimeAsync(60_000);
        expect(deps.evalPage).not.toHaveBeenCalled();

        svc.onTrackUpdate(trackInfo({ elapsed: '0:10' }));
        await vi.advanceTimersByTimeAsync(16_000);
        await flushPromises();
        expect(deps.evalPage).toHaveBeenCalledTimes(1);
    });

    it('skips the api call when the next track is already cached', async () => {
        const deps = makeDeps();
        deps.cache.isTrackCached.mockReturnValue(true);
        const svc = createSvc(deps);
        svc.onTrackUpdate(trackInfo());
        await vi.advanceTimersByTimeAsync(26_000);
        await flushPromises();
        expect(deps.fetchJson).not.toHaveBeenCalled();
        expect(deps.cache.prefetchAudio).not.toHaveBeenCalled();
    });

    it('resolves the next track by permalink when the tile carries no id', async () => {
        const deps = makeDeps();
        deps.evalPage.mockResolvedValue([{ path: '/artist/current' }, { path: '/artist/next' }]);
        const svc = createSvc(deps);
        svc.onTrackUpdate(trackInfo());
        await vi.advanceTimersByTimeAsync(26_000);
        await flushPromises();
        expect(deps.fetchJson).toHaveBeenCalledWith(
            `https://api-v2.soundcloud.com/resolve?url=${encodeURIComponent('https://soundcloud.com/artist/next')}&client_id=cid123`,
        );
        expect(deps.cache.prefetchAudio).toHaveBeenCalledTimes(1);
    });

    it('does nothing when the current track is not part of a list', async () => {
        const deps = makeDeps();
        deps.evalPage.mockResolvedValue([]);
        const svc = createSvc(deps);
        svc.onTrackUpdate(trackInfo());
        await vi.advanceTimersByTimeAsync(26_000);
        await flushPromises();
        expect(deps.fetchJson).not.toHaveBeenCalled();
    });

    it('rejects a next path that fails track validation', async () => {
        const deps = makeDeps();
        deps.isValidTrackPath.mockReturnValue(false);
        const svc = createSvc(deps);
        svc.onTrackUpdate(trackInfo());
        await vi.advanceTimersByTimeAsync(26_000);
        await flushPromises();
        expect(deps.fetchJson).not.toHaveBeenCalled();
    });

    it('does not touch the page when the cache is full', async () => {
        const deps = makeDeps();
        deps.cache.hasCacheRoom.mockReturnValue(false);
        const svc = createSvc(deps);
        svc.onTrackUpdate(trackInfo());
        await vi.advanceTimersByTimeAsync(26_000);
        expect(deps.evalPage).not.toHaveBeenCalled();
    });

    it('retries transient failures up to the attempt cap', async () => {
        const deps = makeDeps();
        deps.fetchJson.mockRejectedValue(new Error('boom'));
        const svc = createSvc(deps);
        svc.onTrackUpdate(trackInfo());

        await vi.advanceTimersByTimeAsync(26_000);
        await flushPromises();
        expect(deps.evalPage).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(20_000);
        await flushPromises();
        expect(deps.evalPage).toHaveBeenCalledTimes(2);

        await vi.advanceTimersByTimeAsync(21_000);
        await flushPromises();
        expect(deps.evalPage).toHaveBeenCalledTimes(3);

        await vi.advanceTimersByTimeAsync(21_000);
        await flushPromises();
        expect(deps.evalPage).toHaveBeenCalledTimes(MAX_PREFETCH_ATTEMPTS);
        expect(deps.cache.prefetchAudio).not.toHaveBeenCalled();
    });

    it('cancels a stale download on track switch and prefetches for the new track', async () => {
        const deps = makeDeps();
        let release: (stored: boolean) => void = () => undefined;
        deps.cache.prefetchAudio.mockImplementation(
            () =>
                new Promise<boolean>((resolve) => {
                    release = resolve;
                }),
        );
        const svc = createSvc(deps);
        svc.onTrackUpdate(trackInfo());
        await vi.advanceTimersByTimeAsync(26_000);
        await flushPromises();
        expect(deps.cache.prefetchAudio).toHaveBeenCalledTimes(1);
        const firstToken = deps.cache.prefetchAudio.mock.calls[0][3] as { cancelled: boolean };

        svc.onTrackUpdate(trackInfo({ url: 'https://soundcloud.com/artist/other', elapsed: '0:05' }));
        expect(firstToken.cancelled).toBe(true);

        deps.evalPage.mockResolvedValue([
            { path: '/artist/other', id: '7' },
            { path: '/artist/third', id: '77' },
        ]);
        deps.fetchJson.mockResolvedValue({
            urn: 'soundcloud:tracks:77',
            id: 77,
            media: {
                transcodings: [
                    {
                        url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:77/h/stream/hls',
                        format: { protocol: 'hls', mime_type: 'audio/mp4' },
                    },
                ],
            },
        });
        release(true);
        await flushPromises();

        await vi.advanceTimersByTimeAsync(26_000);
        await flushPromises();
        expect(deps.cache.prefetchAudio).toHaveBeenCalledTimes(2);
        expect(deps.cache.prefetchAudio.mock.calls[1][0]).toBe('soundcloud:tracks:77');
        expect(deps.cache.prefetchAudio.mock.calls[1][3]).not.toBe(firstToken);
    });

    it('keeps the download when the user skips to the prefetched track', async () => {
        const deps = makeDeps();
        deps.cache.prefetchAudio.mockImplementation(() => new Promise<boolean>(() => undefined));
        const svc = createSvc(deps);
        svc.onTrackUpdate(trackInfo());
        await vi.advanceTimersByTimeAsync(26_000);
        await flushPromises();
        const token = deps.cache.prefetchAudio.mock.calls[0][3] as { cancelled: boolean };

        svc.onTrackUpdate(trackInfo({ url: 'https://soundcloud.com/artist/next' }));
        expect(token.cancelled).toBe(false);
    });

    it('runs at most one prefetch at a time', async () => {
        const deps = makeDeps();
        deps.cache.prefetchAudio.mockImplementation(() => new Promise<boolean>(() => undefined));
        const svc = createSvc(deps);
        svc.onTrackUpdate(trackInfo());
        await vi.advanceTimersByTimeAsync(60_000);
        await flushPromises();
        expect(deps.evalPage).toHaveBeenCalledTimes(1);
        expect(deps.cache.prefetchAudio).toHaveBeenCalledTimes(1);
    });

    it('prefers the protocol the player itself requests', async () => {
        const deps = makeDeps();
        deps.cache.getLastMediaKind.mockReturnValue('progressive');
        deps.fetchJson.mockResolvedValue({
            urn: 'soundcloud:tracks:42',
            id: 42,
            media: {
                transcodings: [
                    {
                        url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:42/p/stream/progressive',
                        format: { protocol: 'progressive', mime_type: 'audio/mpeg' },
                    },
                    {
                        url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:42/h/stream/hls',
                        format: { protocol: 'hls', mime_type: 'audio/mp4' },
                    },
                ],
            },
        });
        const svc = createSvc(deps);
        svc.onTrackUpdate(trackInfo());
        await vi.advanceTimersByTimeAsync(26_000);
        await flushPromises();
        expect(deps.cache.prefetchAudio).toHaveBeenCalledWith(
            'soundcloud:tracks:42',
            'progressive',
            expect.stringContaining('/stream/progressive?client_id=cid123'),
            expect.anything(),
        );
    });

    it('does not prefetch a response that is not a track', async () => {
        const deps = makeDeps();
        deps.fetchJson.mockResolvedValue({ urn: 'soundcloud:playlists:9', kind: 'playlist' });
        const svc = createSvc(deps);
        svc.onTrackUpdate(trackInfo());
        await vi.advanceTimersByTimeAsync(26_000);
        await flushPromises();
        expect(deps.cache.prefetchAudio).not.toHaveBeenCalled();
    });
});
