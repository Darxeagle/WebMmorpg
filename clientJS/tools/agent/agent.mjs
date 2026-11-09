// CLI over lib.mjs: one command per call, the browser keeps running between calls (the game page keeps its connection to the server).
//   node clientJS/tools/agent/agent.mjs <command> [args] [--opt=value]
// `start` launches a small background process (the daemon) that owns the Playwright browser and listens on 127.0.0.1:$AGENT_PORT (default 9333); every other
// command is a request to it. `stop` closes the browser and the daemon (it also exits on its own after AGENT_IDLE_MIN minutes without a command, default 60).
// A second agent at the same time: give it another AGENT_PORT (its own daemon, browser and profile).
// Commands (details and a worked example: clientJS/CLAUDE.md):
//   start [--url=http://localhost:8200] [--size=1280x800] [--headed] [--fresh]   open the browser + the game page (the `clientjs` launch config must run)
//   login [--name=Hero]                guest login, create/pick a character, enter the world
//   shot [name]                        PNG of the page -> prints the path (.claude/temp/clientjs-agent/<AGENT_ROUND or adhoc>/)
//   state [dotted.path]                game state as JSON (self.hp, quests, hotbar, inventory, dialogue, gossip, ...)
//   gui [--all] [--layer=modal] [text] visible gui widgets with text / tooltips / rectangles; `text` filters, --layer = hud | windows | modal | overlay (an open window is under modal)
//   ents [name]                        entities in sight with screen coordinates
//   click <x> <y> | click <text>       real mouse click at a point, or on the gui widget showing <text>   [--right] [--double] [--index=N]
//   tap <name|id> [--right]            LEFT-click a world entity (selects an NPC / monster); --right = act on it (talk, attack, pick up, gather)
//   act <name|id>                      same as tap --right
//   goto <wx> <wy>                     walk to a world point (the server paths the whole way)
//   key <Key> [--hold=ms]              press a key: 1..9, KeyW, Enter, Escape, Space, KeyI ...
//   type <text>                        type into the focused field
//   eval <js>                          evaluate in the page
//   wait <ms> | waitfor <js> [--timeout=ms]
//   errors                             the client's error log + console errors, exceptions, failed requests, socket close
//   net [n] [--raw]                    the last n packets sent / received (default 30); --raw = the WebSocket frames Playwright saw
//   stop                               close the browser
import http from 'node:http';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Agent, outDir, sleep, guiRows, entityRows, netRows } from './lib.mjs';

const PORT = Number(process.env.AGENT_PORT || 9333);
const BASE = `http://127.0.0.1:${PORT}`;
const PROFILE = join(tmpdir(), `webrpg-clientjs-agent-profile-${PORT}`);
const out = (v) => (typeof v === 'string' ? v : JSON.stringify(v, null, 1));
const HELP = 'agent.mjs commands: start login shot state gui ents click tap act goto key type eval wait waitfor errors net stop (see the header of this file / clientJS/CLAUDE.md)';

/** Runs one command against the agent; returns the text to print. Shared by the daemon (and so by every CLI call). */
async function run(holder, cmd, pos, opts, round) {
    if (cmd === 'start') {
        if (holder.agent) await holder.agent.stop();
        holder.agent = await Agent.start({ url: opts.url || 'http://localhost:8200', size: opts.size || '1280x800', headed: Boolean(opts.headed), fresh: Boolean(opts.fresh), profile: PROFILE });
        holder.agent.context.on('close', () => process.exit(0)); // the browser window was closed by hand
        return `started: mode=${await holder.agent.eval('window.__app.mode')}  output dir: ${outDir(round)}`;
    }
    const a = holder.agent;
    if (!a) throw new Error('no browser is running: run `agent.mjs start` first');
    switch (cmd) {
        case 'login': return out(await a.login({ name: opts.name || '' }));
        case 'shot': return out(await a.shot(pos[0] || '', { dir: outDir(round) }));
        case 'state': return out(await a.state(pos[0] || ''));
        case 'gui': return guiRows(await a.gui(Boolean(opts.all)), { layer: opts.layer || '', filter: pos[0] || '' });
        case 'ents': return entityRows(await a.entities(), pos[0] || '');
        case 'click': {
            const o = { right: Boolean(opts.right), double: Boolean(opts.double), index: Number(opts.index || 0) };
            if (pos.length >= 2 && !Number.isNaN(Number(pos[0])) && !Number.isNaN(Number(pos[1]))) { await a.click(Number(pos[0]), Number(pos[1]), o); return `clicked (${pos[0]}, ${pos[1]})`; }
            const h = await a.clickText(pos.join(' '), o);
            return `clicked ${h.name} "${h.text || h.tip}" at (${h.cx}, ${h.cy})`;
        }
        case 'act': opts.right = true; // falls through
        case 'tap': { const e = await a.clickEntity(pos.join(' '), { right: Boolean(opts.right) }); return `clicked ${e.kind} ${e.name}#${e.id} at (${e.sx}, ${e.sy})`; }
        case 'goto': return out(await a.goto(Number(pos[0]), Number(pos[1]), { near: Number(opts.near || 40) }));
        case 'key': await a.key(pos[0], { holdMs: Number(opts.hold || 0) }); return `pressed ${pos[0]}`;
        case 'type': await a.type(pos.join(' ')); return 'typed';
        case 'eval': return out(await a.eval(pos.join(' ')));
        case 'wait': await sleep(Number(pos[0] || 500)); return 'waited';
        case 'waitfor': return out(await a.waitFor(pos.join(' '), { timeout: Number(opts.timeout || 10000) }));
        case 'errors': return out(await a.errors());
        case 'net': return netRows(opts.raw ? a.rawFrames(Number(pos[0] || 30)) : await a.net(Number(pos[0] || 30)));
        default: throw new Error(`unknown command "${cmd}". ${HELP}`);
    }
}

