import { afterEach, expect, it, vi } from 'vitest';
import { audioMonitorScript } from './audioMonitorService';

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

it('coalesces list mutations and skips control rescans while hidden without a resume backlog', async () => {
    vi.useFakeTimers();
    const observers: (() => void)[] = [];
    const events = new Map<string, () => void>();
    const querySelector = vi.fn(() => null);
    const document = {
        readyState: 'complete',
        hidden: false,
        body: {},
        querySelector,
        addEventListener: (name: string, handler: () => void) => events.set(name, handler),
    };
    vi.stubGlobal('document', document);
    vi.stubGlobal('window', { soundcloudAPI: { sendTrackUpdate: vi.fn() }, addEventListener: vi.fn() });
    vi.stubGlobal(
        'MutationObserver',
        class {
            constructor(callback: () => void) {
                observers.push(callback);
            }
            observe(): void {}
            disconnect(): void {}
        },
    );
    new Function(audioMonitorScript)();
    const bodyMutation = observers[observers.length - 1];
    querySelector.mockClear();
    for (let i = 0; i < 1000; i++) bodyMutation();
    expect(querySelector).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    const singleScan = querySelector.mock.calls.length;
    expect(singleScan).toBeGreaterThan(0);
    expect(singleScan).toBeLessThan(12);
    document.hidden = true;
    events.get('visibilitychange')?.();
    querySelector.mockClear();
    for (let i = 0; i < 1000; i++) bodyMutation();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(querySelector).not.toHaveBeenCalled();
    document.hidden = false;
    events.get('visibilitychange')?.();
    await vi.advanceTimersByTimeAsync(200);
    expect(querySelector).toHaveBeenCalledTimes(singleScan);
});
