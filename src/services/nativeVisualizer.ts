import type { VisualizationControls, VisualizationPreferences } from '../settings/visualizationControls';

export const nativeVisualizerShader = `
precision highp float;
uniform vec2 res,center;
uniform float time,energy,bass,hit,mode,size,zoom,customColors;
uniform vec3 col1,col2,col3;
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453123);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),f.x),f.y);}
float fbm(vec2 p){float v=0.,a=.5;mat2 m=mat2(.8,.6,-.6,.8);for(int i=0;i<4;i++){v+=a*noise(p);p=m*p*2.03+vec2(8.7,2.1);a*=.5;}return v;}
mat2 rot(float a){return mat2(cos(a),-sin(a),sin(a),cos(a));}
vec3 pal(float t){return mix(mix(col1,col2,smoothstep(.15,.7,t)),col3,smoothstep(.65,1.,t));}
vec3 hue(float t){return .52+.48*cos(6.28318*(vec3(.02,.35,.64)+t));}
float bloom(float d,float w){return exp(-abs(d)*w);}
float disc(vec2 p,float r,float k){return exp(-dot(p,p)/(r*r)*k);}
vec2 warp(vec2 p,float t){return vec2(fbm(p*2.4+vec2(t*.15,-t*.11)),fbm(p*2.3+vec2(-t*.12,5.+t*.08)))-.5;}
float cells(vec2 p){vec2 id=floor(p),f=fract(p);float d1=9.,d2=9.;for(int x=-1;x<=1;x++){for(int y=-1;y<=1;y++){vec2 g=vec2(float(x),float(y));vec2 o=.5+.36*sin(time*.3+6.28318*vec2(hash(id+g),hash(id+g+12.)));float d=length(g+o-f);if(d<d1){d2=d1;d1=d;}else if(d<d2)d2=d;}}return d2-d1;}
void main(){
 vec2 uv=gl_FragCoord.xy/res,p=(gl_FragCoord.xy-.5*res)/res.y;
 // Keep rings outside the artwork. Fields instead span the panel, including
 // the wide area to the left of the opaque native cover.
 bool ring=mode<.5||mode>9.5;
 float pulse=1.+.045*bass+.055*clamp(hit,0.,1.);
 p=(p-(ring?center:center*.25))/(pulse*(ring?mix(1.,zoom,.24):zoom));
 float t=time,r=length(p),ang=atan(p.y,p.x),s=max(.14,size*.5),e=energy,b=bass;
 vec3 c=vec3(0.);float n=0.,f=0.,a=0.;vec2 q=p;
 if(mode<0.5){
  q=p+warp(p*1.6,t)*(.12+e*.15);float edge=s*1.38+.04*sin(ang*3.+t)+.026*cos(ang*5.-t*.7)+b*.05;
  f=bloom(length(q)-edge,16.)*(.65+e*.65);c+=pal(fbm(q*5.+t*.1))*f;c+=hue(ang/6.28318530718+t*.025)*disc(q,s*1.8,2.)*.13;
 }else if(mode<1.5){
  q=rot(t*.025)*p;n=fbm(q*2.5+warp(q,t)*2.+vec2(t*.04,0.));f=pow(n,2.8)*exp(-r*r*1.2);
  c+=mix(vec3(.12,.2,.6),vec3(.7,.22,.55),n)*f*(2.+e*2.);c+=col3*pow(fbm(q*7.+t*.04),12.)*exp(-r*r)*3.;
 }else if(mode<2.5){
  q=p+warp(p*1.4,t)*.45;n=fbm(q*3.1+vec2(0.,-t*.12));f=smoothstep(.25,.78,n)*exp(-r*r*1.4);c+=pal(n)*f*(.7+e);c-=vec3(.08)*pow(fbm(q*5.+t*.1),2.)*f;
 }else if(mode<3.5){
  q=p;for(int j=0;j<3;j++){q+=warp(q*1.7,t+float(j))*.21;}n=fbm(q*3.+vec2(t*.04,-t*.13));f=pow(n,2.)*exp(-r*r*.85);c+=pal(n)*f*(1.+e);c+=vec3(.3,.4,.6)*pow(n,7.)*.9;
 }else if(mode<4.5){
  float field=fbm(p*4.+warp(p,t)*3.);f=pow(smoothstep(.35,.8,field),3.)*exp(-r*r*1.6);c+=mix(vec3(.04,.44,.52),vec3(.24,.9,.55),field)*f*(1.+e*1.3);c+=vec3(.55,1.,.85)*pow(field,13.)*4.;
 }else if(mode<5.5){
  q=rot(.2*sin(t*.12))*p;float height=fbm(q*3.+warp(q,t)*1.8);float metal=.5+.5*sin(height*18.+q.x*3.+t*.3);c+=hue(height*1.3+t*.025)*pow(metal,1.6)*exp(-r*r*.7)*(.3+e*.7);c+=vec3(.8,.88,.95)*pow(metal,20.)*.45;
 }else if(mode<6.5){
  q=p+warp(p*1.3,t)*.3;n=fbm(q*3.+vec2(-t*.035,t*.065));float veil=pow(smoothstep(.25,.75,n),2.)*exp(-r*r*.8);c+=mix(vec3(.13,.2,.4),vec3(.66,.77,.9),n)*veil*(.45+e*.6);c+=vec3(.58,.68,.85)*pow(n,10.)*.7;
 }else if(mode<7.5){
  q=p+warp(p,t)*.25;n=fbm(q*2.3+vec2(t*.035,0.));float marble=.5+.5*sin(q.x*8.+q.y*3.+n*12.);c+=mix(vec3(.04,.06,.15),mix(col2,col3,marble),pow(marble,3.))*exp(-r*r*.7)*(.65+e);c+=vec3(.65,.75,.9)*pow(marble,25.)*.3;
 }else if(mode<8.5){
  q=p+warp(p*2.,t)*.12;float glass=fbm(q*4.+t*.04);float sheen=pow(.5+.5*cos(glass*13.+p.x*3.),5.);c+=hue(glass*.75+.15)*sheen*exp(-r*r)*(.4+e);c+=vec3(.65,.8,.9)*pow(sheen,4.)*.35;
 }else if(mode<9.5){
  q=p+warp(p,t)*.24;n=fbm(q*3.+warp(q,t)*2.);float film=.5+.5*sin(n*16.+r*5.-t*.2);c+=hue(n*1.6+t*.015)*pow(film,1.7)*exp(-r*r*.8)*(.35+e*.65);c+=vec3(.75,.85,.95)*pow(film,24.)*.2;
 }else if(mode<10.5){
  q=rot(t*.04)*p;n=fbm(q*3.+warp(q,t)*1.8);float core=s*1.18+.055*sin(ang*3.+t*.4)+b*.04;float d=length(q+warp(q,t)*.08)-core;f=bloom(d,10.);c+=mix(vec3(.12,.3,.5),vec3(.6,.35,.67),n)*f*(.55+e);c+=col3*pow(n,8.)*f*.7;c*=1.-disc(p,s*.55,3.)*.65;
 }else if(mode<11.5){
  float crown=r-s*1.45-b*.05;float mist=fbm(vec2(cos(ang+t*.15),sin(ang+t*.15))*3.+vec2(r*3.,-t*.25));f=bloom(crown+mist*.15,12.);c+=mix(col1,col2,mist)*f*(.45+e);c+=col3*pow(mist,8.)*f*.7;
 } // Gentle bloom and film response; dark edges keep the cover and title readable.
 if(customColors>.5)c=pal(fbm(p*2.+t*.04))*max(max(c.r,c.g),c.b);
 float vignette=1.-.35*smoothstep(.25,1.35,length((uv-.5)*vec2(res.x/res.y,1.)));
 // Premultiplied output: luminous intensity is applied only once in Chromium.
 c=vignette*.62*(1.-exp(-max(c,vec3(0.))*2.45));
 float grain=(hash(gl_FragCoord.xy+fract(t)*170.)-.5)/255.;
 float alpha=min(.85,max(max(c.r,c.g),c.b)*1.55);
 gl_FragColor=vec4(clamp(c+grain,0.,alpha),alpha);
}`;

