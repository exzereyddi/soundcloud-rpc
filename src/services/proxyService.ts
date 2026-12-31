import { readPreferences } from '../settings/readPreferences';
import type { Session } from 'electron';
import type ElectronStore = require('electron-store');

export class ProxyService {
    private session: Session;
    private store: ElectronStore;
    private onNotification: (message: string) => void;

    constructor(session: Session, store: ElectronStore, notifyCallback: (message: string) => void) {
        this.session = session;
        this.store = store;
        this.onNotification = notifyCallback;
    }

    async apply(): Promise<void> {
        const get = readPreferences(this.store);
        const proxyEnabled = get('proxyEnabled');
        const proxyHost = get('proxyHost');
        const proxyPort = get('proxyPort');

        if (proxyEnabled && proxyHost && proxyPort) {
            try {
                await this.session.setProxy({
                    proxyRules: `http://${proxyHost}:${proxyPort}`,
                });
            } catch (err) {
                console.error('Failed to set proxy:', err);
                this.onNotification('Failed to set proxy. Check your settings.');
            }
        } else {
            await this.session.setProxy({ mode: 'direct' });
        }
    }

    transformKey(key: string): string {
        const keyMap: Record<string, string> = {
            proxyEnabled: 'proxyEnabled',
            proxyHost: 'proxyHost',
            proxyPort: 'proxyPort',
            proxyData: 'proxyData',
        };
        return keyMap[key] || key;
    }
}
