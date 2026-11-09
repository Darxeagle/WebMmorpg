// Dev server: builds in watch mode and serves dist/ plus the shared static folders the way static.nginx.conf does
// (/maps, /art-cache, /sprites, /icons from ../shared). No dependencies. Usage: node tools/dev.mjs [port=8090] [--server=host:port]
import { createServer, request as httpRequest } from 'node:http';
import { connect as netConnect } from 'node:net';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shared = resolve(root, '../shared');
const args = process.argv.slice(2);
const serverArg = args.find((a) => a.startsWith('--server='));
const port = Number(args.find((a) => /^\d+$/.test(a)) || 8090);
const mounts = { '/maps/': join(shared, 'maps'), '/art-cache/': join(shared, 'art-cache'), '/sprites/': join(shared, 'sprites'), '/icons/': join(shared, 'icons') };
const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.webp': 'image/webp', '.map': 'application/json' };

// The game server only allows a few fixed browser origins (server/src/Program.cs), not this dev port: /api and /ws are proxied
// to it, so the page can use `?server=http://localhost:<this port>` (same origin, no CORS). `--server=host:port` or WEBRPG_DEV_SERVER=host:port overrides 127.0.0.1:5000.
const [upHost, upPort] = (serverArg ? serverArg.slice('--server='.length) : process.env.WEBRPG_DEV_SERVER || '127.0.0.1:5000').split(':');

spawn(process.execPath, [join(root, 'tools/build.mjs'), '--dev', '--watch'], { stdio: 'inherit' });

const server = createServer((req, res) => {
    if ((req.url || '').startsWith('/api/')) {
        const up = httpRequest({ host: upHost, port: Number(upPort), path: req.url, method: req.method, headers: { ...req.headers, host: `${upHost}:${upPort}` } }, (r) => {
            res.writeHead(r.statusCode || 502, r.headers);
            r.pipe(res);
        });
        up.on('error', () => { res.writeHead(502); res.end('game server unreachable'); });
        req.pipe(up);
        return;
    }
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    let base = process.env.CLIENTJS_OUT ? resolve(process.env.CLIENTJS_OUT) : join(root, 'dist');
    let rel = url === '/' ? '/index.html' : url;
    for (const [prefix, dir] of Object.entries(mounts)) {
        if (url.startsWith(prefix)) { base = dir; rel = url.slice(prefix.length - 1); }
    }
    const file = normalize(join(base, rel));
    if (!file.startsWith(base) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream', 'access-control-allow-origin': '*', 'cache-control': 'no-cache' });
    createReadStream(file).pipe(res);
});
// WebSocket: pipe the raw upgrade request to the game server.
server.on('upgrade', (req, socket, head) => {
    if (!(req.url || '').startsWith('/ws')) { socket.destroy(); return; }
    const up = netConnect(Number(upPort), upHost, () => {
        const lines = [`${req.method} ${req.url} HTTP/1.1`];
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
            const name = req.rawHeaders[i];
            lines.push(`${name}: ${name.toLowerCase() === 'host' ? `${upHost}:${upPort}` : req.rawHeaders[i + 1]}`);
        }
        up.write(lines.join('\r\n') + '\r\n\r\n');
        up.write(head);
        socket.pipe(up);
        up.pipe(socket);
    });
    up.on('error', () => socket.destroy());
    socket.on('error', () => up.destroy());
});
server.listen(port, '0.0.0.0', () => console.log(`clientJS dev server: http://localhost:${port}/ (static: /maps /art-cache /sprites /icons; /api and /ws proxied to ${upHost}:${upPort})`));