export const nativeVisualizerModes = [
    'off',
    'blur',
    'blur-rotate',
    'liquid',
    'spectrum',
    'opal',
    'cosmic-cloud',
    'smoke',
    'bioluminescence',
    'iridescent-metal',
    'moon-veil',
    'liquid-marble',
    'pearl-glass',
    'singularity',
    'mist-crown',
] as const;

/** Serialized into the page at document start. Keep this function closure-free. */
export function installNativeVisualizer(shaderFragment: string = nativeVisualizerShader): void {
    const page = window as unknown as {
        __scNativeVisualizer?: {
            setMode(value: string): void;
            setPreferences(value: unknown): void;
            dispose(): void;
            status(): string;
            metrics(): {
                level: number;
                maxBand: number;
                volume: number | null;
                shader: string | null;
                shaderFrames: number;
                paletteReady: boolean;
            };
        };
    };
    if (page.__scNativeVisualizer) return;
    type Mode =
        | 'off'
        | 'blur'
        | 'blur-rotate'
        | 'liquid'
        | 'spectrum'
        | 'opal'
        | 'cosmic-cloud'
        | 'smoke'
        | 'bioluminescence'
        | 'iridescent-metal'
        | 'moon-veil'
        | 'liquid-marble'
        | 'pearl-glass'
        | 'singularity'
        | 'mist-crown';
    const shaderModes: Partial<Record<Mode, number>> = {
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
    const audioMode = () => mode === 'liquid' || mode === 'spectrum' || shaderModes[mode] !== undefined;
    function normalizeVisualizationControls(raw: unknown, mode: string): VisualizationControls {
        const input =
            raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Partial<VisualizationControls>) : {};
        const clamp = (value: unknown, min: number, max: number, fallback: number): number =>
            typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
        const palette =
            Array.isArray(input.colors) && input.colors.length === 3
                ? {
                      colorMode: input.colorMode === 'custom' ? ('custom' as const) : ('cover' as const),
                      colors: input.colors.map((color, i) =>
                          typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)
                              ? color.toLowerCase()
                              : ['#2b8abf', '#8f5fba', '#dea86b'][i],
                      ),
                  }
                : {};
        return {
            ...palette,
            speed: clamp(input.speed, 0.25, 3, 1),
            scale: clamp(input.scale, 0.5, 2, 1),
            sensitivity: clamp(input.sensitivity, 0.25, 4, 1),
            opacity: clamp(input.opacity, 0.1, 1, mode === 'liquid' ? 0.85 : 1),
        };
    }
    let preferences: VisualizationPreferences = { fullPage: false, effects: {} };
    const controls = () => normalizeVisualizationControls(preferences.effects[mode], mode);
    let mode: Mode = 'off';
    let disposed = false;
    let host: HTMLElement | null = null;
    let artwork: HTMLElement | null = null;
    let layer: HTMLDivElement | null = null;
    let canvas: HTMLCanvasElement | null = null;
    let blur: HTMLDivElement | null = null;
    let label: HTMLSpanElement | null = null;
    let frame = 0;
    let previous = 0;
    let phase = 0;
    let status = 'off';
    let captureMedia: HTMLMediaElement | null = null;
    let captureContext: AudioContext | null = null;
    let captureStream: MediaStream | null = null;
    let captureSource: MediaStreamAudioSourceNode | null = null;
    let captureFailed: HTMLMediaElement | null = null;
    let playingMedia: HTMLMediaElement | null = null;
    const taps = new Map<AudioNode, AnalyserNode>();
    const outputs = new Set<AudioNode>();
    const inputs = new WeakMap<AudioNode, Set<AudioNode>>();
    let missingSince = 0;
    const bins = new Uint8Array(512);
    const bands = new Float32Array(48);
    const waveform = new Float32Array(1024);
    let level = 0;
    let liquidEnergy = 0;
    let bassEnvelope = 0;
    let liquidTexture: HTMLCanvasElement | null = null;
    let textureKey = '';
    let textureImage: HTMLImageElement | null = null;
    type ShaderState = {
        canvas: HTMLCanvasElement;
        gl: WebGLRenderingContext;
        program: WebGLProgram;
        buffer: WebGLBuffer;
        uniforms: Record<string, WebGLUniformLocation | null>;
    };
    let shaderState: ShaderState | null = null;
    let shaderFailed = false;
    let shaderFrames = 0;
    let shaderBass = 0;
    let shaderSlow = 0;
    let paletteKey = '';
    let paletteImage: HTMLImageElement | null = null;
    let paletteReady = false;
    const defaultPalette = [
        [0.17, 0.54, 0.75],
        [0.56, 0.37, 0.73],
        [0.87, 0.66, 0.42],
    ];
    const shaderPalette = defaultPalette.map((color) => new Float32Array(color));
    const combined = new Uint8Array(512);
    const nativeConnect = typeof AudioNode === 'undefined' ? null : AudioNode.prototype.connect;
    const nativePlay = typeof HTMLMediaElement === 'undefined' ? null : HTMLMediaElement.prototype.play;
    const style = document.createElement('style');
    style.id = 'sc-native-visualizer-style';
    style.textContent = `.sc-native-viz-host{isolation:isolate}.sc-native-viz-relative{position:relative!important}[data-sc-visualizer]{position:absolute;inset:0;overflow:hidden;pointer-events:none!important;z-index:-1;border-radius:inherit}[data-sc-visualizer] canvas{position:absolute;inset:0;width:100%;height:100%}[data-sc-visualizer] .sc-viz-blur{position:absolute;background-position:center;background-size:cover;filter:blur(75px);opacity:.7;transform:scale(2.52);pointer-events:none}[data-sc-visualizer] .sc-viz-status{position:absolute;right:12px;bottom:6px;max-width:65%;font:11px/1.3 sans-serif;color:#fff9;text-shadow:0 1px 3px #000;pointer-events:none}`;

    // Full-page artwork can be nearly white. Keep secondary labels readable in
    // both native layouts, including the same-origin Webi document.
    let readabilityCss = '';
    for (const root of ['.sc-viz-page-root', '.sc-viz-page-frame']) {
        readabilityCss += `${root}{--text-base:#f5f7fa;--text-secondary:#e1e5eb;--text-tertiary:#d2d8e0}${root} body{color:#f5f7fa;text-shadow:0 1px 3px #000b}${root} :is(time,[datetime],.sc-text-light,.sc-type-light,.sc-link-light,.commentItem__createdAt,.commentItem__timestamp,.commentItem__username,.commentPlainText__text,.MuiTypography-root){color:#e8edf4!important;text-shadow:0 1px 3px #000c}${root} :is(.commentItem__timestamp,a[href*="?t="],a[href*="?in="]){color:#b8d7ff!important}${root} :is(input,textarea){text-shadow:none}`;
    }
    style.textContent += readabilityCss;
    style.textContent +=
        '.sc-viz-page-frame body{background:transparent!important}.sc-native-viz-fullpage-hero,.sc-viz-page-frame [data-sc-viz-hero],.sc-viz-page-root [data-sc-viz-hero]{background:transparent!important;box-shadow:none!important}';
    style.textContent +=
        '.sc-viz-page-root .sc-viz-description-fade::after,.sc-viz-page-frame .sc-viz-description-fade::after{display:none!important;background:none!important}';
    for (const root of [
        '.sc-viz-page-root',
        '.sc-viz-page-frame',
        '.sc-viz-page-root .sc-viz-page-scroller',
        '.sc-viz-page-frame .sc-viz-page-scroller',
    ]) {
        style.textContent += `${root}{scrollbar-color:auto!important;scrollbar-width:auto}${root}::-webkit-scrollbar{width:10px;background:transparent!important}${root}::-webkit-scrollbar-track,${root}::-webkit-scrollbar-track-piece,${root}::-webkit-scrollbar-corner{background:transparent!important;border:0!important;box-shadow:none!important}${root}::-webkit-scrollbar-button{display:none!important;width:0!important;height:0!important}${root}::-webkit-scrollbar-thumb{background:rgba(160,160,160,.8)!important;border:0!important;border-radius:8px}`;
    }
    const heroBackdrops = new Set<Element>();
    function clearHeroBackdrop(): void {
        if (!preferences.fullPage || !host) return;
        // New Webi layouts put the artwork tint outside the section containing the cover.
        for (
            let element = host.parentElement;
            element && element !== host.ownerDocument.body;
            element = element.parentElement
        ) {
            const rect = element.getBoundingClientRect();
            if (rect.height > 750) break;
            if (rect.width < 600 || rect.height < 220) continue;
            const css = getComputedStyle(element);
            if (css.backgroundColor !== 'rgba(0, 0, 0, 0)' || css.backgroundImage !== 'none') {
                element.classList.add('sc-native-viz-fullpage-hero');
                heroBackdrops.add(element);
            }
        }
    }
    const panels = new Set<Element>();
    function syncPanels(): void {
        if (!preferences.fullPage || !host) return;
        const owner = host.ownerDocument;
        for (const element of panels)
            if (!element.isConnected) {
                panels.delete(element);
            }
        for (const link of owner.querySelectorAll('a[href$="/followers"]')) {
            for (let element = link.parentElement; element && element !== owner.body; element = element.parentElement) {
                if (!element.querySelector('img') || !element.querySelector('h2')) continue;
                const background = getComputedStyle(element).backgroundColor;
                if (background === 'rgba(0, 0, 0, 0)') continue;
                element.classList.add('sc-viz-panel');
                panels.add(element);
                break;
            }
        }
        for (const element of owner.querySelectorAll(
            '.MuiStack-root:has(>.MuiTypography-h2):has(>.MuiTypography-micro),.userInfo,.userStats,.MuiCard-root:has(>.MuiCardActionArea-root)',
        )) {
            element.classList.add('sc-viz-panel');
            panels.add(element);
        }
    }
    const panelCss =
        '.sc-viz-page-root .sc-viz-panel,.sc-viz-page-frame .sc-viz-panel{background:rgba(12,14,18,.28)!important;box-shadow:inset 0 0 0 1px #ffffff16}.sc-viz-page-root .headerSearch__input{background:rgba(12,14,18,.66)!important;color:#fff!important;box-shadow:inset 0 0 0 1px #ffffff20}.sc-viz-page-root .headerSearch__input::placeholder{color:#d2d8e0!important}';
    style.textContent += panelCss;
    const pageScrollers = new Set<HTMLElement>();
    function syncScrollerChrome(): void {
        if (!preferences.fullPage || !host) return;
        for (const element of pageScrollers)
            if (!element.isConnected) {
                element.classList.remove('sc-viz-page-scroller');
                pageScrollers.delete(element);
            }
        // Webi scrolls an ancestor container; document.scrollingElement itself does not move.
        for (let element = host.parentElement; element; element = element.parentElement) {
            if (element.clientHeight > 100 && /^(auto|scroll)$/.test(getComputedStyle(element).overflowY)) {
                element.classList.add('sc-viz-page-scroller');
                pageScrollers.add(element);
                break;
            }
        }
    }
    const descriptionFades = new Set<Element>();
    function syncDescriptionFades(): void {
        if (!preferences.fullPage || !host) return;
        const owner = host.ownerDocument;
        for (const element of descriptionFades)
            if (!element.isConnected) {
                element.classList.remove('sc-viz-description-fade');
                descriptionFades.delete(element);
            }
        for (const element of owner.querySelectorAll('main .MuiBox-root, .truncatedAudioInfo__wrapper')) {
            if (descriptionFades.has(element)) continue;
            const computed = getComputedStyle(element);
            const limit = parseFloat(computed.maxHeight);
            if (!Number.isFinite(limit) || limit <= 0 || limit > 160 || computed.overflowY !== 'hidden') continue;
            const after = getComputedStyle(element, '::after');
            if (after.content !== 'none' && after.backgroundImage.includes('linear-gradient')) {
                element.classList.add('sc-viz-description-fade');
                descriptionFades.add(element);
            }
        }
    }
    const pageStyle = document.createElement('style');
    pageStyle.id = 'sc-native-viz-page-style';
    // Isolate only the body. Isolating its children traps the volume popup below the Webi iframe.
    pageStyle.textContent = `.sc-viz-page-root body{isolation:isolate}.sc-viz-page-root body>.sc-viz-fullpage{position:fixed;inset:0;z-index:-1;border-radius:0;overflow:hidden;pointer-events:none}.sc-viz-page-root body>.sc-viz-fullpage:after{content:'';position:absolute;inset:0;background:rgba(8,10,14,.32)}.sc-viz-page-root .l-container,.sc-viz-page-root .l-content,.sc-viz-page-root .l-main{background:transparent!important}.sc-viz-page-frame body{background:transparent!important}.sc-native-viz-fullpage-hero,.sc-viz-page-frame [data-sc-viz-hero],.sc-viz-page-root [data-sc-viz-hero]{background:transparent!important;box-shadow:none!important}`;
    pageStyle.textContent += readabilityCss + panelCss;
    pageStyle.textContent +=
        '.sc-viz-page-root iframe.sc-viz-fullpage-frame{background:transparent!important;color-scheme:var(--sc-viz-frame-color-scheme,normal)!important}';
    pageStyle.textContent +=
        '.sc-viz-page-root .header{background:transparent!important;border-bottom-color:transparent!important}';
    pageStyle.textContent +=
        '.sc-viz-page-root iframe.sc-viz-fullpage-frame{max-height:calc(100vh - var(--sc-viz-frame-reserved-height,0px))!important}';
    // Reveal the current page effect through the player while retaining a dark base.
    pageStyle.textContent +=
        '.sc-viz-page-root .playControls{background:rgba(12,14,18,.66)!important;backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);border-top:1px solid #ffffff20!important}.sc-viz-page-root .playControls__inner,.sc-viz-page-root .playControls__wrapper,.sc-viz-page-root .playbackSoundBadge{background:transparent!important}.sc-viz-page-root .playControls .playbackTimeline__timePassed,.sc-viz-page-root .playControls .playbackTimeline__duration,.sc-viz-page-root .playControls .playbackSoundBadge__titleLink{color:#fff!important}';
    pageStyle.textContent +=
        '.sc-viz-page-root .playControls :is(.playControls__prev,.playControls__next,.shuffleControl,.repeatControl,.volume__button,.playbackSoundBadge__like,.playbackSoundBadge__follow,.playbackSoundBadge__showQueue){background-color:transparent!important;box-shadow:none!important}.sc-viz-page-root .playControls :is(.playControls__prev,.playControls__next,.repeatControl,.volume__button,.playbackSoundBadge__showQueue){padding:0!important}.sc-viz-page-root .playControls .playbackSoundBadge__showQueue{display:inline-flex!important;align-items:center;justify-content:center;flex-shrink:0}.sc-viz-page-root .playControls .playbackSoundBadge__showQueue>div:first-child{width:16px;height:16px;flex-shrink:0}.sc-viz-page-root .playControls .playbackSoundBadge__showQueue svg{display:block;width:16px;height:16px}';
    // Bridge the 2px gap at the popup arrow even when crossing slowly at fractional zoom.
    // The player belongs to the outer document, independent of the effect's host frame.
    const volumeStyle = document.createElement('style');
    volumeStyle.textContent =
        '.playControls .volume.expanded::before{content:"";position:absolute;bottom:100%;left:0;right:0;height:4px;pointer-events:auto}';
    const mountVolumeStyle = () => (document.head ?? document.documentElement)?.append(volumeStyle);
    if (document.head) mountVolumeStyle();
    else document.addEventListener('DOMContentLoaded', mountVolumeStyle, { once: true });
    const chromeStyle = document.createElement('style');
    chromeStyle.id = 'sc-native-viz-chrome-style';
    let chromeInset = 0;
    let chromeActive = false;
    function reportChrome(active: boolean): void {
        if (chromeActive === active) return;
        chromeActive = active;
        window.dispatchEvent(new CustomEvent('sc-visualizer-layout', { detail: active }));
    }
    function setChromeInset(value: unknown): void {
        if (typeof value !== 'number' || !Number.isFinite(value)) return;
        chromeInset = Math.max(0, Math.min(256, value));
        if (chromeInset > 0) {
            chromeStyle.textContent = `html body{padding-top:${chromeInset}px!important;box-sizing:border-box}html .header{top:${chromeInset}px!important}`;
            if (!chromeStyle.isConnected) document.head?.append(chromeStyle);
        } else chromeStyle.remove();
        syncFrameAppearance();
    }
    let pageFrame: HTMLElement | null = null;
    let previousFrameScheme = '';
    let previousFrameSchemePriority = '';
    let previousFrameReservedHeight = '';
    let previousFrameReservedPriority = '';

    function syncFrameAppearance(): void {
        if (!pageFrame || !host) return;
        const owner = host.ownerDocument;
        const scheme = owner.defaultView?.getComputedStyle(owner.documentElement).colorScheme || 'normal';
        // Chromium paints an opaque iframe canvas when embedding and child schemes differ.
        if (pageFrame.style.getPropertyValue('--sc-viz-frame-color-scheme') !== scheme) {
            pageFrame.style.setProperty('--sc-viz-frame-color-scheme', scheme);
        }
        const headerHeight = document.querySelector('.header')?.getBoundingClientRect().height ?? 0;
        const playerHeight = document.querySelector('.playControls')?.getBoundingClientRect().height ?? 0;
        const reserved = `${chromeInset + headerHeight + playerHeight}px`;
        if (pageFrame.style.getPropertyValue('--sc-viz-frame-reserved-height') !== reserved)
            pageFrame.style.setProperty('--sc-viz-frame-reserved-height', reserved);
    }

    const shaderVertex = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';

    function releaseShader(): void {
        const state = shaderState;
        shaderState = null;
        shaderFailed = false;
        if (!state) return;
        state.gl.deleteBuffer(state.buffer);
        state.gl.deleteProgram(state.program);
        state.gl.getExtension('WEBGL_lose_context')?.loseContext();
        state.canvas.remove();
    }

    function prepareShaderPalette(key: string, cover: HTMLImageElement | null): void {
        if (key === paletteKey) return;
        paletteKey = key;
        paletteReady = false;
        shaderPalette.forEach((color, i) => color.set(defaultPalette[i]));
        if (paletteImage) paletteImage.onload = null;
        paletteImage = null;
        const read = (image: HTMLImageElement): boolean => {
            if (disposed || key !== paletteKey || !image.naturalWidth) return false;
            try {
                const sample = document.createElement('canvas');
                sample.width = sample.height = 64;
                const paint = sample.getContext('2d');
                if (!paint) return false;
                paint.drawImage(image, 0, 0, 64, 64);
                const pixels = paint.getImageData(0, 0, 64, 64).data;
                const groups = new Map<string, { count: number; sum: number[] }>();
                for (let i = 0; i < pixels.length; i += 4) {
                    const rgb = [pixels[i], pixels[i + 1], pixels[i + 2]];
                    const high = Math.max(...rgb),
                        low = Math.min(...rgb);
                    if (high < 40 || low > 225 || high - low < 24) continue;
                    const bucket = rgb.map((value) => Math.floor(value / 40)).join(',');
                    const group = groups.get(bucket) ?? { count: 0, sum: [0, 0, 0] };
                    group.count++;
                    for (let n = 0; n < 3; n++) group.sum[n] += rgb[n];
                    groups.set(bucket, group);
                }
                const colors = [...groups.values()]
                    .sort((a, b) => b.count - a.count)
                    .map((group) => {
                        // Retain hue even for very dark cover colors.
                        const peak = Math.max(...group.sum);
                        return group.sum.map((value) => (value / peak) * 0.86);
                    });
                if (colors.length) {
                    shaderPalette[0].set(colors[0]);
                    shaderPalette[1].set(colors[Math.floor(colors.length / 2)]);
                    shaderPalette[2].set(colors[colors.length - 1]);
                    paletteReady = true;
                }
                return true;
            } catch {
                return false; /* Native images may intentionally deny pixel readback. */
            }
        };
        if (cover?.complete && read(cover)) return;
        const match = key.match(/^url\(["']?(.*?)["']?\)$/);
        if (!match) return;
        try {
            const url = new URL(match[1], location.href);
            if (
                !(url.protocol === 'https:' && /(^|\.)sndcdn\.com$/.test(url.hostname)) &&
                url.protocol !== 'sc-cache:' &&
                !/^data:image\//.test(url.href)
            )
                return;
            // Art only: a CORS-readable copy can be satisfied by the existing art cache.
            // The currently playing audio is never fetched, replayed or rerouted here.
            paletteImage = new Image();
            paletteImage.crossOrigin = 'anonymous';
            paletteImage.onload = () => {
                if (paletteImage) read(paletteImage);
            };
            paletteImage.src = url.href;
        } catch {
            /* A missing palette uses the gallery's initial colors. */
        }
    }

    function ensureShader(): ShaderState | null {
        if (shaderState) return shaderState;
        if (shaderFailed || !host || !layer) return null;
        const surface = host.ownerDocument.createElement('canvas');
        let gl: WebGLRenderingContext | null = null;
        let program: WebGLProgram | null = null;
        let buffer: WebGLBuffer | null = null;
        const shaders: WebGLShader[] = [];
        try {
            gl = surface.getContext('webgl', {
                alpha: true,
                antialias: false,
                premultipliedAlpha: true,
                preserveDrawingBuffer: true,
                powerPreference: 'low-power',
            });
            if (!gl || typeof gl.createShader !== 'function') throw new Error('WebGL unavailable');
            const compile = (type: number, source: string): WebGLShader => {
                const shader = gl!.createShader(type);
                if (!shader) throw new Error('Shader unavailable');
                shaders.push(shader);
                gl!.shaderSource(shader, source);
                gl!.compileShader(shader);
                if (!gl!.getShaderParameter(shader, gl!.COMPILE_STATUS)) throw new Error('Shader compile failed');
                return shader;
            };
            const vertex = compile(gl.VERTEX_SHADER, shaderVertex),
                fragment = compile(gl.FRAGMENT_SHADER, shaderFragment);
            program = gl.createProgram();
            buffer = gl.createBuffer();
            if (!program || !buffer) throw new Error('Shader resources unavailable');
            gl.attachShader(program, vertex);
            gl.attachShader(program, fragment);
            gl.linkProgram(program);
            if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Shader link failed');
            for (const shader of shaders) {
                gl.detachShader(program, shader);
                gl.deleteShader(shader);
            }
            shaders.length = 0;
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
            const uniforms: Record<string, WebGLUniformLocation | null> = {};
            for (const name of [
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
                uniforms[name] = gl.getUniformLocation(program, name);
            surface.dataset.scVisualizerShader = '';
            layer.append(surface);
            shaderState = { canvas: surface, gl, program, buffer, uniforms };
            return shaderState;
        } catch {
            if (gl && typeof gl.deleteShader === 'function') {
                for (const shader of shaders) gl.deleteShader(shader);
                if (program) gl.deleteProgram(program);
                if (buffer) gl.deleteBuffer(buffer);
                gl.getExtension('WEBGL_lose_context')?.loseContext();
            }
            surface.remove();
            shaderFailed = true;
            updateStatus('graphics-unavailable');
            return null;
        }
    }

    function renderShader(
        width: number,
        height: number,
        centerX: number,
        centerY: number,
        coverWidth: number,
        hit: number,
    ): void {
        const state = ensureShader();
        if (!state) return;
        const { canvas: surface, gl, program, uniforms } = state;
        if (gl.isContextLost()) {
            releaseShader();
            return;
        }
        const dpr = Math.min(
            devicePixelRatio || 1,
            1.25,
            preferences.fullPage ? Math.sqrt(1000000 / Math.max(1, width * height)) : 1.25,
        );
        const rw = Math.round(width * dpr),
            rh = Math.round(height * dpr);
        if (surface.width !== rw || surface.height !== rh) {
            surface.width = rw;
            surface.height = rh;
        }
        gl.viewport(0, 0, rw, rh);
        gl.useProgram(program);
        gl.uniform2f(uniforms.res, rw, rh);
        gl.uniform2f(uniforms.center, (centerX - width / 2) / height, (height / 2 - centerY) / height);
        gl.uniform1f(uniforms.time, phase);
        gl.uniform1f(uniforms.energy, level);
        gl.uniform1f(uniforms.bass, shaderBass);
        gl.uniform1f(uniforms.hit, hit);
        gl.uniform1f(uniforms.mode, shaderModes[mode]!);
        gl.uniform1f(uniforms.size, preferences.fullPage ? 0.82 : coverWidth / height);
        gl.uniform1f(uniforms.zoom, controls().scale);
        const tuning = controls();
        const custom = tuning.colorMode === 'custom' && tuning.colors;
        gl.uniform1f(uniforms.customColors, custom ? 1 : 0);
        for (let i = 0; i < 3; i++) {
            const color = custom
                ? [1, 3, 5].map((offset) => parseInt(custom[i].slice(offset, offset + 2), 16) / 255)
                : shaderPalette[i];
            gl.uniform3fv(uniforms['col' + (i + 1)], color);
        }
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        shaderFrames++;
    }

    function prepareTexture(key: string, cover: HTMLImageElement | null): void {
        if (key !== textureKey) {
            textureKey = key;
            liquidTexture = null;
            if (textureImage) textureImage.onload = null;
            textureImage = null;
        }
        if (liquidTexture || !key || key === 'none') return;
        const bake = (image: HTMLImageElement): void => {
            if (textureKey !== key || !image.naturalWidth) return;
            const texture = document.createElement('canvas');
            texture.width = texture.height = 192;
            const paint = texture.getContext('2d');
            if (!paint || typeof paint.drawImage !== 'function') return;
            paint.filter = 'blur(22px) brightness(1.65) saturate(1.15)';
            paint.drawImage(image, -28, -28, 248, 248);
            liquidTexture = texture;
        };
        // Drawing an existing image needs no pixel readback or cross-origin fetch.
        if (cover?.complete && cover.naturalWidth) {
            bake(cover);
            return;
        }
        const match = key.match(/^url\(["']?(.*?)["']?\)$/);
        if (!match || textureImage) return;
        textureImage = new Image();
        textureImage.onload = () => {
            if (textureImage) bake(textureImage);
        };
        textureImage.src = match[1];
    }

    function updateStatus(value: string): void {
        status = value;
        if (label) label.textContent = value === 'unavailable' ? 'Визуализация: аудиосигнал недоступен' : '';
    }
    function addTap(source: AudioNode, depth = 0): void {
        // Observe the signal before the final volume gain, preserving the original graph.
        if (depth < 4 && typeof GainNode !== 'undefined' && source instanceof GainNode) {
            const upstream = inputs.get(source);
            if (upstream?.size) {
                for (const input of upstream) addTap(input, depth + 1);
                return;
            }
        }
        if (!nativeConnect || taps.has(source) || source.context.state === 'closed') return;
        try {
            const analyser = source.context.createAnalyser();
            analyser.fftSize = 1024;
            analyser.minDecibels = -90;
            analyser.maxDecibels = -6;
            analyser.smoothingTimeConstant = 0.2;
            Reflect.apply(nativeConnect, source, [analyser]);
            taps.set(source, analyser);
        } catch {
            /* The original audio connection is always preserved. */
        }
    }
    const hookedConnect = function (this: AudioNode, ...args: unknown[]): unknown {
        const result = Reflect.apply(nativeConnect!, this, args);
        const target = args[0] as AudioNode | undefined;
        if (target?.context === this.context) {
            let incoming = inputs.get(target);
            if (!incoming) {
                incoming = new Set();
                inputs.set(target, incoming);
            }
            if (incoming.size < 16) incoming.add(this);
        }
        if (target && target === this.context.destination && outputs.size < 24) {
            outputs.add(this);
            if (!document.hidden && host && audioMode()) addTap(this);
        }
        return result;
    };
    if (nativeConnect) AudioNode.prototype.connect = hookedConnect as typeof AudioNode.prototype.connect;
    // SoundCloud may keep its player detached from the document. Remember the existing
    // element without creating a second player or altering its returned playback promise.
    const hookedPlay = function (this: HTMLMediaElement): Promise<void> {
        const result = Reflect.apply(nativePlay!, this, []);
        // Retain the native element itself for detached-player captureStream support.
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        playingMedia = this;
        captureFailed = null;
        void captureContext?.resume().catch(() => undefined);
        return result;
    };
    if (nativePlay) HTMLMediaElement.prototype.play = hookedPlay;

    function stopCapture(): void {
        if (captureSource) {
            const analyser = taps.get(captureSource);
            if (analyser) {
                try {
                    captureSource.disconnect(analyser);
                } catch {
                    /* already detached */
                }
            }
            taps.delete(captureSource);
        }
        captureStream?.getTracks().forEach((track) => track.stop());
        if (captureContext) void captureContext.close().catch(() => undefined);
        captureMedia = null;
        captureSource = null;
        captureStream = null;
        captureContext = null;
    }
    function releaseTaps(): void {
        stopCapture();
        for (const [source, analyser] of taps) {
            try {
                source.disconnect(analyser);
            } catch {
                /* never disconnect the original destination */
            }
        }
        taps.clear();
    }
    function observeMedia(): void {
        if (document.hidden || !host) return;
        const media =
            playingMedia && !playingMedia.paused && !playingMedia.ended
                ? playingMedia
                : (Array.from(document.querySelectorAll<HTMLMediaElement>('audio,video')).find(
                      (item) => !item.paused && !item.ended,
                  ) ?? null);
        if (captureMedia && captureMedia !== media) stopCapture();
        for (const source of outputs) {
            if (source.context.state === 'closed') {
                outputs.delete(source);
                taps.delete(source);
            } else addTap(source);
        }
        if (taps.size || !media || captureFailed === media) return;
        const capture = (media as HTMLMediaElement & { captureStream?: () => MediaStream }).captureStream;
        if (!capture || typeof AudioContext === 'undefined') {
            captureFailed = media;
            return;
        }
        try {
            const stream = capture.call(media);
            if (!stream.getAudioTracks().length) {
                stream.getTracks().forEach((track) => track.stop());
                return;
            }
            captureMedia = media;
            captureStream = stream;
            captureContext = new AudioContext();
            captureSource = captureContext.createMediaStreamSource(stream);
            addTap(captureSource);
            // This branch is deliberately never connected to a destination.
            void captureContext.resume().catch(() => undefined);
        } catch {
            captureFailed = media;
            stopCapture();
        }
    }
    function detach(): void {
        releaseShader();
        for (const element of heroBackdrops) element.classList.remove('sc-native-viz-fullpage-hero');
        heroBackdrops.clear();
        for (const element of panels) element.classList.remove('sc-viz-panel');
        panels.clear();
        for (const element of pageScrollers) element.classList.remove('sc-viz-page-scroller');
        pageScrollers.clear();
        for (const element of descriptionFades) element.classList.remove('sc-viz-description-fade');
        descriptionFades.clear();
        layer?.remove();
        host?.removeAttribute?.('data-sc-viz-hero');
        host?.classList.remove('sc-native-viz-host', 'sc-native-viz-relative', 'sc-native-viz-fullpage-hero');
        host?.ownerDocument.documentElement.classList.remove('sc-viz-page-frame');
        if (pageFrame) {
            pageFrame.classList.remove('sc-viz-fullpage-frame');
            if (previousFrameScheme)
                pageFrame.style.setProperty(
                    '--sc-viz-frame-color-scheme',
                    previousFrameScheme,
                    previousFrameSchemePriority,
                );
            else pageFrame.style.removeProperty('--sc-viz-frame-color-scheme');
            if (previousFrameReservedHeight)
                pageFrame.style.setProperty(
                    '--sc-viz-frame-reserved-height',
                    previousFrameReservedHeight,
                    previousFrameReservedPriority,
                );
            else pageFrame.style.removeProperty('--sc-viz-frame-reserved-height');
            pageFrame = null;
        }
        document.documentElement.classList.remove('sc-viz-page-root');
        pageStyle.remove();
        reportChrome(false);
        host = null;
        artwork = null;
        layer = null;
        canvas = null;
        blur = null;
        label = null;
    }
    // Webi can retain the previous track document long after the outer SPA has left it.
    function trackRoute(): boolean {
        if (location.hostname !== 'soundcloud.com' && location.hostname !== 'www.soundcloud.com') return true;
        const [artist, slug, secret, ...rest] = location.pathname.split('/').filter(Boolean);
        if (!artist || !slug || rest.length || (secret && !/^s-[\w-]+$/.test(secret))) return false;
        return (
            !/^(you|discover|feed|stream|search|settings|upload|messages|notifications|stations|charts|pages|people)$/i.test(
                artist,
            ) &&
            !/^(tracks|popular-tracks|likes|reposts|sets|albums|following|followers|comments|spotlight)$/i.test(slug)
        );
    }
    function leaveTrack(): void {
        if (!host) return;
        detach();
        releaseTaps();
        resume();
    }
    const navigationEvents = (window as Window & { navigation?: EventTarget }).navigation;
    let discovery = 0;
    const onRouteChange = () => {
        if (discovery) cancelAnimationFrame(discovery);
        discovery = 0;
        if (mode === 'off') return;
        if (!trackRoute()) {
            leaveTrack();
            return;
        }
        // Check the first frames of an incoming track instead of waiting for the
        // maintenance interval. Bound the work if the iframe is still loading.
        const deadline = performance.now() + 750;
        const probe = () => {
            discovery = 0;
            if (disposed || document.hidden || mode === 'off' || !trackRoute()) return;
            locate();
            if (host) {
                if (audioMode()) observeMedia();
                resume();
            } else if (performance.now() < deadline) discovery = requestAnimationFrame(probe);
        };
        discovery = requestAnimationFrame(probe);
    };
    function locate(): void {
        if (!trackRoute()) {
            leaveTrack();
            return;
        }
        // Current SoundCloud renders track pages inside its same-origin Webi iframe.
        // Do not depend on generated MUI class names or inject into unrelated frames.
        const documents: Document[] = [document];
        for (const iframe of document.querySelectorAll<HTMLIFrameElement>('iframe.webiIframe')) {
            try {
                if (
                    iframe.hidden ||
                    iframe.classList.contains('sc-hidden') ||
                    iframe.getAttribute('aria-hidden') === 'true' ||
                    !iframe.getClientRects().length ||
                    getComputedStyle(iframe).visibility === 'hidden'
                )
                    continue;
                const child = iframe.contentDocument;
                if (child && child.location.origin === location.origin) documents.push(child);
            } catch {
                /* Cross-origin frames remain untouched. */
            }
        }
        let nextHost: HTMLElement | null = null;
        let nextArt: HTMLElement | null = null;
        for (const owner of documents) {
            nextHost = owner.querySelector<HTMLElement>('.listenHero, .fullHero');
            nextArt =
                nextHost?.querySelector<HTMLElement>('.listenArtworkWrapper .image, .fullHero__artwork .image') ??
                nextHost?.querySelector<HTMLElement>('.fullHero__artwork, .listenArtworkWrapper') ??
                null;
            if (nextHost && nextArt) break;
            if (owner === document) continue;
            for (const section of owner.querySelectorAll<HTMLElement>('section')) {
                const box = section.getBoundingClientRect();
                if (box.width < 600 || box.height < 220 || box.height > 700) continue;
                const cover = [...section.querySelectorAll<HTMLImageElement>('img')].find((image) => {
                    const rect = image.getBoundingClientRect();
                    return rect.width >= 180 && Math.abs(rect.width - rect.height) < 4;
                });
                if (cover) {
                    nextHost = section;
                    nextArt = cover;
                    break;
                }
            }
            if (nextHost && nextArt) break;
        }
        if (!nextHost || !nextArt) {
            leaveTrack();
            return;
        }
        if (host === nextHost && artwork === nextArt && layer?.isConnected) {
            syncFrameAppearance();
            syncScrollerChrome();
            syncDescriptionFades();
            syncPanels();
            clearHeroBackdrop();
            return;
        }
        detach();
        host = nextHost;
        artwork = nextArt;
        if (!style.isConnected || style.ownerDocument !== host.ownerDocument)
            (host.ownerDocument.head ?? host.ownerDocument.documentElement).append(style);
        host.classList.add('sc-native-viz-host');
        if (getComputedStyle(host).position === 'static') host.classList.add('sc-native-viz-relative');
        layer = document.createElement('div');
        layer.dataset.scVisualizer = '';
        layer.setAttribute('aria-hidden', 'true');
        if (typeof layer.animate === 'function' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            layer.animate([{ opacity: 0 }, { opacity: controls().opacity }], { duration: 300, easing: 'ease-out' });
        }
        blur = document.createElement('div');
        blur.className = 'sc-viz-blur';
        canvas = document.createElement('canvas');
        label = document.createElement('span');
        label.className = 'sc-viz-status';
        layer.append(blur, canvas, label);
        if (preferences.fullPage && document.body) {
            layer.classList.add('sc-viz-fullpage');
            document.documentElement.classList.add('sc-viz-page-root');
            host.classList.add('sc-native-viz-fullpage-hero');
            host.setAttribute('data-sc-viz-hero', '');
            if (host.ownerDocument !== document) {
                host.ownerDocument.documentElement.classList.add('sc-viz-page-frame');
                const embedding = host.ownerDocument.defaultView?.frameElement;
                if (embedding instanceof HTMLElement) {
                    pageFrame = embedding;
                    previousFrameScheme = pageFrame.style.getPropertyValue('--sc-viz-frame-color-scheme');
                    previousFrameSchemePriority = pageFrame.style.getPropertyPriority('--sc-viz-frame-color-scheme');
                    previousFrameReservedHeight = pageFrame.style.getPropertyValue('--sc-viz-frame-reserved-height');
                    previousFrameReservedPriority = pageFrame.style.getPropertyPriority(
                        '--sc-viz-frame-reserved-height',
                    );
                    pageFrame.classList.add('sc-viz-fullpage-frame');
                    syncFrameAppearance();
                }
            }
            document.head.append(pageStyle);
            // Canvas and blur styles must exist in the root document as well as Webi.
            const rootStyle = document.createElement('style');
            rootStyle.textContent = style.textContent;
            layer.append(rootStyle);
            document.body.prepend(layer);
            reportChrome(true);
        } else {
            // A pale native hero can match the glow exactly and hide the effect.
            // Tint only the layer so the cover, controls and off state stay native.
            layer.style.backgroundColor = 'rgba(8,10,14,.56)';
            host.prepend(layer);
        }
        clearHeroBackdrop();
        syncPanels();
        syncScrollerChrome();
        syncDescriptionFades();
        updateStatus(status);
    }
    function render(now: number): void {
        frame = 0;
        if (disposed || mode === 'off' || document.hidden || !host?.isConnected || !artwork?.isConnected) return;
        if (mode !== 'blur') frame = requestAnimationFrame(render);
        if (mode !== 'blur' && now - previous < 1000 / 30) return;
        const dt = previous ? Math.min(0.1, (now - previous) / 1000) : 1 / 30;
        previous = now;
        const tuning = controls();
        phase += dt * tuning.speed;
        if (!host?.isConnected || !artwork?.isConnected || !canvas || !blur) return;
        const rect = preferences.fullPage
            ? { left: 0, top: 0, width: innerWidth, height: innerHeight, bottom: innerHeight }
            : host.getBoundingClientRect();
        const nativeArt = artwork.getBoundingClientRect();
        const frameElement = preferences.fullPage ? artwork.ownerDocument?.defaultView?.frameElement : null;
        const offset = frameElement?.getBoundingClientRect();
        const art = {
            left: nativeArt.left + (offset?.left ?? 0),
            top: nativeArt.top + (offset?.top ?? 0),
            width: nativeArt.width,
            height: nativeArt.height,
        };
        if (layer) layer.style.opacity = String(tuning.opacity);
        const width = rect.width,
            height = rect.height;
        if (width <= 0 || height <= 0 || (!preferences.fullPage && (rect.bottom < 0 || rect.top > innerHeight))) return;
        const x = art.left - rect.left,
            y = art.top - rect.top;
        const image = artwork.tagName === 'IMG' ? (artwork as HTMLImageElement) : artwork.querySelector('img');
        const imageStyle = getComputedStyle(artwork).backgroundImage;
        const childStyle = artwork.querySelector<HTMLElement>('[style*="background-image"]');
        const background = image?.currentSrc
            ? `url(${JSON.stringify(image.currentSrc)})`
            : imageStyle !== 'none'
              ? imageStyle
              : childStyle
                ? getComputedStyle(childStyle).backgroundImage
                : 'none';
        const coverBlur = mode === 'blur' || mode === 'blur-rotate';
        blur.style.display = coverBlur ? '' : 'none';
        blur.style.filter = mode === 'blur-rotate' ? 'blur(68px)' : 'blur(75px)';
        blur.style.opacity = preferences.fullPage ? '.62' : '.8';
        blur.style.transform =
            mode === 'blur-rotate'
                ? `translate(${Math.sin(phase * 1.25) * width * 0.12}px,${Math.cos(phase * 0.9) * height * 0.14}px) scale(${(1.15 + Math.sin(phase * 0.85) * 0.09) * tuning.scale})`
                : `scale(${2.52 * tuning.scale})`;
        blur.style.left = `${mode === 'blur-rotate' ? x - art.width / 2 : x}px`;
        blur.style.top = `${mode === 'blur-rotate' ? y - art.height / 2 : y}px`;
        blur.style.width = `${art.width * (mode === 'blur-rotate' ? 2 : 1)}px`;
        blur.style.height = `${art.height * (mode === 'blur-rotate' ? 2 : 1)}px`;
        if (preferences.fullPage) {
            blur.style.left = '-25%';
            blur.style.top = '-25%';
            blur.style.width = '150%';
            blur.style.height = '150%';
            if (mode === 'blur') blur.style.transform = `scale(${tuning.scale})`;
        }
        const custom = tuning.colorMode === 'custom' && tuning.colors;
        const tint = custom ? `linear-gradient(125deg,${custom.join(',')})` : background;
        if (blur.style.backgroundImage !== tint) blur.style.backgroundImage = tint;
        if (mode === 'liquid') prepareTexture(background, image);
        canvas.style.display = coverBlur || shaderModes[mode] !== undefined ? 'none' : '';
        if (shaderState) shaderState.canvas.style.display = shaderModes[mode] === undefined ? 'none' : '';
        if (shaderModes[mode] !== undefined) prepareShaderPalette(background, image);
        canvas.style.opacity = '1';
        if (coverBlur) {
            updateStatus(mode);
            return;
        }
        const dpr = Math.min(
            devicePixelRatio || 1,
            1.5,
            preferences.fullPage ? Math.sqrt(1000000 / Math.max(1, width * height)) : 1.5,
        );
        if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
            canvas.width = Math.round(width * dpr);
            canvas.height = Math.round(height * dpr);
        }
        const context = canvas.getContext('2d');
        if (!context) return;
        context.setTransform(dpr, 0, 0, dpr, 0, 0);
        context.clearRect(0, 0, width, height);
        bins.fill(0);
        let running = false;
        let rms = 0;
        combined.fill(0);
        for (const [source, analyser] of taps) {
            if (source.context.state !== 'running') continue;
            analyser.getByteFrequencyData(bins);
            analyser.getFloatTimeDomainData(waveform);
            let sum = 0;
            for (const sample of waveform) sum += sample * sample;
            rms = Math.max(rms, Math.sqrt(sum / waveform.length));
            for (let i = 0; i < bins.length; i++) combined[i] = Math.max(combined[i], bins[i]);
            running = true;
        }
        const playButton = document.querySelector<HTMLElement>('.playControls__play');
        const knownPlaying = playingMedia
            ? !playingMedia.paused && !playingMedia.ended
            : playButton?.matches?.('.playControls__play')
              ? /playing/.test(playButton.className) ||
                /pause/i.test((playButton.getAttribute('aria-label') ?? '') + (playButton.getAttribute('title') ?? ''))
              : null;
        if (knownPlaying === false) {
            rms = 0;
            missingSince = 0;
            updateStatus('paused');
        } else if (running) {
            missingSince = 0;
            updateStatus('active');
        } else {
            if (!missingSince) missingSince = Date.now();
            updateStatus(knownPlaying && Date.now() - missingSince > 2500 ? 'unavailable' : 'waiting');
        }
        rms *= tuning.sensitivity;
        const targetLevel = rms > 0.000001 ? rms / (rms + 0.16) : 0;
        level += (targetLevel - level) * (1 - Math.exp((-dt * tuning.speed) / (targetLevel > level ? 0.035 : 0.18)));
        for (let i = 0; i < 48; i++) {
            const start = Math.floor(Math.pow(i / 48, 2) * 400);
            const end = Math.max(start + 1, Math.floor(Math.pow((i + 1) / 48, 2) * 400));
            let value = 0;
            for (let bin = start; bin < end; bin++)
                value += Math.pow(Math.max(0, Math.min(1, (-90 + (combined[bin] / 255) * 84 + 72) / 60)), 1.6);
            value = Math.min(1, (value / (end - start)) * (0.35 + level) * tuning.sensitivity);
            if (rms <= 0.000001) value = 0;
            bands[i] += (value - bands[i]) * (1 - Math.exp((-dt * tuning.speed) / (value > bands[i] ? 0.045 : 0.16)));
        }
        if (shaderModes[mode] !== undefined) {
            let low = 0;
            for (let i = 1; i < 10; i++) low += bands[i];
            low /= 9;
            shaderBass += (low - shaderBass) * (1 - Math.exp(-dt / 0.1));
            shaderSlow += (level - shaderSlow) * (1 - Math.exp(-dt / 0.45));
            renderShader(
                width,
                height,
                preferences.fullPage ? width / 2 : x + art.width / 2,
                preferences.fullPage ? height / 2 : y + art.height / 2,
                art.width,
                Math.max(0, level - shaderSlow) * 4,
            );
            return;
        }
        if (!running || level < 0.002) return;
        let bass = 0;
        for (let i = 1; i < 10; i++) bass += bands[i];
        bass /= 9;
        const attack = Math.max(0, bass - bassEnvelope);
        bassEnvelope += (bass - bassEnvelope) * (1 - Math.exp(-dt / 0.32));
        const targetEnergy = Math.min(1, level * 0.8 + bass * 0.7 + attack * 2.8);
        liquidEnergy +=
            (targetEnergy - liquidEnergy) * (1 - Math.exp(-dt / (targetEnergy > liquidEnergy ? 0.025 : 0.2)));
        if (mode === 'liquid') phase += dt * tuning.speed * (liquidEnergy * 3.2 + attack * 5);
        const cx = preferences.fullPage ? width / 2 : x + art.width / 2,
            cy = preferences.fullPage ? height / 2 : y + art.height / 2;
        if (mode === 'spectrum' && preferences.fullPage) {
            context.fillStyle = custom ? custom[0] : 'hsla(270,85%,68%,.85)';
            const step = width / bands.length;
            const playerTop = document.querySelector('.playControls')?.getBoundingClientRect().top;
            const bottom = playerTop && playerTop > height * 0.75 ? Math.min(playerTop, height) : height;
            for (let i = 0; i < bands.length; i++) {
                const reach = Math.min(height * 0.6, Math.sqrt(bands[i]) * height * 0.4 * tuning.scale);
                context.fillRect(i * step, bottom - reach, Math.max(2, step - 4), reach);
            }
        } else if (mode === 'spectrum') {
            // The cover remains in front. Draw outward along its perimeter, rather
            // than hiding a bottom-aligned histogram behind the image and buttons.
            const count = 32;
            const stepX = art.width / count,
                stepY = art.height / count;
            const space = Math.max(4, Math.min(24, x, y, width - x - art.width, height - y - art.height) - 3);
            for (let i = 0; i < count; i++) {
                const value = Math.sqrt(bands[i]);
                const reach = 0.5 + Math.min(space * 2, value * (space - 0.5) * tuning.scale);
                if (reach < 0.2) continue;
                context.fillStyle = custom ? custom[i % 3] : 'hsla(270,85%,68%,.7)';
                context.fillRect(x + i * stepX, y - reach - 3, Math.max(2, stepX - 3), reach);
                context.fillRect(x + i * stepX, y + art.height + 3, Math.max(2, stepX - 3), reach);
                context.fillRect(x - reach - 3, y + i * stepY, reach, Math.max(2, stepY - 3));
                context.fillRect(x + art.width + 3, y + i * stepY, reach, Math.max(2, stepY - 3));
            }
        } else {
            // Organic cover-colored lobes. Read no pixels: blur and clip the cover itself.
            context.filter = 'blur(12px)';
            for (let layerIndex = 0; layerIndex < 2; layerIndex++) {
                const shift = layerIndex * 2;
                const radius =
                    (preferences.fullPage ? Math.min(width, height) * 0.6 : art.width) *
                    ((layerIndex ? 0.71 : 0.64) + liquidEnergy * 0.13) *
                    (preferences.fullPage ? tuning.scale : 0.6 + 0.4 * tuning.scale);
                context.beginPath();
                for (let i = 0; i <= 96; i++) {
                    const angle = (i / 96) * Math.PI * 2;
                    const signal = bands[Math.floor((i / 97) * 48)];
                    const r =
                        radius +
                        (Math.sin(angle * 3 + phase + shift) * 0.12 + Math.cos(angle * 5 - phase * 0.8) * 0.075) *
                            radius *
                            (0.25 + liquidEnergy) +
                        signal * radius * 0.22;
                    const px = cx + Math.cos(angle) * r;
                    const py = cy + Math.sin(angle) * r * (art.height / art.width);
                    if (i) context.lineTo(px, py);
                    else context.moveTo(px, py);
                }
                context.closePath();
                if (liquidTexture && !custom) {
                    context.save();
                    context.globalAlpha = layerIndex ? 0.35 : 0.65;
                    const extent = radius * 2.8;
                    const pattern = context.createPattern(liquidTexture, 'repeat');
                    if (pattern) {
                        pattern.setTransform(
                            new DOMMatrix()
                                .translate(cx - extent / 2, cy - extent / 2)
                                .scale(extent / liquidTexture.width),
                        );
                        context.fillStyle = pattern;
                        context.fill();
                    }
                    context.restore();
                } else {
                    context.fillStyle = custom ? custom[layerIndex % 3] : 'rgba(255,255,255,.068)';
                    context.fill();
                }
            }
            context.filter = 'none';
        }
    }

    function resume(): void {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        previous = 0;
        if (mode !== 'off' && !document.hidden && host) frame = requestAnimationFrame(render);
    }
    function setMode(value: string): void {
        // Compatibility with preferences saved before duplicate presets were merged.
        value = value === 'ink' ? 'smoke' : value === 'chromatic-oil' ? 'iridescent-metal' : value;
        const next: Mode = [
            'off',
            'blur',
            'blur-rotate',
            'liquid',
            'spectrum',
            'opal',
            'cosmic-cloud',
            'smoke',
            'bioluminescence',
            'iridescent-metal',
            'moon-veil',
            'liquid-marble',
            'pearl-glass',
            'singularity',
            'mist-crown',
        ].includes(value)
            ? (value as Mode)
            : 'off';
        if (mode !== next) {
            if (shaderModes[next] === undefined) releaseShader();
            shaderFrames = 0;
            shaderBass = 0;
            shaderSlow = 0;
            releaseTaps();
            bands.fill(0);
            level = 0;
            liquidEnergy = 0;
            bassEnvelope = 0;
            captureFailed = null;
        }
        mode = next;
        if (mode === 'off') {
            detach();
            updateStatus('off');
        } else {
            locate();
            if (host && audioMode()) observeMedia();
        }
        resume();
    }
    const onMode = (event: Event): void => setMode(String((event as CustomEvent).detail));
    const onVisibility = (): void => {
        if (document.hidden) {
            releaseTaps();
            releaseShader();
        } else {
            if (mode !== 'off') locate();
            if (host && audioMode()) observeMedia();
        }
        resume();
    };
    const timer = setInterval(() => {
        if (mode === 'off' || document.hidden) return;
        locate();
        if (host && audioMode()) observeMedia();
        if (!frame) resume();
    }, 750);
    function setPreferences(value: unknown): void {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return;
        const raw = value as Partial<VisualizationPreferences>;
        const effects: Record<string, VisualizationControls> = {};
        for (const key of ['blur', 'blur-rotate', 'liquid', 'spectrum', ...Object.keys(shaderModes)]) {
            if (raw.effects && Object.hasOwn(raw.effects, key))
                effects[key] = normalizeVisualizationControls(raw.effects[key], key);
        }
        const layoutChanged = preferences.fullPage !== (raw.fullPage === true);
        preferences = { fullPage: raw.fullPage === true, effects };
        if (layoutChanged) detach();
        setMode(mode);
    }
    const onPreferences = (event: Event) => setPreferences((event as CustomEvent).detail);
    const onChromeInset = (event: Event) => setChromeInset((event as CustomEvent).detail);
    // Chromium dispatches currententrychange for pushState, replaceState and traversal
    // synchronously, before the next paint. Keep popstate for history fallback.
    navigationEvents?.addEventListener('currententrychange', onRouteChange);
    window.addEventListener('popstate', onRouteChange, true);
    window.addEventListener('sc-visualizer-chrome-inset', onChromeInset);
    window.addEventListener('sc-visualizer-preferences', onPreferences);
    window.addEventListener('sc-visualizer-mode', onMode);
    document.addEventListener('visibilitychange', onVisibility);
    page.__scNativeVisualizer = {
        setMode,
        setPreferences,
        status: () => status,
        metrics: () => ({
            level,
            maxBand: Math.max(...bands),
            volume: playingMedia?.volume ?? null,
            shader: shaderState ? mode : null,
            shaderFrames,
            paletteReady,
        }),
        dispose: () => {
            document.removeEventListener('DOMContentLoaded', mountVolumeStyle);
            chromeStyle.remove();
            if (discovery) cancelAnimationFrame(discovery);
            disposed = true;
            clearInterval(timer);
            cancelAnimationFrame(frame);
            releaseTaps();
            detach();
            style.remove();
            volumeStyle.remove();
            outputs.clear();
            if (textureImage) textureImage.onload = null;
            textureImage = null;
            liquidTexture = null;
            if (paletteImage) paletteImage.onload = null;
            paletteImage = null;
            navigationEvents?.removeEventListener('currententrychange', onRouteChange);
            window.removeEventListener('popstate', onRouteChange, true);
            window.removeEventListener('sc-visualizer-mode', onMode);
            window.removeEventListener('sc-visualizer-preferences', onPreferences);
            window.removeEventListener('sc-visualizer-chrome-inset', onChromeInset);
            document.removeEventListener('visibilitychange', onVisibility);
            if (nativeConnect && AudioNode.prototype.connect === hookedConnect)
                AudioNode.prototype.connect = nativeConnect;
            if (nativePlay && HTMLMediaElement.prototype.play === hookedPlay)
                HTMLMediaElement.prototype.play = nativePlay;
            playingMedia = null;
            delete page.__scNativeVisualizer;
        },
    };
}
