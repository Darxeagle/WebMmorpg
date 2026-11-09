// MCP server "webmmorpg-js-client": the clientJS browser harness (lib.mjs, Playwright) as tools, so an agent (the `player` agent) can play the REAL client the
// way a person does - real mouse and key events, screenshots it can look at - and read the client's own state. A small stdio JSON-RPC (newline-delimited)
// implementation of the three MCP calls it needs (no MCP SDK). The browser lives inside this process: it has its own private profile (a new guest account per
// `start`), so any number of agents can run at once, and it dies with the process. Needs the `server-test` and `clientjs` launch configs running
// (.claude/launch.json); the first tool to call is `start`.
//
// Every action tool answers with a short text summary of the game after the action (like the headless client's tools); `screenshot` returns the
// picture itself as an image (and saves it under .claude/temp/clientjs-agent/<round>/).
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { Agent, outDir, sleep, guiRows, entityRows, netRows } from './lib.mjs';

const DEV_URL = process.env.CLIENTJS_URL || 'http://localhost:8200';
const ROUND = () => process.env.AGENT_ROUND || 'player';

let agent = null;

async function conn() {
    if (!agent) throw new Error('The browser is not running: call `start` first.');
    return agent;
}

async function closeBrowser() {
    if (agent) await agent.stop();
    agent = null;
}

/** One-paragraph description of the game right now: what a player sees in the HUD. */
export function summarize(s) {
    if (!s || !s.mode) return 'no game state';
    if (!s.self) return `screen: ${s.mode}`;
    const me = s.self;
    const out = [];
    out.push(`${me.name} Lv${me.level}${me.maxLevel > 0 && me.level >= me.maxLevel ? ' MAX' : ''}  HP ${me.hp}/${me.maxHp}  MP ${me.mp}/${me.maxMp}  XP ${me.exp}/${me.expToNext}  gold ${me.gold}  at (${me.x}, ${me.y})${me.moving ? ' moving' : ''}`);
    if (s.target) out.push(`target: ${s.target.name} ${s.target.hp}/${s.target.maxHp}${s.target.attacking ? ' (attacking)' : ''}`);
    if (s.windows && s.windows.length) out.push(`open windows: ${s.windows.join(', ')}`);
    if (s.toasts && s.toasts.length) out.push(`toasts: ${s.toasts.join(' | ')}`);
    const hintText = s.hint && typeof s.hint === 'object' ? s.hint.text : s.hint;
    if (hintText) out.push(`hint: ${hintText}`);
    if (s.dialogue) out.push(`dialogue with ${s.dialogue.npcName}: offerable [${(s.dialogue.offerable || []).map((q) => q.name).join('; ')}] active [${(s.dialogue.active || []).map((q) => `${q.name} ${q.progress}/${q.target}${q.readyToTurnIn ? ' READY' : ''}`).join('; ')}]`);
    if (s.gossip) out.push(`gossip with ${s.gossip.npcName}: ${(s.gossip.options || []).map((o) => `${o.kind}:${o.name}`).join('; ')}`);
    if (s.shop) out.push(`shop of ${s.shop.npcName}`);
    if (s.quests && s.quests.length) out.push(`quests: ${s.quests.map((q) => `${q.name} [${q.state}] ${q.progress}/${q.target}${q.readyToTurnIn ? ' READY' : ''}`).join('; ')}`);
    return out.join('\n');
}

async function summary() {
    const a = await conn();
    return summarize(await a.state());
}

const num = { type: 'number' };
const str = { type: 'string' };
const obj = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

