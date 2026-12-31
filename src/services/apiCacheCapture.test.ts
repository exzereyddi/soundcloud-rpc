import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installApiCacheCapture } from './apiCacheCapture';

describe('native API capture observer', () => {
    const url = 'https://api-v2.soundcloud.com/users/42/likes?offset=50';
    let nativeFetch: ReturnType<typeof vi.fn>;
    let capture: ReturnType<typeof vi.fn>;
    let FakeXHR: any;
    let nativeOpen: ReturnType<typeof vi.fn>;
    beforeEach(() => {
        nativeFetch = vi.fn();
        capture = vi.fn();
        FakeXHR = class extends EventTarget {
            status = 200;
            responseType = '';
            responseURL = url;
            responseText = '{"collection":[]}';
            response: unknown = null;
        };
        nativeOpen = vi.fn(() => 'native-result');
        FakeXHR.prototype.open = nativeOpen;
        vi.stubGlobal('XMLHttpRequest', FakeXHR);
        vi.stubGlobal('window', {
            fetch: nativeFetch,
            location: { href: 'https://soundcloud.com/you/likes' },
            soundcloudAPI: { captureApiResponse: capture },
        });
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });
    it('keeps the original response readable while asynchronously copying it once', async () => {
        const response = new Response('{"collection":[42]}');
        nativeFetch.mockResolvedValue(response);
        installApiCacheCapture();
        expect(await window.fetch(url)).toBe(response);
        expect(await response.json()).toEqual({ collection: [42] });
        await vi.waitFor(() => expect(capture).toHaveBeenCalledExactlyOnceWith(url, '{"collection":[42]}'));
        expect(nativeFetch).toHaveBeenCalledExactlyOnceWith(url);
    });
    it('is idempotent and preserves rejection identity', async () => {
        const failure = new Error('offline');
        nativeFetch.mockRejectedValue(failure);
        installApiCacheCapture();
        const wrapped = window.fetch;
        installApiCacheCapture();
        expect(window.fetch).toBe(wrapped);
        await expect(window.fetch(url)).rejects.toBe(failure);
        expect(nativeFetch).toHaveBeenCalledTimes(1);
        expect(capture).not.toHaveBeenCalled();
    });
    it.each([
        ['https://example.com/users/42/likes', 'GET', 200, ''],
        [url, 'POST', 200, ''],
        [url, 'GET', 403, ''],
        [url, 'GET', 200, 'sc-cache://api/fixture.json'],
    ])('does not clone unrelated, failed or cached responses', async (requestUrl, method, status, responseUrl) => {
        const response = new Response('{}', { status });
        Object.defineProperty(response, 'url', { value: responseUrl });
        const clone = vi.spyOn(response, 'clone');
        nativeFetch.mockResolvedValue(response);
        installApiCacheCapture();
        expect(await window.fetch(requestUrl, { method })).toBe(response);
        expect(clone).not.toHaveBeenCalled();
        expect(capture).not.toHaveBeenCalled();
    });
    it('captures native XHR text and json without altering open arguments or return value', async () => {
        installApiCacheCapture();
        const xhr = new FakeXHR();
        expect(xhr.open('GET', url, true, 'username', 'password')).toBe('native-result');
        expect(nativeOpen).toHaveBeenCalledExactlyOnceWith('GET', url, true, 'username', 'password');
        xhr.dispatchEvent(new Event('load'));
        expect(capture).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce());
        expect(capture).toHaveBeenLastCalledWith(url, '{"collection":[]}');
        xhr.responseType = 'json';
        xhr.response = { collection: [42] };
        xhr.dispatchEvent(new Event('load'));
        await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(2));
        expect(capture).toHaveBeenLastCalledWith(url, '{"collection":[42]}');
        xhr.responseURL = 'sc-cache://api/fixture.json';
        xhr.dispatchEvent(new Event('load'));
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(capture).toHaveBeenCalledTimes(2);
    });
    it('lets native load handlers render before optional capture and keeps reused XHR responses separate', async () => {
        const order: string[] = [];
        capture.mockImplementation(() => order.push('capture'));
        installApiCacheCapture();
        const xhr = new FakeXHR();
        xhr.open('GET', url);
        xhr.addEventListener('load', () => order.push('native-render'));
        xhr.dispatchEvent(new Event('load'));
        xhr.open('GET', 'https://api-v2.soundcloud.com/users/42/tracks');
        xhr.responseText = '{"collection":[99]}';
        xhr.dispatchEvent(new Event('load'));
        expect(order).toEqual(['native-render', 'native-render']);
        await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(2));
        expect(capture.mock.calls).toEqual([
            [url, '{"collection":[]}'],
            ['https://api-v2.soundcloud.com/users/42/tracks', '{"collection":[99]}'],
        ]);
        expect(order).toEqual(['native-render', 'native-render', 'capture', 'capture']);
    });
    it('feeds cached list metadata to eager covers without extending its disk TTL', async () => {
        const artwork = vi.fn();
        const prepared = vi.fn();
        (window as any).__scConsumeArtworkResponse = artwork;
        (window as any).__scRenderPreparedResponse = prepared;
        const response = new Response('{"collection":[]}');
        Object.defineProperty(response, 'url', { value: 'sc-cache://api/fixture.json' });
        nativeFetch.mockResolvedValue(response);
        installApiCacheCapture();
        await window.fetch(url);
        await vi.waitFor(() => expect(artwork).toHaveBeenCalledExactlyOnceWith(url, '{"collection":[]}'));
        expect(prepared).toHaveBeenCalledExactlyOnceWith(url, '{"collection":[]}');
        expect(capture).not.toHaveBeenCalled();
    });
    it('passes original fetch authorization and credentials unchanged without copying headers', async () => {
        nativeFetch.mockResolvedValue(new Response('{"collection":[]}'));
        installApiCacheCapture();
        const options: RequestInit = { headers: { Authorization: 'OAuth fixture-only' }, credentials: 'include' };
        await window.fetch(url, options);
        expect(nativeFetch).toHaveBeenCalledExactlyOnceWith(url, options);
        expect(nativeFetch).toHaveBeenCalledOnce();
    });
    it('observes exact public profile metadata while leaving /me authentication native', async () => {
        nativeFetch.mockResolvedValue(new Response('{"id":42}'));
        installApiCacheCapture();
        await window.fetch('https://api-v2.soundcloud.com/users/42');
        await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce());
        nativeFetch.mockResolvedValue(new Response('{"id":42}'));
        await window.fetch('https://api-v2.soundcloud.com/me');
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(capture).toHaveBeenCalledOnce();
    });
    it('confirms snapshot identity with the original session headers and sends only the user id', async () => {
        const identity = vi.fn();
        (window as any).soundcloudAPI.observeApiIdentity = identity;
        nativeFetch
            .mockResolvedValueOnce(new Response('{"collection":[]}'))
            .mockResolvedValueOnce(new Response('{"id":42,"private_data":"not forwarded"}'));
        installApiCacheCapture();
        const options: RequestInit = { headers: { Authorization: 'OAuth fixture-only' }, credentials: 'include' };
        await window.fetch(url + '&client_id=fixture', options);
        await vi.waitFor(() => expect(identity).toHaveBeenCalledExactlyOnceWith(42));
        expect(nativeFetch.mock.calls[1][0]).toBe('https://api-v2.soundcloud.com/me?client_id=fixture');
        expect(nativeFetch.mock.calls[1][1]).toMatchObject({ headers: options.headers, credentials: 'include' });
        nativeFetch.mockResolvedValue(new Response('{"collection":[]}'));
        await window.fetch(url + '&client_id=fixture', options);
        expect(nativeFetch).toHaveBeenCalledTimes(3);
    });
});
