import { contextBridge, ipcRenderer } from 'electron';
import type { TrackInfo, TrackUpdateReason } from './types';
import { installApiCacheCapture } from './services/apiCacheCapture';
import { installLikesArtwork } from './services/likesArtwork';
import { installPageResume } from './services/pageResumeScript';
import { installPlaybackDirection } from './services/playbackDirection';
import { installNativePreparedLists } from './services/nativePreparedLists';
import { installNativeVisualizer, nativeVisualizerShader } from './services/nativeVisualizer';

contextBridge.exposeInMainWorld('soundcloudAPI', {
    sendTrackUpdate: (data: TrackInfo, reason: TrackUpdateReason) => {
        ipcRenderer.send('soundcloud:track-update', {
            data,
            reason,
        });
    },
    saveCurrentTrack: (): Promise<string> => {
        return ipcRenderer.invoke('sc-cache:save-current');
    },
    getPlaybackDirectionPreferences: () => ipcRenderer.invoke('playback-direction:preferences'),
    setPlaybackDirection: (direction: string) => ipcRenderer.invoke('playback-direction:set', direction),
    getPageCachePreferences: () => ipcRenderer.invoke('page-cache:preferences'),
    hasPreparedFeed: (): Promise<boolean> => ipcRenderer.invoke('sc-snapshot:feed-ready'),
    hasPreparedLikes: (url: string): Promise<boolean> => ipcRenderer.invoke('sc-snapshot:likes-ready', url),
    getStartupPagePosition: (href: string) => ipcRenderer.invoke('page-resume:startup', href),
    getPagePosition: (href: string) => ipcRenderer.invoke('page-resume:get', href),
    savePagePosition: (position: unknown) => ipcRenderer.send('page-resume:save', position),
    captureApiResponse: (url: string, text: string) => ipcRenderer.send('sc-cache:api-response', url, text),
    observeSnapshotPage: (url: string, text: string) => ipcRenderer.send('sc-snapshot:observe', url, text),
    observeApiIdentity: (id: number) => ipcRenderer.send('sc-snapshot:identity', id),
    registerNativeFeedAnchor: (anchors: string[]): Promise<number> =>
        ipcRenderer.invoke('sc-snapshot:feed-anchor', anchors),
    consumeNativeFeedAnchor: (token: number): Promise<boolean> => ipcRenderer.invoke('sc-snapshot:feed-result', token),
});

// Observe the original responses before SoundCloud starts its own fetch/XHR calls.
// Chromium retains control of authentication, redirects, streaming and cancellation.
window.addEventListener('sc-visualizer-layout', (event) => {
    const active: unknown = (event as CustomEvent).detail;
    if (typeof active === 'boolean') ipcRenderer.send('sc-visualizer:layout', active);
});
contextBridge.executeInMainWorld({ func: installNativeVisualizer, args: [nativeVisualizerShader] });
ipcRenderer.on('sc-visualizer:chrome-inset', (_event, inset: number) =>
    contextBridge.executeInMainWorld({
        func: (value: number) => {
            window.dispatchEvent(new CustomEvent('sc-visualizer-chrome-inset', { detail: value }));
        },
        args: [inset],
    }),
);
ipcRenderer.on('sc-visualizer:preferences', (_event, preferences: unknown) =>
    contextBridge.executeInMainWorld({
        func: (value: unknown) => {
            window.dispatchEvent(new CustomEvent('sc-visualizer-preferences', { detail: value }));
        },
        args: [preferences],
    }),
);
ipcRenderer.on('sc-visualizer:mode', (_event, mode: string) =>
    contextBridge.executeInMainWorld({
        func: (value: string) => {
            window.dispatchEvent(new CustomEvent('sc-visualizer-mode', { detail: value }));
        },
        args: [mode],
    }),
);
contextBridge.executeInMainWorld({ func: installNativePreparedLists });
contextBridge.executeInMainWorld({ func: installPlaybackDirection });
contextBridge.executeInMainWorld({ func: installLikesArtwork });
contextBridge.executeInMainWorld({ func: installApiCacheCapture });
contextBridge.executeInMainWorld({ func: installPageResume });
ipcRenderer.on('sc-snapshot:ready', (_event, path: string) =>
    contextBridge.executeInMainWorld({
        func: (endpoint: string) => {
            (window as Window & { __scPrepareNativeLists?: (path: string) => void }).__scPrepareNativeLists?.(endpoint);
        },
        args: [path],
    }),
);

ipcRenderer.on('page-cache:preferences', (_event, preferences: unknown) =>
    contextBridge.executeInMainWorld({
        func: (value: unknown) => {
            window.dispatchEvent(new CustomEvent('sc-page-cache-preferences', { detail: value }));
        },
        args: [preferences],
    }),
);

ipcRenderer.on('playback-direction:preferences', (_event, preferences: unknown) =>
    contextBridge.executeInMainWorld({
        func: (value: unknown) => {
            window.dispatchEvent(new CustomEvent('sc-playback-direction-preferences', { detail: value }));
        },
        args: [preferences],
    }),
);
