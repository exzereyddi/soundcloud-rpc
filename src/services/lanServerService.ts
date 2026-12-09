import * as http from 'http';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Tiny LAN HTTP server: lets other devices on the network see
 * what's currently playing plus cache stats.
 * GET /        -> dark html widget (auto refresh)
 * GET /now.json -> current track info
 * GET /stats.json -> cache stats
 * GET /artwork?url=<artwork-url> -> cached artwork or passthrough
 */
export class LanServerService {
    private server: http.Server | null = null;
    private port = 7345;

    constructor(
        private store: any,
        private getTrackInfo: () => any,
        private getStats: () => any,
        private getArtPath: (url: string) => string | null,
        private translate: (key: string) => string = (key) => key,
    ) {
        this.sync();
    }

    sync() {
        const enabled = !!this.store.get('lanApiEnabled', false);
        const port = parseInt(String(this.store.get('lanApiPort', '7345')), 10) || 7345;
        if (!enabled) {
            this.stop();
            return;
        }
        if (this.server && this.port === port) return;
        this.stop();
        this.port = port;
        this.server = http.createServer((req, res) => this.handle(req, res));
        this.server.on('error', (error) => {
            console.error('[lan]', (error as Error).message);
        });
        this.server.listen(port, '0.0.0.0', () => {
            console.log(`[lan] listening on 0.0.0.0:${port}`);
        });
    }

    stop() {
        if (this.server) {
            try {
                this.server.close();
            } catch {
                // ignore
            }
            this.server = null;
        }
    }

    private cors(res: http.ServerResponse) {
        res.setHeader('Access-Control-Allow-Origin', '*');
    }

    private handle(req: http.IncomingMessage, res: http.ServerResponse) {
        try {
            const u = new URL(req.url ?? '/', 'http://localhost');
            this.cors(res);
            if (u.pathname === '/now.json') {
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.end(JSON.stringify({ track: this.getTrackInfo(), ts: Date.now() }));
                return;
            }
            if (u.pathname === '/stats.json') {
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.end(JSON.stringify(this.getStats() ?? {}));
                return;
            }
            if (u.pathname === '/artwork') {
                const url = u.searchParams.get('url') ?? '';
                const filePath = this.getArtPath(url);
                if (filePath && fs.existsSync(filePath)) {
                    res.setHeader('Content-Type', filePath.endsWith('.png') ? 'image/png' : 'image/jpeg');
                    fs.createReadStream(filePath).pipe(res);
                    return;
                }
                res.statusCode = 404;
                res.end('not cached');
                return;
            }
            if (u.pathname === '/') {
                res.setHeader('Content-Type', 'text/html; charset=utf-8');
                res.end(this.widgetHtml());
                return;
            }
            res.statusCode = 404;
            res.end('not found');
        } catch {
            res.statusCode = 500;
            res.end('error');
        }
    }

    private widgetHtml(): string {
        const t = this.translate;
        const strings = JSON.stringify({
            nowPlaying: t('lanNowPlaying'),
            idle: t('lanIdle'),
            noConnection: t('lanNoConnection'),
            openTrack: t('lanOpenTrack'),
            paused: t('lanPaused'),
            playing: t('lanPlaying'),
        });
        return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>SoundCloud RPC</title>
<style>
 body{background:#0e0e12;color:#eee;font-family:system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}
 .card{max-width:480px;width:100%;padding:28px;border-radius:12px;background:#17171c;box-shadow:0 8px 40px rgba(0,0,0,.5)}
 h1{font-size:16px;margin:0 0 16px;color:#9aa}
 img{width:200px;height:200px;border-radius:8px;object-fit:cover;background:#222;float:right;margin:0 0 12px 16px}
 .t{font-size:20px;font-weight:600;margin:4px 0}
 .a{font-size:15px;color:#a8a8b3;margin:2px 0 12px}
 .s{font-size:12px;color:#777780;margin-top:14px}
 .btn{display:inline-block;margin-top:14px;padding:8px 14px;border-radius:6px;background:#ff5500;color:#fff;text-decoration:none;font-weight:600}
</style></head>
<body><div class="card" id="c">loading...</div>
<script>
const S = ${strings};
async function tick(){
 try{
  const r = await fetch('/now.json'); const d = await r.json();
  const t = d.track || {};
  const el = document.getElementById('c');
  if(!t || !t.title){ el.innerHTML = '<h1>SoundCloud</h1><div class="a">'+S.idle+'</div>'; return; }
  const art = t.artwork ? '/artwork?url=' + encodeURIComponent(t.artwork.replace('50x50.','t500x500.')) : '';
  const open = t.url ? '<a class="btn" target="_blank" href="'+t.url+'">'+S.openTrack+'</a>' : '';
  el.innerHTML = (art?'<img src="'+art+'" onerror="this.remove()">':'') +
   '<h1>'+S.nowPlaying+'</h1><div class="t">'+(t.title||'')+'</div><div class="a">'+(t.author||'')+'</div>'+
   '<div>'+(t.isPlaying?'<b>▶ '+S.playing+'</b>':S.paused)+'</div>'+open;
 }catch(e){ document.getElementById('c').innerHTML='<h1>SoundCloud</h1><div class="a">'+S.noConnection+'</div>'; }
}
tick(); setInterval(tick, 5000);
</script></body></html>`;
    }
}

export function hashUrl(url: string): string {
    return crypto.createHash('sha256').update(url).digest('hex');
}

export function joinSafe(root: string, id: string): string | null {
    const resolved = path.normalize(path.join(root, id));
    if (!resolved.startsWith(root)) return null;
    return resolved;
}