const TOOLS = [
    { name: 'start', description: 'Open the browser and the game page (the `server-test` and `clientjs` launch configs must be running). Call once per session; every start is a brand-new guest account (a private browser profile).', schema: obj({ size: str, headed: { type: 'boolean' } }),
        run: async (a) => {
            try { await fetch(DEV_URL, { signal: AbortSignal.timeout(20000) }); } catch { throw new Error(`The client dev server is not answering on ${DEV_URL}: start the "clientjs" and "server-test" configs from .claude/launch.json.`); }
            await closeBrowser();
            agent = await Agent.start({ url: DEV_URL, size: a.size || '1280x800', headed: Boolean(a.headed) });
            return `browser open, screen: ${await agent.eval('window.__app.mode')}. Next: login.`;
        } },
    { name: 'login', description: 'Play as a guest: log in, create a character (or reuse the account\'s) and enter the world. `name` is the new character\'s name.', schema: obj({ name: str }), run: async (a) => { await (await conn()).login({ name: a.name || '' }); return summary(); } },
    { name: 'screenshot', description: 'A picture of the game as the player sees it.', schema: obj({ name: str }), image: true,
        run: async (a) => { const c = await conn(); const file = await c.shot(a.name || ''); return { file, text: `saved ${file}\n${await summary()}` }; } },
    { name: 'state', description: 'The client\'s state as JSON (optionally one dotted path: self.hp, quests, hotbar, inventory.items, dialogue, gossip, craft, discovery, hint...).', schema: obj({ path: str }), run: async (a) => JSON.stringify(await (await conn()).state(a.path || ''), null, 1) },
    { name: 'gui', description: 'What the interface shows: every visible widget with its text, tooltip, screen rectangle and whether it takes clicks (* = clickable). `filter` narrows by text; `layer` = hud | windows | modal | overlay (an open window lives in `modal`).', schema: obj({ filter: str, layer: str, all: { type: 'boolean' } }),
        run: async (a) => guiRows(await (await conn()).gui(Boolean(a.all)), { layer: a.layer || '', filter: a.filter || '' }) },
    { name: 'entities', description: 'Everything in sight (NPCs, monsters, players, loot, resource nodes) with world and screen coordinates, HP and quest indicators.', schema: obj({ filter: str }),
        run: async (a) => entityRows(await (await conn()).entities(), a.filter || '') },
    { name: 'click', description: 'Click the interface widget showing `text` (button, slot, tab...) or the screen point (x, y). `right` = right button. Left-click selects / presses; in the world RIGHT-click walks and acts.', schema: obj({ text: str, x: num, y: num, right: { type: 'boolean' }, index: num }),
        run: async (a) => { const c = await conn(); if (a.text) await c.clickText(a.text, { right: Boolean(a.right), index: a.index || 0 }); else await c.click(a.x, a.y, { right: Boolean(a.right) }); await sleep(300); return summary(); } },
    { name: 'tap_entity', description: 'Click a world entity by name (substring) or id. Default = left click (select an NPC / monster). `act: true` = right click: walk up and talk / attack / pick up / gather.', schema: obj({ name: str, act: { type: 'boolean' } }, ['name']),
        run: async (a) => { const e = await (await conn()).clickEntity(a.name, { right: Boolean(a.act) }); await sleep(400); return `clicked ${e.kind} ${e.name}#${e.id}\n${await summary()}`; } },
    { name: 'goto', description: 'Walk to a world point (x, y in world px, see `entities` / state.self) by right-clicking the ground in steps.', schema: obj({ x: num, y: num, near: num }, ['x', 'y']), run: async (a) => { await (await conn()).goto(a.x, a.y, { near: a.near || 40 }); return summary(); } },
    { name: 'key', description: 'Press a key: 1..9 (hotbar), KeyQ (use a potion), KeyI, Enter (chat), Escape (close windows), Space, KeyW/KeyA/KeyS/KeyD (with hold_ms in joystick mode).', schema: obj({ key: str, hold_ms: num }, ['key']), run: async (a) => { await (await conn()).key(a.key, { holdMs: a.hold_ms || 0 }); await sleep(250); return summary(); } },
    { name: 'type', description: 'Type text into the focused field (chat after Enter).', schema: obj({ text: str }, ['text']), run: async (a) => { await (await conn()).type(a.text); return 'typed'; } },
    { name: 'wait', description: 'Let the game run for `ms` milliseconds (a fight, a walk, a cast), then report.', schema: obj({ ms: num }, ['ms']), run: async (a) => { await sleep(Math.min(a.ms, 30000)); return summary(); } },
    { name: 'wait_for', description: 'Wait until a JS expression about the client is true (e.g. window.__game.state().self.level >= 2), up to timeout_ms.', schema: obj({ expr: str, timeout_ms: num }, ['expr']), run: async (a) => { await (await conn()).waitFor(a.expr, { timeout: a.timeout_ms || 10000 }); return summary(); } },
    { name: 'errors', description: 'The client\'s own error log (console errors, failed loads). Anything here is worth reporting.', schema: obj(), run: async () => JSON.stringify(await (await conn()).errors(), null, 1) },
    { name: 'net', description: 'The last n packets the client sent (->) and received (<-); `raw: true` = the raw WebSocket frames instead.', schema: obj({ n: num, raw: { type: 'boolean' } }),
        run: async (a) => { const c = await conn(); return netRows(a.raw ? c.rawFrames(a.n || 30) : await c.net(a.n || 30)); } },
    { name: 'eval', description: 'Evaluate a JS expression in the page (debugging; prefer the other tools).', schema: obj({ js: str }, ['js']), run: async (a) => JSON.stringify(await (await conn()).eval(a.js)) },
    { name: 'stop', description: 'Close the browser. Always call it when you are done.', schema: obj(), run: async () => { await closeBrowser(); return 'browser closed'; } },
];

function toolList() {
    return TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.schema }));
}

async function callTool(name, args) {
    const t = TOOLS.find((x) => x.name === name);
    if (!t) return { isError: true, content: [{ type: 'text', text: `unknown tool ${name}` }] };
    try {
        const r = await t.run(args || {});
        if (t.image) {
            const data = readFileSync(r.file).toString('base64');
            return { content: [{ type: 'image', data, mimeType: 'image/png' }, { type: 'text', text: r.text }] };
        }
        return { content: [{ type: 'text', text: String(r) }] };
    } catch (e) {
        return { isError: true, content: [{ type: 'text', text: `error: ${e.message}` }] };
    }
}

async function handle(msg) {
    const { id, method, params } = msg;
    switch (method) {
        case 'initialize':
            return { protocolVersion: (params && params.protocolVersion) || '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'webmmorpg-js-client', version: '1.0.0' } };
        case 'tools/list': return { tools: toolList() };
        case 'tools/call': return callTool(params.name, params.arguments);
        case 'ping': return {};
        default:
            if (id === undefined) return undefined; // a notification (notifications/initialized ...)
            throw Object.assign(new Error(`method not found: ${method}`), { code: -32601 });
    }
}

if (process.argv[1] && process.argv[1].endsWith('mcpServer.mjs')) {
    process.env.AGENT_ROUND = ROUND();
    outDir(ROUND());
    const rl = createInterface({ input: process.stdin });
    const send = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
    // The session ended: do not leave a browser burning CPU behind.
    rl.on('close', () => { closeBrowser().finally(() => process.exit(0)); });
    rl.on('line', async (line) => {
        if (!line.trim()) return;
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        try {
            const result = await handle(msg);
            if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, result });
        } catch (e) {
            if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, error: { code: e.code || -32603, message: e.message } });
        }
    });
}
