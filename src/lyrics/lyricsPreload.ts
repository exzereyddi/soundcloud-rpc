import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('lyricsAPI', {
    onLyricsUpdate: (callback: (lyrics: any) => void) => {
        ipcRenderer.on('lyrics:update', (_event, lyrics) => {
            callback(lyrics);
        });
    },
    onTimeUpdate: (callback: (time: number) => void) => {
        ipcRenderer.on('lyrics:time-update', (_event, time) => {
            callback(time);
        });
    },
    onSettings: (callback: (settings: { fontSize?: number }) => void) => {
        ipcRenderer.on('lyrics:settings', (_event, settings) => {
            callback(settings ?? {});
        });
    },
    closeWindow: () => {
        ipcRenderer.send('lyrics:close');
    },
    pick: (payload: { id: number }) => {
        return ipcRenderer.invoke('lyrics:pick', payload);
    },
});
