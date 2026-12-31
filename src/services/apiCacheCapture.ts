/** Standalone main-world installer: executeInMainWorld serializes this function without closures. */
export function installApiCacheCapture(): void {
    const page = window as unknown as Window & {
        __scApiCacheCaptureInstalled?: boolean;
        soundcloudAPI?: {
            captureApiResponse(url: string, text: string): void;
            observeSnapshotPage?(url: string, text: string): void;
            observeApiIdentity?(id: number): void;
        };
        __scConsumeArtworkResponse?: (url: string, text: string) => void;
        __scConsumePaginationResponse?: (url: string, text: string) => void;
        __scRenderPreparedResponse?: (url: string, text: string) => void;
        __scLikesNativeFetch?: typeof fetch;
        __scLikesRequestDiagnostics?: {
            event: string;
            credentials: boolean;
            status: number;
            limit: string | null;
            elapsedMs: number;
            atMs: number;
        }[];
    };
    if (page.__scApiCacheCaptureInstalled) return;
    page.__scApiCacheCaptureInstalled = true;
    const maxBytes = 128 * 1024 * 1024;
    function allowed(raw: string): boolean {
        try {
            const url = new URL(raw, window.location.href);
            return (
                url.origin === 'https://api-v2.soundcloud.com' &&
                [
                    /^\/users\/\d+$/,
                    /^\/me$/,
                    /^\/users\/\d+\/likes/,
                    /^\/users\/\d+\/track_likes/,
                    /^\/me\/track_likes\/ids/,
                    /^\/users\/\d+\/(tracks|playlists|playlists_without_albums|albums|reposts|track_and_playlist_reposts|popular-tracks|comments|followings|followers)/,
                    /^\/stream/,
                    /^\/tracks\/\d+\/related/,
                    /^\/search(?:\/(tracks|users|playlists|albums))?$/,
                    /^\/mixed-selections$/,
                    /^\/me\/play-history\/tracks$/,
                ].some((pattern) => pattern.test(url.pathname))
            );
        } catch {
            return false;
        }
    }
    function send(url: string, text: string, persist: boolean): void {
        // A UTF-16 code unit needs at most three UTF-8 bytes. Most list pages
        // are small enough that allocating another encoded copy is unnecessary.
        if (
            text.length > maxBytes ||
            (text.length > maxBytes / 3 && new TextEncoder().encode(text).byteLength > maxBytes)
        )
            return;
        try {
            if (new URL(url).pathname === '/me') {
                const user = JSON.parse(text);
                if (Number.isSafeInteger(user?.id) && user.id > 0) page.soundcloudAPI?.observeApiIdentity?.(user.id);
                return;
            }
            page.__scConsumeArtworkResponse?.(url, text);
            page.__scConsumePaginationResponse?.(url, text);
            if (!persist) page.__scRenderPreparedResponse?.(url, text);
            if (persist) page.soundcloudAPI?.captureApiResponse(url, text);
            page.soundcloudAPI?.observeSnapshotPage?.(url, text);
        } catch {
            /* Native page requests must remain unaffected. */
        }
    }
    async function copy(url: string, response: Response, persist: boolean): Promise<void> {
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        try {
            reader = response.clone().body?.getReader();
            if (!reader) return;
            const decoder = new TextDecoder();
            let length = 0;
            let text = '';
            while (true) {
                const chunk = await reader.read();
                if (chunk.done) break;
                length += chunk.value.byteLength;
                if (length > maxBytes) {
                    void reader.cancel().catch(() => undefined);
                    return;
                }
                text += decoder.decode(chunk.value, { stream: true });
            }
            send(url, text + decoder.decode(), persist);
        } catch {
            /* Failed/aborted responses are never saved. */
        } finally {
            reader?.releaseLock();
        }
    }
    const nativeFetch = window.fetch;
    let identityPending = false;
    let identityAt = 0;
    function identity(url: string, headers: HeadersInit | undefined, credentials: RequestCredentials) {
        if (
            !page.soundcloudAPI?.observeApiIdentity ||
            identityPending ||
            Date.now() - identityAt < 60_000 ||
            !allowed(url)
        )
            return;
        if (new URL(url).pathname === '/me') return;
        const clientId = new URL(url).searchParams.get('client_id');
        if (!clientId) return;
        identityPending = true;
        identityAt = Date.now();
        void nativeFetch
            .call(window, 'https://api-v2.soundcloud.com/me?client_id=' + encodeURIComponent(clientId), {
                headers,
                credentials,
                signal: AbortSignal.timeout(10_000),
            })
            .then(async (response) => {
                if (!response.ok) {
                    if (response.status === 401 || response.status === 403) page.soundcloudAPI?.observeApiIdentity?.(0);
                    return;
                }
                const user = await response.json();
                if (Number.isSafeInteger(user?.id) && user.id > 0) page.soundcloudAPI?.observeApiIdentity?.(user.id);
            })
            .catch(() => undefined)
            .finally(() => {
                identityPending = false;
            });
    }
    page.__scLikesNativeFetch = nativeFetch.bind(window);
    window.fetch = function (...args: Parameters<typeof fetch>): ReturnType<typeof fetch> {
        return nativeFetch.apply(this, args).then((response) => {
            try {
                const input = args[0];
                const url = new URL(input instanceof Request ? input.url : String(input), window.location.href).href;
                const method = args[1]?.method ?? (input instanceof Request ? input.method : 'GET');
                if (new URL(url).pathname === '/me' && (response.status === 401 || response.status === 403))
                    page.soundcloudAPI?.observeApiIdentity?.(0);
                if (method.toUpperCase() === 'GET')
                    identity(
                        url,
                        args[1]?.headers ?? (input instanceof Request ? input.headers : undefined),
                        args[1]?.credentials ?? (input instanceof Request ? input.credentials : 'same-origin'),
                    );
                const persist = !response.url.startsWith('sc-cache:');
                if (
                    method.toUpperCase() === 'GET' &&
                    allowed(url) &&
                    response.status === 200 &&
                    (persist || page.__scConsumeArtworkResponse || page.__scConsumePaginationResponse)
                )
                    void copy(url, response, persist);
            } catch {
                /* Keep the native response even if observing it fails. */
            }
            return response;
        });
    };
    const nativeOpen = XMLHttpRequest.prototype.open;
    const requests = new WeakMap<
        XMLHttpRequest,
        { url: string; method: string; started: number; headers: Record<string, string> }
    >();
    const setHeader = XMLHttpRequest.prototype.setRequestHeader;
    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
        setHeader.call(this, name, value);
        const request = requests.get(this);
        if (request && page.soundcloudAPI?.observeApiIdentity && allowed(request.url)) request.headers[name] = value;
    };
    const observed = new WeakSet<XMLHttpRequest>();
    function diagnostic(xhr: XMLHttpRequest, event: string) {
        if (!page.__scConsumePaginationResponse) return;
        const request = requests.get(xhr);
        if (!request || !/\/track_likes(?:\?|$)/.test(request.url)) return;
        const list = (page.__scLikesRequestDiagnostics ??= []);
        list.push({
            event,
            credentials: xhr.withCredentials,
            status: xhr.status,
            limit: new URL(request.url).searchParams.get('limit'),
            elapsedMs: Math.round(performance.now() - request.started),
            atMs: Math.round(performance.now()),
        });
        if (list.length > 32) list.shift();
    }
    XMLHttpRequest.prototype.open = function (
        this: XMLHttpRequest,
        method: string,
        url: string | URL,
        ...rest: unknown[]
    ): void {
        const result = Reflect.apply(nativeOpen, this, [method, url, ...rest]);
        requests.set(this, {
            method: String(method).toUpperCase(),
            url: new URL(String(url), window.location.href).href,
            started: performance.now(),
            headers: {},
        });
        if (!observed.has(this)) {
            observed.add(this);
            this.addEventListener('error', () => diagnostic(this, 'error'));
            this.addEventListener('load', () => {
                diagnostic(this, 'load');
                try {
                    const request = requests.get(this);
                    if (
                        request &&
                        new URL(request.url).pathname === '/me' &&
                        (this.status === 401 || this.status === 403)
                    )
                        page.soundcloudAPI?.observeApiIdentity?.(0);
                    if (!request || request.method !== 'GET' || !allowed(request.url) || this.status !== 200) return;
                    identity(request.url, request.headers, this.withCredentials ? 'include' : 'same-origin');
                    const persist = !this.responseURL.startsWith('sc-cache:');
                    if (!persist && !page.__scConsumeArtworkResponse && !page.__scConsumePaginationResponse) return;
                    // Finish the site's load handlers before optional metadata parsing,
                    // serialization and IPC. Snapshot this response before XHR reuse.
                    const responseType = this.responseType;
                    const response =
                        responseType === '' || responseType === 'text'
                            ? this.responseText
                            : responseType === 'json'
                              ? this.response
                              : undefined;
                    if (response !== undefined)
                        setTimeout(() => {
                            try {
                                send(
                                    request.url,
                                    responseType === 'json' ? JSON.stringify(response) : response,
                                    persist,
                                );
                            } catch {
                                /* Optional capture cannot interrupt native rendering. */
                            }
                        }, 0);
                } catch {
                    /* Native XHR events and response types remain unaffected. */
                }
            });
        }
        return result;
    } as typeof XMLHttpRequest.prototype.open;
}
