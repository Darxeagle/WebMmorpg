// Agent driver library: drives clientJS in the machine's real Chrome (Edge as a fallback) through Playwright (`playwright-core`, no browser download).
// The CLI (agent.mjs), the MCP server (mcpServer.mjs) and scenario scripts (scenarios/*.mjs) all use it. Docs: clientJS/CLAUDE.md.
//
//   const a = await Agent.start({ url, size, headed, fresh });   launches a browser of its own (it dies with this process) and opens the game page (?test=1)
//   await a.stop()                                              closes the browser: ALWAYS do this when done
//   await a.shot(name)         -> png path        await a.state(path?)        window.__game.state() (optionally one dotted path)
//   await a.click(x, y) | a.clickText('Inventory') | a.clickEntity('Aldric')      real mouse events, like a player
//   await a.key('1') | a.hold('KeyW', 500) | a.type('hello')                      real key events (Playwright key names: 'a', '1', 'KeyW', 'Enter', 'Escape', 'ArrowUp')
//   await a.eval('js expression')   await a.waitFor('window.__game.state().self.level >= 2', { timeout })
//   await a.login()            guest login + a character (creates one when the account has none)
//   await a.goto(wx, wy)       walks toward a world point (the same call as a right click on the ground), repeatedly, until near
//   await a.errors()           the client's error log + what only the browser sees (console errors, uncaught exceptions, failed requests, socket close)
//   await a.net(n) | a.rawFrames(n)   decoded packet log of the hook | raw WebSocket frames seen by Playwright
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(here, '../../..');

/** ASCII names for the emoji-only top bar buttons (Bash commands must stay ASCII): `click inventory`. */
export const ALIASES = { inventory: '\u{1F392}', quests: '\u{1F4DC}', menu: '☰' };

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Where pictures and logs go: .claude/temp/<feature>/<round>/ (git-ignored). */
export function outDir(round = process.env.AGENT_ROUND || 'adhoc', feature = process.env.AGENT_FEATURE || 'clientjs-agent') {
    const d = join(repoRoot, '.claude', 'temp', feature, round);
    mkdirSync(d, { recursive: true });
    return d;
}

/** The channels tried in order (the machine's own browsers); `AGENT_CHANNEL=msedge` picks one, `AGENT_BROWSER=<exe>` a specific executable. */
function browserChoices() {
    if (process.env.AGENT_BROWSER) return [{ executablePath: process.env.AGENT_BROWSER }];
    if (process.env.AGENT_CHANNEL) return [{ channel: process.env.AGENT_CHANNEL }];
    return [{ channel: 'chrome' }, { channel: 'msedge' }];
}

const LOG_MAX = 200;