// ---- daemon: owns the browser between CLI calls ----------------------------------------------------------------------------------------

function daemon() {
    const holder = { agent: null };
    const idleMs = Number(process.env.AGENT_IDLE_MIN || 60) * 60000;
    let idle;
    const bump = () => { clearTimeout(idle); idle = setTimeout(() => shutdown(), idleMs); };
    const shutdown = async () => { if (holder.agent) await holder.agent.stop(); process.exit(0); };
    const server = http.createServer((req, res) => {
        bump();
        // The custom header makes a browser page on another origin unable to send us commands (it would need a CORS preflight we never answer).
        if (req.headers['x-agent'] !== '1') { res.writeHead(403).end(); return; }
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', async () => {
            const reply = (o) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(o));
            if (req.url === '/ping') { reply({ ok: true }); return; }
            try {
                const { cmd, pos, opts, round } = JSON.parse(body);
                if (cmd === 'stop') { reply({ out: 'stopped' }); await shutdown(); return; }
                reply({ out: await run(holder, cmd, pos, opts, round) });
            } catch (e) {
                reply({ error: e.message });
            }
        });
    });
    server.on('error', (e) => { console.error(`daemon: ${e.message}`); process.exit(1); });
    server.listen(PORT, '127.0.0.1', bump);
}

// ---- client: one CLI call -----------------------------------------------------------------------------------------------------------

/** One request to the daemon. node:http with a throw-away agent (no keep-alive socket): exiting with a pooled fetch socket still closing trips a libuv assertion on Windows. */
function call(path, body) {
    return new Promise((resolve, reject) => {
        const req = http.request(BASE + path, { method: 'POST', agent: false, headers: { 'x-agent': '1', connection: 'close' } }, (res) => {
            let data = '';
            res.on('data', (c) => { data += c; });
            res.on('end', () => { try { resolve(JSON.parse(data)); } catch (e) { reject(e); } });
        });
        req.on('error', reject);
        req.end(JSON.stringify(body || {}));
    });
}

async function alive() {
    try { return (await call('/ping')).ok === true; } catch { return false; }
}

async function main() {
    const argv = process.argv.slice(2);
    const cmd = argv.shift();
    const opts = {};
    const pos = [];
    for (const a of argv) {
        const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
        if (m) opts[m[1]] = m[2] === undefined ? true : m[2]; else pos.push(a);
    }
    if (!cmd || cmd === 'help') { console.log(HELP); return; }
    if (!(await alive())) {
        if (cmd === 'stop') { console.log('not running'); return; }
        if (cmd !== 'start') throw new Error('no browser is running: run `agent.mjs start` first');
        spawn(process.execPath, [fileURLToPath(import.meta.url), '--daemon'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
        for (let i = 0; i < 50 && !(await alive()); i++) await sleep(100);
        if (!(await alive())) throw new Error(`the agent daemon did not come up on port ${PORT}`);
    }
    const r = await call('/cmd', { cmd, pos, opts, round: process.env.AGENT_ROUND || 'adhoc' });
    if (r.error) { console.error(`error: ${r.error}`); process.exitCode = 1; } else console.log(r.out);
}

if (process.argv[2] === '--daemon') daemon();
else main().catch((e) => { console.error(`error: ${e.message}`); process.exitCode = 1; });
