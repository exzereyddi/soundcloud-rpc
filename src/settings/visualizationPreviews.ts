import type { VisualizationPreferences } from './visualizationControls';

/** Silent interface previews. No media elements, playback, or audio requests. */
export function installVisualizationPreviews(fragment: string): void {
    const page = window as Window & {
        __visualPreviewsInstalled?: boolean;
        __visualPreviewStats?: {
            callbacks: number;
            draws: number;
            hidden: boolean;
            active: boolean;
            visible: number;
            gpu: boolean;
        };
    };
    if (page.__visualPreviewsInstalled) return;
    page.__visualPreviewsInstalled = true;
    let preferences: VisualizationPreferences = { fullPage: false, effects: {} };
    addEventListener('sc-visual-preview-preferences', (event) => {
        const raw = (event as CustomEvent).detail;
        if (raw && typeof raw === 'object' && raw.effects && typeof raw.effects === 'object') preferences = raw;
    });
    const clamp = (value: unknown, min: number, max: number, fallback: number): number =>
        typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
    const modes: Record<string, number> = {
        opal: 0,
        'cosmic-cloud': 1,
        smoke: 3,
        bioluminescence: 4,
        'iridescent-metal': 5,
        'moon-veil': 6,
        'liquid-marble': 7,
        'pearl-glass': 8,
        singularity: 10,
        'mist-crown': 11,
    };
    const targets = new Map<
        HTMLButtonElement,
        { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D; cover: HTMLElement; visible: boolean }
    >();
    const surface = document.createElement('canvas');
    const gl = surface.getContext('webgl', {
        alpha: true,
        antialias: false,
        preserveDrawingBuffer: true,
        powerPreference: 'low-power',
    });
    let program: WebGLProgram | null = null;
    let buffer: WebGLBuffer | null = null;
    const uniforms: Record<string, WebGLUniformLocation | null> = {};
    if (gl) {
        const compile = (type: number, source: string): WebGLShader | null => {
            const shader = gl.createShader(type);
            if (!shader) return null;
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
                gl.deleteShader(shader);
                return null;
            }
            return shader;
        };
        const vertex = compile(gl.VERTEX_SHADER, 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}');
        const pixel = compile(gl.FRAGMENT_SHADER, fragment);
        if (vertex && pixel) {
            program = gl.createProgram();
            buffer = gl.createBuffer();
            if (program && buffer) {
                gl.attachShader(program, vertex);
                gl.attachShader(program, pixel);
                gl.linkProgram(program);
                if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
                    gl.deleteProgram(program);
                    program = null;
                } else {
                    gl.useProgram(program);
                    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
                    gl.bufferData(
                        gl.ARRAY_BUFFER,
                        new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
                        gl.STATIC_DRAW,
                    );
                    const attribute = gl.getAttribLocation(program, 'a');
                    gl.enableVertexAttribArray(attribute);
                    gl.vertexAttribPointer(attribute, 2, gl.FLOAT, false, 0, 0);
                    for (const key of [
                        'res',
                        'center',
                        'time',
                        'energy',
                        'bass',
                        'hit',
                        'mode',
                        'size',
                        'zoom',
                        'customColors',
                        'col1',
                        'col2',
                        'col3',
                    ])
                        uniforms[key] = gl.getUniformLocation(program, key);
                }
            }
        }
        if (vertex) gl.deleteShader(vertex);
        if (pixel) gl.deleteShader(pixel);
    }
    const stats = { callbacks: 0, draws: 0, hidden: false, active: false, visible: 0, gpu: Boolean(gl && program) };
    page.__visualPreviewStats = stats;
    const placeholder =
        '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="8" fill="#3b414a"/><g fill="#d5dae1"><rect x="10" y="31" width="2" height="9" rx="1"/><rect x="14" y="27" width="2" height="15" rx="1"/><rect x="18" y="23" width="2" height="19" rx="1"/><rect x="22" y="25" width="2" height="17" rx="1"/><path d="M28 42V27a12 12 0 0 1 22 3 6 6 0 1 1 0 12Z"/></g></svg>';
    const artwork = 'data:image/svg+xml,' + encodeURIComponent(placeholder);
    const image = new Image();
    image.src = artwork;
    const intersection = new IntersectionObserver(
        (entries) => {
            for (const entry of entries) {
                const target = targets.get(entry.target as HTMLButtonElement);
                if (target) target.visible = entry.isIntersecting;
            }
        },
        { rootMargin: '40px' },
    );
    function discover(): void {
        for (const [button] of targets)
            if (!button.isConnected) {
                intersection.unobserve(button);
                targets.delete(button);
            }
        for (const button of document.querySelectorAll<HTMLButtonElement>('.visual-options button[data-mode]')) {
            if (targets.has(button)) continue;
            const name = button.textContent ?? '';
            button.setAttribute('aria-label', name);
            button.textContent = '';
            const thumb = document.createElement('span');
            thumb.className = 'visual-preview';
            thumb.setAttribute('aria-hidden', 'true');
            const canvas = document.createElement('canvas');
            const context = canvas.getContext('2d');
            if (!context) continue;
            const cover = document.createElement('span');
            cover.className = 'visual-preview-cover';
            if (artwork) cover.style.backgroundImage = `url(${JSON.stringify(artwork)})`;
            thumb.append(canvas, cover);
            const label = document.createElement('span');
            label.className = 'visual-option-name';
            label.textContent = name;
            button.append(thumb, label);
            targets.set(button, { canvas, context, cover, visible: false });
            intersection.observe(button);
        }
    }
    const changes = new MutationObserver(discover);
    changes.observe(document.body, { childList: true, subtree: true });
    discover();
    let stopped = false,
        previous = 0,
        frame = 0;
    function draw(now: number): void {
        if (stopped) return;
        frame = requestAnimationFrame(draw);
        stats.callbacks++;
        stats.hidden = document.hidden;
        stats.active = document.body.classList.contains('visible');
        stats.visible = [...targets.values()].filter((target) => target.visible).length;
        if (document.hidden || !document.body.classList.contains('visible') || now - previous < 50) return;
        previous = now;
        const seconds = now / 1000;
        for (const [button, target] of targets) {
            if (!button.isConnected) continue;
            if (!target.visible) {
                // Offscreen Electron windows can defer IntersectionObserver notifications.
                const rect = button.getBoundingClientRect();
                const clip = button.closest('.scroll,.settings-content')?.getBoundingClientRect();
                if (
                    !rect.width ||
                    !rect.height ||
                    rect.bottom <= Math.max(0, clip?.top ?? 0) ||
                    rect.top >= Math.min(innerHeight, clip?.bottom ?? innerHeight)
                )
                    continue;
            }
            const w = Math.round(button.clientWidth),
                h = 108;
            if (w < 1) continue;
            const { canvas, context: paint } = target;
            stats.draws++;
            if (canvas.width !== w || canvas.height !== h) {
                canvas.width = w;
                canvas.height = h;
            }
            paint.clearRect(0, 0, w, h);
            const mode = button.dataset.mode ?? 'off';
            const index = modes[mode] ?? -1;
            const raw = preferences.effects[mode];
            const custom = raw?.colorMode === 'custom' && raw.colors?.length === 3 ? raw.colors : null;
            const speed = clamp(raw?.speed, 0.25, 3, 1),
                scale = clamp(raw?.scale, 0.5, 2, 1),
                sensitivity = clamp(raw?.sensitivity, 0.25, 4, 1);
            const time = seconds * speed;
            paint.globalAlpha = clamp(raw?.opacity, 0.1, 1, mode === 'liquid' ? 0.85 : 1);
            const cx = w / 2,
                cy = h / 2;
            if (index >= 0 && gl && program && !gl.isContextLost()) {
                if (surface.width !== w || surface.height !== h) {
                    surface.width = w;
                    surface.height = h;
                }
                gl.viewport(0, 0, w, h);
                gl.useProgram(program);
                gl.uniform2f(uniforms.res, w, h);
                gl.uniform2f(uniforms.center, 0, 0);
                gl.uniform1f(uniforms.time, time);
                gl.uniform1f(uniforms.energy, Math.min(1, 0.35 * sensitivity));
                gl.uniform1f(uniforms.bass, Math.min(1, 0.2 * sensitivity));
                gl.uniform1f(uniforms.hit, 0);
                gl.uniform1f(uniforms.mode, index);
                gl.uniform1f(uniforms.size, preferences.fullPage ? 0.82 : 0.48);
                gl.uniform1f(uniforms.zoom, scale);
                gl.uniform1f(uniforms.customColors, custom ? 1 : 0);
                if (custom)
                    for (let i = 0; i < 3; i++)
                        gl.uniform3fv(
                            uniforms['col' + (i + 1)],
                            [1, 3, 5].map((offset) => parseInt(custom[i].slice(offset, offset + 2), 16) / 255),
                        );
                else {
                    gl.uniform3f(uniforms.col1, 0.2, 0.5, 0.7);
                    gl.uniform3f(uniforms.col2, 0.6, 0.35, 0.7);
                    gl.uniform3f(uniforms.col3, 0.9, 0.65, 0.4);
                }
                gl.drawArrays(gl.TRIANGLES, 0, 6);
                paint.drawImage(surface, 0, 0);
            } else if (mode === 'blur' || mode === 'blur-rotate') {
                const offset = mode === 'blur-rotate' ? Math.sin(time) * 8 : 0;
                paint.save();
                paint.filter = 'blur(13px)';
                paint.globalAlpha *= 0.7;
                if (custom) {
                    const glow = paint.createLinearGradient(0, 0, w, h);
                    custom.forEach((c, i) => glow.addColorStop(i / 2, c));
                    paint.fillStyle = glow;
                    paint.fillRect(0, 0, w, h);
                } else if (image.complete && image.naturalWidth)
                    paint.drawImage(image, cx - 50 * scale + offset, cy - 50 * scale, 100 * scale, 100 * scale);
                else {
                    const glow = paint.createRadialGradient(cx + offset, cy, 2, cx, cy, 62);
                    glow.addColorStop(0, '#9baab3');
                    glow.addColorStop(1, '#8e81b000');
                    paint.fillStyle = glow;
                    paint.fillRect(0, 0, w, h);
                }
                paint.restore();
            } else if (mode === 'liquid') {
                paint.save();
                paint.filter = 'blur(9px)';
                for (let layer = 0; layer < 2; layer++) {
                    paint.beginPath();
                    for (let i = 0; i <= 80; i++) {
                        const angle = (i / 80) * Math.PI * 2;
                        const radius =
                            ((preferences.fullPage ? h * 0.53 : 37) +
                                Math.sin(angle * 3 + time * 1.8 + layer) * 7 * sensitivity +
                                Math.cos(angle * 5 - time) * 4) *
                            scale;
                        const x = cx + Math.cos(angle) * radius,
                            y = cy + Math.sin(angle) * radius;
                        if (i) paint.lineTo(x, y);
                        else paint.moveTo(x, y);
                    }
                    paint.closePath();
                    paint.fillStyle = custom ? custom[layer] : layer ? '#d39cb855' : '#89bedaaa';
                    paint.fill();
                }
                paint.restore();
            } else if (mode === 'spectrum' && preferences.fullPage) {
                paint.fillStyle = custom ? custom[0] : '#b58edf';
                for (let i = 0; i < 24; i++) {
                    const reach = (8 + (1 + Math.sin(i * 0.6 + time)) * 17 * sensitivity) * scale;
                    paint.fillRect((i * w) / 24, h - reach, w / 24 - 2, reach);
                }
            } else if (mode === 'spectrum') {
                paint.fillStyle = custom ? custom[0] : '#b58edf';
                for (let i = 0; i < 16; i++) {
                    const reach = (3 + (1 + Math.sin(i * 0.6 + time)) * 5 * sensitivity) * scale;
                    const step = i * 3.25;
                    paint.fillRect(cx - 26 + step, cy - 30 - reach, 2, reach);
                    paint.fillRect(cx - 26 + step, cy + 30, 2, reach);
                    paint.fillRect(cx - 30 - reach, cy - 26 + step, reach, 2);
                    paint.fillRect(cx + 30, cy - 26 + step, reach, 2);
                }
            }
        }
    }
    frame = requestAnimationFrame(draw);
    addEventListener(
        'pagehide',
        () => {
            stopped = true;
            cancelAnimationFrame(frame);
            changes.disconnect();
            intersection.disconnect();
            targets.clear();
            if (gl) {
                if (buffer) gl.deleteBuffer(buffer);
                if (program) gl.deleteProgram(program);
                gl.getExtension('WEBGL_lose_context')?.loseContext();
            }
        },
        { once: true },
    );
}
