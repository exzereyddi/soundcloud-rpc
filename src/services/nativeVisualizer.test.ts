import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installNativeVisualizer, nativeVisualizerShader, nativeVisualizerModes } from './nativeVisualizer';
import { normalizeVisualizationMode, visualizationValues } from '../settings/visualizationOptions';

describe('native cover visualizer', () => {
    let page: any;
    let document: any;
    let host: any;
    let artwork: any;
    let frames: Map<number, (now: number) => void>;
    let sequence: number;
    let pageEvents: Map<string, (event: any) => void>;
    let documentEvents: Map<string, () => void>;
    let context: any;
    let sources: any[];
    let heroVisible: boolean;
    const paint = {
        createPattern: vi.fn(() => ({ setTransform: vi.fn() })),
        save: vi.fn(),
        restore: vi.fn(),
        clip: vi.fn(),
        drawImage: vi.fn(),
        setTransform: vi.fn(),
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        closePath: vi.fn(),
        stroke: vi.fn(),
        fill: vi.fn(),
        createRadialGradient: () => ({ addColorStop: vi.fn() }),
    };
    beforeEach(() => {
        vi.useFakeTimers();
        frames = new Map();
        sequence = 0;
        pageEvents = new Map();
        documentEvents = new Map();
        sources = [];
        heroVisible = true;
        class FixtureElement {
            isConnected = true;
            style: any = {};
            dataset: any = {};
            children: any[] = [];
            className = '';
            textContent = '';
            classList = { add: vi.fn(), remove: vi.fn() };
            append(...items: any[]): void {
                this.children.push(...items);
            }
            prepend(item: any): void {
                this.children.unshift(item);
            }
            remove(): void {
                this.isConnected = false;
            }
            setAttribute = vi.fn();
            querySelector(selector: string): any {
                return this === host
                    ? artwork
                    : selector === 'img'
                      ? { currentSrc: 'file:///user-cover.jpg', complete: true, naturalWidth: 256 }
                      : null;
            }
            getBoundingClientRect(): any {
                return this === host
                    ? { left: 0, top: 0, width: 1200, height: 400, bottom: 400 }
                    : { left: 850, top: 32, width: 336, height: 336, bottom: 368 };
            }
            getContext(): any {
                return paint;
            }
        }
        host = new FixtureElement();
        artwork = new FixtureElement();
        page = {
            dispatchEvent: vi.fn(),
            addEventListener: (name: string, callback: (event: any) => void) => pageEvents.set(name, callback),
            removeEventListener: (name: string) => pageEvents.delete(name),
        };
        document = {
            hidden: false,
            createElement: () => new FixtureElement(),
            head: new FixtureElement(),
            documentElement: new FixtureElement(),
            body: new FixtureElement(),
            querySelector: () => (heroVisible ? host : null),
            querySelectorAll: () => [],
            addEventListener: (name: string, callback: () => void) => documentEvents.set(name, callback),
            removeEventListener: (name: string) => documentEvents.delete(name),
        };
        class FixtureNode {
            context: any;
            constructor(owner: any) {
                this.context = owner;
                sources.push(this);
            }
            connect = undefined;
            disconnect = vi.fn();
        }
        // A prototype method, as in Web Audio, allows checking the hook's exact call-through semantics.
        delete (FixtureNode.prototype as any).connect;
        (FixtureNode.prototype as any).connect = vi.fn(function (this: any, destination: any) {
            return destination;
        });
        context = {
            state: 'running',
            destination: {},
            createAnalyser: vi.fn(() => ({
                fftSize: 0,
                smoothingTimeConstant: 0,
                getByteFrequencyData: vi.fn((bins: Uint8Array) => bins.fill(230)),
                getFloatTimeDomainData: vi.fn((samples: Float32Array) => samples.fill(0.15)),
            })),
        };
        (host as any).ownerDocument = document;
        (artwork as any).ownerDocument = document;
        vi.stubGlobal('location', { origin: 'https://soundcloud.com' });
        vi.stubGlobal(
            'DOMMatrix',
            class {
                translate(): this {
                    return this;
                }
                scale(): this {
                    return this;
                }
            },
        );
        vi.stubGlobal('AudioNode', FixtureNode);
        vi.stubGlobal('window', page);
        vi.stubGlobal('document', document);
        vi.stubGlobal('getComputedStyle', () => ({ position: 'relative', backgroundImage: 'none' }));
        vi.stubGlobal('innerWidth', 1920);
        vi.stubGlobal('devicePixelRatio', 2);
        vi.stubGlobal('innerHeight', 900);
        vi.stubGlobal('requestAnimationFrame', (callback: (now: number) => void) => {
            frames.set(++sequence, callback);
            return sequence;
        });
        vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    });
    afterEach(() => {
        page.__scNativeVisualizer?.dispose();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.clearAllMocks();
    });
    function source(): any {
        const node = new (globalThis as any).AudioNode(context);
        // Remove the fixture's declared instance field so the production prototype hook is used.
        delete node.connect;
        return node;
    }
    function draw(now = 100): void {
        const entries = [...frames.entries()];
        frames.clear();
        for (const [, callback] of entries) callback(now);
    }
    it('exposes the same deduplicated mode set in settings and the native renderer', () => {
        expect([...visualizationValues].sort()).toEqual([...nativeVisualizerModes].sort());
        expect(visualizationValues).not.toContain('ink');
        expect(visualizationValues).not.toContain('chromatic-oil');
        expect(new Set(visualizationValues).size).toBe(visualizationValues.length);
        expect(nativeVisualizerModes.slice(5)).toHaveLength(10);
        expect(normalizeVisualizationMode('ink')).toBe('smoke');
        expect(normalizeVisualizationMode('chromatic-oil')).toBe('iridescent-metal');
        expect(normalizeVisualizationMode('not-a-mode')).toBe('off');
        expect(normalizeVisualizationMode(null)).toBe('off');
    });
    it.each([
        ['ink', 'smoke'],
        ['chromatic-oil', 'iridescent-metal'],
    ])('restores legacy %s as %s without replacing the existing audio tap', (legacy, canonical) => {
        installNativeVisualizer();
        const node = source();
        node.connect(context.destination);
        page.__scNativeVisualizer.setMode(canonical);
        draw();
        expect(context.createAnalyser).toHaveBeenCalledTimes(1);
        page.__scNativeVisualizer.setMode(legacy);
        draw(200);
        expect(context.createAnalyser).toHaveBeenCalledTimes(1);
        expect(node.disconnect).not.toHaveBeenCalled();
        expect(artwork.isConnected).toBe(true);
    });
    it('uses a bounded full-viewport layer and restores the native page when disabled', () => {
        installNativeVisualizer();
        page.__scNativeVisualizer.setPreferences({ fullPage: true, effects: {} });
        page.__scNativeVisualizer.setMode('blur');
        draw();
        const layer = document.body.children.find((child: any) => child.dataset.scVisualizer === '');
        expect(layer).toBeDefined();
        expect(layer.classList.add).toHaveBeenCalledWith('sc-viz-fullpage');
        expect(host.classList.add).toHaveBeenCalledWith('sc-native-viz-fullpage-hero');
        expect(artwork.isConnected).toBe(true);
        page.__scNativeVisualizer.setMode('off');
        expect(layer.isConnected).toBe(false);
        expect(document.documentElement.classList.remove).toHaveBeenCalledWith('sc-viz-page-root');
        expect(host.classList.remove).toHaveBeenCalledWith(
            'sc-native-viz-host',
            'sc-native-viz-relative',
            'sc-native-viz-fullpage-hero',
        );
    });
    it('applies independent opacity values and clamps page-originated preference input', () => {
        installNativeVisualizer();
        page.__scNativeVisualizer.setPreferences({
            effects: { blur: { opacity: 0.4 }, 'blur-rotate': { opacity: 999 } },
        });
        page.__scNativeVisualizer.setMode('blur');
        draw();
        expect(host.children[0].style.opacity).toBe('0.4');
        page.__scNativeVisualizer.setMode('blur-rotate');
        draw(200);
        expect(host.children[0].style.opacity).toBe('1');
    });
    it('lets sensitivity adjust the observed level without changing the source or output volume', () => {
        installNativeVisualizer();
        const node = source();
        node.connect(context.destination);
        page.__scNativeVisualizer.setPreferences({ effects: { spectrum: { sensitivity: 0.25 } } });
        page.__scNativeVisualizer.setMode('spectrum');
        draw();
        const quiet = page.__scNativeVisualizer.metrics().level;
        page.__scNativeVisualizer.setPreferences({ effects: { spectrum: { sensitivity: 4 } } });
        draw(200);
        expect(page.__scNativeVisualizer.metrics().level).toBeGreaterThan(quiet);
        expect(node.disconnect.mock.calls.every((args: any[]) => args.length === 1)).toBe(true);
    });
    it('serializes into the page without imported dependencies and starts disabled', () => {
        new Function(`return (${installNativeVisualizer.toString()})(${JSON.stringify(nativeVisualizerShader)})`)();
        expect(page.__scNativeVisualizer.status()).toBe('off');
        expect(frames.size).toBe(0);
        expect(context.createAnalyser).not.toHaveBeenCalled();
    });
    it.each(nativeVisualizerModes.slice(5))(
        'keeps native audio and cover intact when WebGL is unavailable for %s',
        (preset) => {
            installNativeVisualizer();
            const node = source();
            node.connect(context.destination);
            page.__scNativeVisualizer.setMode(preset);
            draw();
            expect(context.createAnalyser).toHaveBeenCalledTimes(1);
            expect(page.__scNativeVisualizer.status()).toBe('graphics-unavailable');
            expect(page.__scNativeVisualizer.metrics().shader).toBeNull();
            expect(artwork.isConnected).toBe(true);
            expect(node.disconnect.mock.calls.every((args: any[]) => args.length === 1)).toBe(true);
        },
    );
    it.each(['liquid', 'spectrum'])('preserves the original audio route and native artwork in %s mode', (mode) => {
        installNativeVisualizer();
        const node = source();
        expect(node.connect(context.destination)).toBe(context.destination);
        expect(context.createAnalyser).not.toHaveBeenCalled();
        page.__scNativeVisualizer.setMode(mode);
        draw();
        expect(context.createAnalyser).toHaveBeenCalledTimes(1);
        expect(page.__scNativeVisualizer.status()).toBe('active');
        expect(artwork.isConnected).toBe(true);
        expect(artwork.children).toHaveLength(0);
        page.__scNativeVisualizer.setMode('off');
        expect(node.disconnect).toHaveBeenCalledWith(context.createAnalyser.mock.results[0].value);
        expect(node.disconnect.mock.calls.every((args: any[]) => args.length === 1)).toBe(true);
        expect(frames.size).toBe(0);
    });
    it('renders blur without creating any audio graph or an ongoing animation loop', () => {
        installNativeVisualizer();
        page.__scNativeVisualizer.setMode('blur');
        draw();
        expect(page.__scNativeVisualizer.status()).toBe('blur');
        expect(context.createAnalyser).not.toHaveBeenCalled();
        expect(frames.size).toBe(0);
        expect(host.children[0].children[0].style.backgroundImage).toContain('user-cover.jpg');
    });
    it('places spectrum bars outside every edge of the native cover instead of beneath it', () => {
        installNativeVisualizer();
        const node = source();
        node.connect(context.destination);
        page.__scNativeVisualizer.setMode('spectrum');
        draw();
        const bars = paint.fillRect.mock.calls.slice(-128) as unknown as number[][];
        expect(bars).toHaveLength(128);
        expect(
            bars.every(([x, y, width, height]) => x + width <= 850 || x >= 1186 || y + height <= 32 || y >= 368),
        ).toBe(true);
        expect(bars.some(([, y]) => y < 32)).toBe(true);
        expect(bars.some(([, y]) => y > 368)).toBe(true);
    });
    it('waits without an error before playback instead of generating a fake beat', () => {
        installNativeVisualizer();
        page.__scNativeVisualizer.setMode('spectrum');
        draw();
        expect(page.__scNativeVisualizer.status()).toBe('waiting');
        expect(paint.fillRect).not.toHaveBeenCalled();
        expect(paint.stroke).not.toHaveBeenCalled();
    });
    it('lets spectrum decay to silence even when the frequency analyser retains a high reading', () => {
        installNativeVisualizer();
        const node = source();
        node.connect(context.destination);
        page.__scNativeVisualizer.setMode('spectrum');
        draw();
        const analyser = context.createAnalyser.mock.results[0].value;
        analyser.getFloatTimeDomainData.mockImplementation((samples: Float32Array) => samples.fill(0));
        analyser.getByteFrequencyData.mockImplementation((bytes: Uint8Array) => bytes.fill(255));
        for (let i = 1; i <= 100; i++) draw(100 + i * 40);
        paint.fillRect.mockClear();
        draw(4200);
        expect(paint.fillRect).not.toHaveBeenCalled();
        expect(analyser.minDecibels).toBe(-90);
        expect(analyser.maxDecibels).toBe(-6);
    });
    it('draws liquid as soft filled lobes without stacked contour strokes', () => {
        installNativeVisualizer();
        const node = source();
        node.connect(context.destination);
        page.__scNativeVisualizer.setMode('liquid');
        draw();
        expect(paint.drawImage).toHaveBeenCalledTimes(1);
        expect(paint.createPattern).toHaveBeenCalledTimes(2);
        expect(paint.fill).toHaveBeenCalledTimes(2);
        expect(paint.stroke).not.toHaveBeenCalled();
        expect(host.children[0].style.opacity).toBe('0.85');
        expect(host.children[0].children[1].style.opacity).toBe('1');
    });
    it('keeps quiet passages visible but smaller when both waveform and spectral amplitude fall', () => {
        installNativeVisualizer();
        const node = source();
        node.connect(context.destination);
        page.__scNativeVisualizer.setMode('spectrum');
        draw();
        const analyser = context.createAnalyser.mock.results[0].value;
        const area = () =>
            (paint.fillRect.mock.calls as unknown as number[][])
                .filter(([x, y, w, h]) => x + w <= 850 || x >= 1186 || y + h <= 32 || y >= 368)
                .reduce((sum, [, , w, h]) => sum + w * h, 0);
        for (let i = 1; i <= 30; i++) draw(100 + i * 40);
        paint.fillRect.mockClear();
        draw(1340);
        const loud = area();
        analyser.getFloatTimeDomainData.mockImplementation((samples: Float32Array) => samples.fill(0.01));
        analyser.getByteFrequencyData.mockImplementation((bytes: Uint8Array) => bytes.fill(160));
        for (let i = 1; i <= 60; i++) draw(1340 + i * 40);
        paint.fillRect.mockClear();
        draw(3780);
        expect(loud).toBeGreaterThan(0);
        expect(area()).toBeGreaterThan(0);
        expect(area()).toBeLessThan(loud * 0.6);
    });
    it('animates a blurred color drift without rotating the cover or opening an audio graph', () => {
        installNativeVisualizer();
        page.__scNativeVisualizer.setMode('blur-rotate');
        draw(100);
        const blur = host.children[0].children[0];
        const before = blur.style.transform;
        draw(200);
        expect(blur.style.transform).not.toBe(before);
        expect(blur.style.transform).not.toContain('rotate(');
        expect(blur.style.transform).toContain('translate(');
        expect(blur.style.filter).toBe('blur(68px)');
        expect(page.__scNativeVisualizer.status()).toBe('blur-rotate');
        expect(context.createAnalyser).not.toHaveBeenCalled();
        document.hidden = true;
        documentEvents.get('visibilitychange')!();
        expect(frames.size).toBe(0);
    });
    it('expands Liquid visibly on a loud attack and caches the cover texture between frames', () => {
        installNativeVisualizer();
        const node = source();
        node.connect(context.destination);
        page.__scNativeVisualizer.setMode('liquid');
        draw();
        const analyser = context.createAnalyser.mock.results[0].value;
        analyser.getFloatTimeDomainData.mockImplementation((samples: Float32Array) => samples.fill(0.01));
        analyser.getByteFrequencyData.mockImplementation((bytes: Uint8Array) => bytes.fill(150));
        for (let i = 1; i <= 50; i++) draw(100 + i * 40);
        const span = () => {
            const points = paint.lineTo.mock.calls as unknown as number[][];
            return Math.max(...points.map(([x]) => x)) - Math.min(...points.map(([x]) => x));
        };
        paint.lineTo.mockClear();
        draw(2140);
        const quiet = span();
        analyser.getFloatTimeDomainData.mockImplementation((samples: Float32Array) => samples.fill(0.5));
        analyser.getByteFrequencyData.mockImplementation((bytes: Uint8Array) => bytes.fill(255));
        for (let i = 1; i <= 8; i++) draw(2140 + i * 40);
        paint.lineTo.mockClear();
        draw(2500);
        expect(span()).toBeGreaterThan(quiet * 1.1);
        expect(paint.drawImage).toHaveBeenCalledTimes(1);
    });
    it('can observe a detached existing media element without changing playback or its promise', () => {
        const playback = Promise.resolve();
        const originalPlay = vi.fn(() => playback);
        const track = { stop: vi.fn() };
        const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
        class Media {
            paused = false;
            ended = false;
            play = undefined;
            captureStream = vi.fn(() => stream);
        }
        delete (Media.prototype as any).play;
        (Media.prototype as any).play = originalPlay;
        vi.stubGlobal('HTMLMediaElement', Media);
        const captureContext = {
            ...context,
            createMediaStreamSource: vi.fn(() => source()),
            resume: vi.fn(() => Promise.resolve()),
            close: vi.fn(() => Promise.resolve()),
        };
        vi.stubGlobal(
            'AudioContext',
            class {
                constructor() {
                    return captureContext;
                }
            },
        );
        installNativeVisualizer();
        const media = new Media();
        delete media.play;
        expect((media as any).play()).toBe(playback);
        expect(originalPlay).toHaveBeenCalledTimes(1);
        page.__scNativeVisualizer.setMode('spectrum');
        draw();
        expect(media.captureStream).toHaveBeenCalledTimes(1);
        expect(captureContext.createMediaStreamSource).toHaveBeenCalledWith(stream);
        expect(page.__scNativeVisualizer.status()).toBe('active');
        media.paused = true;
        draw(200);
        expect(page.__scNativeVisualizer.status()).toBe('paused');
        expect(host.children[0].children[2].textContent).toBe('');
        page.__scNativeVisualizer.setMode('off');
        expect(track.stop).toHaveBeenCalledTimes(1);
        expect(captureContext.close).toHaveBeenCalledTimes(1);
    });
    it('suspends frames and analyser branches while hidden and resumes without accumulated work', async () => {
        installNativeVisualizer();
        const node = source();
        node.connect(context.destination);
        page.__scNativeVisualizer.setMode('liquid');
        draw();
        document.hidden = true;
        documentEvents.get('visibilitychange')!();
        expect(frames.size).toBe(0);
        expect(node.disconnect).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(120_000);
        expect(frames.size).toBe(0);
        expect(context.createAnalyser).toHaveBeenCalledTimes(1);
        document.hidden = false;
        documentEvents.get('visibilitychange')!();
        expect(frames.size).toBe(1);
        expect(context.createAnalyser).toHaveBeenCalledTimes(2);
    });
    it('releases audio branches and animation when the native hero leaves the route', async () => {
        installNativeVisualizer();
        const node = source();
        node.connect(context.destination);
        page.__scNativeVisualizer.setMode('spectrum');
        draw();
        heroVisible = false;
        host.isConnected = false;
        await vi.advanceTimersByTimeAsync(750);
        draw(1000);
        expect(node.disconnect).toHaveBeenCalledTimes(1);
        expect(frames.size).toBe(0);
        page.__scNativeVisualizer.dispose();
        expect(pageEvents.size).toBe(0);
        expect(documentEvents.size).toBe(0);
    });
});
