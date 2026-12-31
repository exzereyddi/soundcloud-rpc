import { describe, expect, it, vi } from 'vitest';
import { ProxyService } from './proxyService';

describe('active account proxy', () => {
    it('applies and removes the proxy on the supplied content session', async () => {
        const defaultSession = { setProxy: vi.fn() };
        const accountSession: any = { setProxy: vi.fn().mockResolvedValue(undefined) };
        const values: Record<string, unknown> = { proxyEnabled: true, proxyHost: 'localhost', proxyPort: '8080' };
        const store: any = { get: (key: string) => values[key] };
        const service = new ProxyService(accountSession, store, vi.fn());
        await service.apply();
        values.proxyEnabled = false;
        await service.apply();
        expect(accountSession.setProxy.mock.calls).toEqual([
            [{ proxyRules: 'http://localhost:8080' }],
            [{ mode: 'direct' }],
        ]);
        expect(defaultSession.setProxy).not.toHaveBeenCalled();
    });
});
