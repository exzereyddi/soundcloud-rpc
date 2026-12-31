import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebhookService } from './webhookService';

const track = (title: string) => ({
    title,
    author: 'Fixture',
    duration: '0:10',
    elapsed: '0:04',
    url: 'https://soundcloud.com/fixture/' + title,
    artwork: '',
});
function fixture(percentage = 50) {
    const values: Record<string, unknown> = {
        webhookEnabled: true,
        webhookUrl: 'https://example.invalid/mock',
        webhookTriggerPercentage: percentage,
        trackParserEnabled: false,
    };
    const store: any = {
        get: (key: string, fallback: unknown) => values[key] ?? fallback,
        set: (key: string, value: unknown) => {
            values[key] = value;
        },
    };
    return new WebhookService(store);
}
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});
describe('webhook scheduling', () => {
    it('does not mark a newer track sent when an earlier request finishes', async () => {
        vi.useFakeTimers();
        let finish!: (value: { ok: boolean }) => void;
        const fetch = vi
            .fn()
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        finish = resolve;
                    }),
            )
            .mockResolvedValue({ ok: true });
        vi.stubGlobal('fetch', fetch);
        const service = fixture();
        await service.updateTrackInfo(track('A'));
        await vi.advanceTimersByTimeAsync(5000);
        await service.updateTrackInfo(track('B'));
        finish({ ok: true });
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(5000);
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(JSON.parse(fetch.mock.calls[1][1].body).track).toBe('B');
    });
    it('sends a zero-percent webhook immediately instead of waiting for half the track', async () => {
        vi.useFakeTimers();
        const fetch = vi.fn().mockResolvedValue({ ok: true });
        vi.stubGlobal('fetch', fetch);
        const service = fixture(0);
        await service.updateTrackInfo(track('Zero'));
        expect(fetch).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(5000);
        expect(fetch).toHaveBeenCalledTimes(1);
    });
});