export class Agent {
    constructor(context, page, tempProfile) {
        this.context = context;
        this.page = page;
        this.tempProfile = tempProfile;
        this.shotCount = 0;
        this.log = [];
        this.frames = [];
        this.stopped = false;
        const note = (kind, text) => { this.log.push({ kind, text: String(text).slice(0, 500) }); if (this.log.length > LOG_MAX) this.log.shift(); };
        // "Failed to load resource" is the console twin of an `http` / `requestfailed` entry below (which names the URL); `exp.json` is an optional dev file (boot.js).
        page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) note('console', m.text()); });
        page.on('pageerror', (e) => note('pageerror', e.stack || e.message));
        page.on('requestfailed', (r) => note('requestfailed', `${r.method()} ${r.url()} ${r.failure() && r.failure().errorText}`));
        page.on('response', (r) => { if (r.status() >= 400 && !r.url().endsWith('/exp.json')) note('http', `${r.status()} ${r.request().method()} ${r.url()}`); });
        page.on('websocket', (ws) => {
            const frame = (dir) => (e) => {
                const p = e.payload;
                this.frames.push({ dir, data: typeof p === 'string' ? p.slice(0, 300) : `<binary ${p.length} bytes>` });
                if (this.frames.length > LOG_MAX) this.frames.shift();
            };
            ws.on('framesent', frame('->'));
            ws.on('framereceived', frame('<-'));
            ws.on('close', () => note('websocket', `closed: ${ws.url()}`));
        });
    }

    /**
     * Launches a browser of its own and opens the game; `url` is the clientJS dev server origin. Without `profile` the browser gets a private
     * throw-away profile (a new guest account, removed on `stop`), so any number can run at once; a given `profile` directory keeps the stored guest login
     * between runs (`fresh` forgets it) and can serve one browser at a time.
     */
    static async start({ url = 'http://localhost:8200', size = '1280x800', headed = false, fresh = false, profile = '' } = {}) {
        const tempProfile = profile ? '' : mkdtempSync(join(tmpdir(), 'webrpg-clientjs-agent-'));
        profile ||= tempProfile;
        const [w, h] = size.split('x').map(Number);
        const args = [
            '--autoplay-policy=no-user-gesture-required',
            // WebGL: the machine's GPU by default (cheap on CPU); AGENT_GL=swiftshader forces software rendering for a machine without a GPU.
            '--ignore-gpu-blocklist', '--enable-webgl',
            ...(process.env.AGENT_GL === 'swiftshader' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : process.platform === 'win32' ? ['--use-angle=d3d11'] : []),
        ];
        let context;
        let lastError;
        for (const choice of browserChoices()) {
            try {
                context = await chromium.launchPersistentContext(profile, { ...choice, headless: !headed, viewport: { width: w, height: h }, deviceScaleFactor: 1, args });
                break;
            } catch (e) { lastError = e; }
        }
        if (!context) throw new Error(`could not start Chrome / Edge (${String(lastError && lastError.message).split('\n')[0]}). Is another agent browser using this profile (${profile})? Give each concurrent user its own AGENT_PORT / profile.`);
        const page = context.pages()[0] || await context.newPage();
        const a = new Agent(context, page, tempProfile);
        try {
            const sep = url.includes('?') ? '&' : '?';
            const full = `${url}${sep}server=${encodeURIComponent(new URL(url).origin)}&test=1&fps=${process.env.AGENT_FPS || 15}`;
            await page.goto(full);
            await a.waitFor('window.__game && window.__app && window.__app.mode !== "boot"', { timeout: 30000 });
            if (fresh) {
                // The stored login lives in this origin's localStorage: clear it on the game page itself, then load the page again.
                await a.eval('try { localStorage.clear(); sessionStorage.clear(); } catch (e) {}');
                await page.goto(full);
                await a.waitFor('window.__game && window.__app && window.__app.mode === "login"', { timeout: 30000 });
                a.log = a.log.filter((l) => l.kind !== 'websocket'); // the reload closed the first page's socket: not a finding
            }
        } catch (e) {
            await a.stop();
            throw e;
        }
        return a;
    }

    /** Closes the browser. */
    async stop() {
        if (this.stopped) return;
        this.stopped = true;
        await this.context.close().catch(() => {});
        if (this.tempProfile) rmSync(this.tempProfile, { recursive: true, force: true });
    }

    // ---- reading ----------------------------------------------------------------------------------------------------------------------

    eval(expr) { return this.page.evaluate(expr); }

    async waitFor(expr, { timeout = 10000, every = 150 } = {}) {
        try {
            const h = await this.page.waitForFunction(expr, null, { timeout, polling: every });
            return await h.jsonValue();
        } catch (e) {
            if (e.name === 'TimeoutError') throw new Error(`timed out after ${timeout} ms waiting for: ${expr}`);
            throw e;
        }
    }

    /** window.__game.state(), or one dotted path of it (`self.hp`, `quests.0.name`). */
    async state(path = '') {
        const s = await this.eval('JSON.stringify(window.__game ? window.__game.state() : null)');
        let v = JSON.parse(s);
        for (const k of path ? path.split('.') : []) v = v == null ? v : v[k];
        return v;
    }

    gui(all = false) { return this.eval(`window.__game.gui({all:${all}})`); }
    find(q) { return this.eval(`window.__game.find(${JSON.stringify(q)})`); }
    entities() { return this.eval('window.__game.entities()'); }

    /** The client's own error log, then what only the browser sees (console errors, uncaught exceptions, failed requests, HTTP >= 400, socket close). */
    async errors() {
        const own = await this.eval('window.__game ? window.__game.errors() : []').catch(() => []);
        return [...own, ...this.log.map((l) => ({ level: 'error', text: `[${l.kind}] ${l.text}` }))];
    }

    /** The last n packets as the hook decodes them (`->` sent, `<-` received). */
    net(n = 30) { return this.eval(`window.__game.net(${Number(n)})`); }

    /** The last n raw WebSocket frames Playwright saw, Ping / Pong included. */
    rawFrames(n = 30) { return this.frames.slice(-n); }

    async shot(name = '', { dir = outDir() } = {}) {
        const file = join(dir, `${name || `shot-${String(++this.shotCount).padStart(2, '0')}`}.png`);
        await this.page.screenshot({ path: file });
        return file;
    }

    // ---- acting -----------------------------------------------------------------------------------------------------------------------

    async click(x, y, { right = false, double = false } = {}) {
        const button = right ? 'right' : 'left';
        await this.page.mouse.move(x, y);
        for (let i = 1; i <= (double ? 2 : 1); i++) {
            await this.page.mouse.down({ button, clickCount: i });
            await this.page.mouse.up({ button, clickCount: i });
        }
        await sleep(120);
    }

    /** Clicks the gui widget whose text / tooltip contains `text` (the most specific interactive one). Throws with the visible texts when none. */
    async clickText(text, opts = {}) {
        const hits = await this.find(ALIASES[text.toLowerCase()] || text);
        if (!hits.length) {
            const seen = (await this.gui()).filter((n) => n.text).map((n) => n.text).slice(0, 25);
            throw new Error(`no visible widget matches "${text}". Visible texts: ${JSON.stringify(seen)}`);
        }
        const h = hits[opts.index || 0];
        await this.click(h.cx, h.cy, opts);
        return h;
    }

    /** Clicks a world entity by name (substring) or numeric id at its on-screen position. */
    async clickEntity(nameOrId, opts = {}) {
        const ents = await this.entities();
        const q = String(nameOrId).toLowerCase();
        const matches = ents.filter((e) => !e.self && (String(e.id) === q || e.name.toLowerCase().includes(q)));
        if (!matches.length) throw new Error(`no entity "${nameOrId}" in sight. In sight: ${ents.filter((e) => !e.self).map((e) => `${e.name}#${e.id}`).slice(0, 20).join(', ')}`);
        const self = ents.find((e) => e.self) || { x: 0, y: 0 };
        matches.sort((a, b) => Math.hypot(a.x - self.x, a.y - self.y) - Math.hypot(b.x - self.x, b.y - self.y));
        const e = matches[0];
        const { width, height } = this.page.viewportSize();
        if (e.sx < 0 || e.sy < 0 || e.sx > width || e.sy > height) throw new Error(`${e.name}#${e.id} is off screen (screen ${e.sx}, ${e.sy}; world ${e.x}, ${e.y}): goto it first`);
        await this.click(e.sx, e.sy, opts);
        return e;
    }

    async key(name, { holdMs = 0 } = {}) {
        if (holdMs) {
            await this.page.keyboard.down(name);
            await sleep(holdMs);
            await this.page.keyboard.up(name);
        } else {
            await this.page.keyboard.press(name);
        }
        await sleep(100);
    }

    hold(name, ms) { return this.key(name, { holdMs: ms }); }

    async type(text) {
        await this.page.keyboard.type(text, { delay: 20 });
        await sleep(80);
    }

    // ---- lobby ------------------------------------------------------------------------------------------------------------------------

    /** Clicks a DOM button of the lobby screens by its visible text: an exact match in an open dialog first, then an exact match anywhere, then a substring. False when there is none. */
    async domClick(text) {
        const esc = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const exact = new RegExp(`^${esc}$`, 'i');
        const part = new RegExp(esc, 'i');
        for (const b of [this.page.getByRole('dialog').getByRole('button', { name: exact }), this.page.getByRole('button', { name: exact }), this.page.getByRole('button', { name: part })]) {
            if (await b.count()) { await b.first().click(); return true; }
        }
        return false;
    }

    /**
     * Logs in as a guest (a new guest account per fresh browser profile; the stored login is reused otherwise) and enters the game with the
     * first character, creating `name` when the account has none. Resolves when the world is running.
     */
    async login({ name = '' } = {}) {
        const page = this.page;
        const mode = await this.eval('window.__app.mode');
        if (mode === 'game') return this.state();
        if (mode === 'login') {
            await page.locator('[data-screen=login]:not(.hidden) .form:not(.hidden)').waitFor({ timeout: 15000 });
            if (!(await this.domClick('play as guest'))) throw new Error('no "Play as Guest" button');
        }
        await page.locator('[data-screen=characters]:not(.hidden)').waitFor({ timeout: 60000 });
        const hasChar = (await page.locator('.char-slot:not(.empty)').count()) > 0;
        if (!hasChar) {
            const field = page.locator('[data-screen=characters] input:visible').first();
            if (!(await field.count())) await page.locator('.char-slot.empty').first().click(); // an account without a character may open the dialog by itself
            await field.fill(name || `Agent${Math.floor(Math.random() * 9000 + 1000)}`);
            if (!(await this.domClick('create'))) throw new Error('no Create button in the new-character dialog');
            await page.locator('.char-slot:not(.empty)').first().waitFor({ timeout: 45000 });
        }
        await page.locator('.char-slot:not(.empty)').first().click();
        if (!(await this.domClick('enter'))) throw new Error('no Enter button on the character screen');
        await this.waitFor(`window.__app.mode === 'game' && window.__game.state().self`, { timeout: 40000 });
        await sleep(1500); // first frames, spawn burst
        return this.state();
    }

    // ---- walking ----------------------------------------------------------------------------------------------------------------------

    /**
     * Walks to world point (wx, wy): the same call as a right click on that ground point (`__game.walk`; the server paths the whole way, an off-screen
     * point works), re-issued every few seconds while the character is idle and still far. Resolves within `near` px; throws on `timeout`.
     */
    async goto(wx, wy, { near = 40, timeout = 90000 } = {}) {
        const end = Date.now() + timeout;
        let lastSent = 0;
        while (Date.now() < end) {
            const me = await this.state('self');
            if (Math.hypot(wx - me.x, wy - me.y) <= near) return me;
            if (!me.moving && Date.now() - lastSent > 1500) {
                await this.eval(`window.__game.walk(${wx}, ${wy})`);
                lastSent = Date.now();
            }
            await sleep(400);
        }
        throw new Error(`goto (${wx}, ${wy}) timed out; at ${JSON.stringify(await this.state('self'))}`);
    }
}

/** One line per gui widget: `* Button (cx,cy) WxH "text" tip="..."` (* = takes clicks). `layer` / `filter` narrow the list. */
export function guiRows(list, { layer = '', filter = '' } = {}) {
    const q = filter.toLowerCase();
    return list
        .filter((n) => !layer || n.layer === layer)
        .filter((n) => !q || n.text.toLowerCase().includes(q) || n.tip.toLowerCase().includes(q) || n.name.toLowerCase().includes(q))
        .map((n) => `${n.interactive ? '*' : ' '} ${n.name.padEnd(14)} (${n.cx},${n.cy}) ${n.w}x${n.h}  ${n.text ? JSON.stringify(n.text) : ''}${n.tip ? ` tip=${JSON.stringify(n.tip)}` : ''}`)
        .join('\n') || '(nothing visible)';
}

/** One line per entity in sight: kind, id, name, world and screen position, HP, quest marker. */
export function entityRows(list, filter = '') {
    const q = filter.toLowerCase();
    return list
        .filter((e) => !q || e.name.toLowerCase().includes(q))
        .map((e) => `${e.kind.padEnd(6)} #${String(e.id).padEnd(8)} ${e.name.padEnd(22)} world(${e.x},${e.y}) screen(${e.sx},${e.sy})${e.hp != null && e.kind !== 'item' ? ` hp ${e.hp}/${e.maxHp}` : ''}${e.indicator ? ` [${e.indicator}]` : ''}${e.self ? ' <- you' : ''}`)
        .join('\n') || '(nothing in sight)';
}

/** The packet log as text: `-> MoveRequest {...}`. */
export function netRows(list) {
    return list.map((p) => `${p.dir} ${p.type ?? ''} ${p.payload ?? p.data ?? ''}`.replace(/ +$/, '')).join('\n');
}
