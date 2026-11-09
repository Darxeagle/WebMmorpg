// The agent / test hook: `window.__game`, installed only when the page URL has `?test=1` (boot.js loads this file with a dynamic import, so a
// normal start never fetches it). It is what tools/agent/ drives: read the client's state as JSON, list what the in-canvas gui shows (text +
// screen rectangles, because there is no DOM to query), find entities in screen coordinates, read the error log. It never changes game state
// by itself; the agent acts through real pointer / key events (tools/agent/agent.mjs), like a player.
//
//   __game.mode()               'boot' | 'login' | 'lobby' | 'game'  (the App's screen state machine)
//   __game.state()              snapshot of the running game: self, target, hotbar, inventory, quests, dialogue windows, chat tail, nearby entities...
//   __game.gui({all})           the visible gui widgets that show text or take pointers: [{path, layer ('hud' | 'windows' | 'modal' | 'overlay'), name, text, tip, interactive, x, y, w, h, cx, cy}] (CSS px)
//   __game.find(query)          gui widgets whose text / tooltip name / widget name contains `query` (case-insensitive), interactive ones first
//   __game.entities()           everything in the world with its SCREEN position (CSS px): [{kind, id, name, x, y, sx, sy, hp, maxHp, ...}]
//   __game.toScreen(x, y)       world px -> CSS px;  __game.toWorld(sx, sy)
//   __game.walk(x, y)           the same as a right click on that world point (the server paths the whole way; a point off screen works)
//   __game.errors()             the error log ring (perf/errorLog.js): [{level, text, count}]
//   __game.net(n)               the last n packets, both ways: [{dir: '->'|'<-', type, payload (short)}] (Ping / Pong left out)
//   __game.slices               register more state slices: `__game.slices.foo = () => ({...})` (merged into state()); `hint` is one:
//                               { text: the onboarding hint on screen or null, id, seen: ids already shown, enabled }

import { getEntries as errorEntries } from './errorLog.js';

const MAX_DEPTH = 5;
const MAX_ITEMS = 60;

/** JSON-safe copy: Maps and Sets become arrays / objects, functions vanish, depth and list length are capped. */
export function plain(v, depth = 0) {
    if (v === null || v === undefined) return v === undefined ? null : v;
    const t = typeof v;
    if (t === 'number') return Number.isFinite(v) ? v : null;
    if (t === 'string' || t === 'boolean') return v;
    if (t === 'function' || t === 'symbol') return undefined;
    if (depth >= MAX_DEPTH) return '[deep]';
    if (v instanceof Map) return plain(Object.fromEntries(v), depth);
    if (v instanceof Set) return plain([...v], depth);
    if (Array.isArray(v)) return v.slice(0, MAX_ITEMS).map((x) => plain(x, depth + 1));
    if (t === 'object') {
        const out = {};
        for (const k of Object.keys(v)) {
            if (k.startsWith('_')) continue;
            const p = plain(v[k], depth + 1);
            if (p !== undefined) out[k] = p;
        }
        return out;
    }
    return undefined;
}

function safe(fn, fallback = null) {
    try { return fn(); } catch (e) { return fallback === null ? { error: String(e && e.message || e) } : fallback; }
}

/** Effective visibility of a widget: itself and every ancestor visible with some alpha. */
function shown(w) {
    for (let p = w; p; p = p.parent) if (!p.visible || p.alpha <= 0.01) return false;
    return true;
}

/** Text a widget shows: Label.text, a Button's label, a Toast's text. */
function textOf(w) {
    if (typeof w.text === 'string' && w.text !== '') return w.text;
    if (w.label && typeof w.label.text === 'string') return w.label.text;
    return '';
}

function tipOf(w) {
    if (typeof w.tooltip !== 'function') return '';
    const t = safe(() => w.tooltip(), '');
    if (!t || typeof t !== 'object') return '';
    return [t.name, t.meta, ...(Array.isArray(t.lines) ? t.lines.map((l) => (typeof l === 'string' ? l : l && l.text)) : [])].filter(Boolean).join(' | ');
}

export function installAgentHook(win = window) {
    const slices = {};
    const app = () => win.__app || null;
    const gameOf = () => { const a = app(); return a && a.game ? a.game : null; };
    const worldOf = () => { const a = app(); return a && a._world ? a._world : null; };
    const stateOf = () => { const g = gameOf(); return g ? g.state : null; };
    const scale = () => { const w = worldOf(); const gg = w && w.gui; return gg ? gg.gui.uiScale : 1; };

    // The onboarding hint (model/hintStore.js): what the player reads in the hint row right now, and which hints were already used up.
    slices.hint = () => {
        const st = stateOf();
        if (!st || !st.hints) return null;
        return { text: st.hints.showingText() || null, id: st.hints.showing() || null, seen: st.hints.seenIds(), enabled: st.hints.enabled };
    };

    function guiList({ all = false } = {}) {
        const w = worldOf();
        const gg = w && w.gui;
        if (!gg) return [];
        const sc = scale();
        const out = [];
        const walk = (node, ax, ay, path, inter) => {
            if (!node.visible || node.alpha <= 0.01) return;
            const x = ax + node.x;
            const y = ay + node.y;
            const here = path ? `${path}/${node.name}` : node.name;
            const hasInter = inter || Boolean(node.interactive);
            const text = textOf(node);
            const tip = tipOf(node);
            if (all || text || tip || (node.interactive && node.w > 0 && node.h > 0)) {
                out.push({
                    path: here, layer: here.split('/')[1] || '', name: node.name, text, tip, interactive: hasInter,
                    x: Math.round(x * sc), y: Math.round(y * sc), w: Math.round(node.w * sc), h: Math.round(node.h * sc),
                    cx: Math.round((x + node.w / 2) * sc), cy: Math.round((y + node.h / 2) * sc),
                });
            }
            for (const c of node.children) walk(c, x, y, here, hasInter);
        };
        walk(gg.gui.root, 0, 0, '', false);
        return out;
    }

    function find(query) {
        const q = String(query).toLowerCase();
        const hits = guiList().filter((n) => n.text.toLowerCase().includes(q) || n.tip.toLowerCase().includes(q) || n.name.toLowerCase() === q);
        // The most specific rectangle first (a label inside a button beats the window that contains the words), interactive before decor.
        return hits.sort((a, b) => Number(b.interactive) - Number(a.interactive) || a.w * a.h - b.w * b.h);
    }

    function entities() {
        const w = worldOf();
        const st = stateOf();
        const reg = w && w.registry;
        const cam = w && w.camera && w.camera.view;
        if (!reg || !cam || !st) return [];
        const rect = (w.renderer && w.renderer.canvas && w.renderer.canvas.getBoundingClientRect && w.renderer.canvas.getBoundingClientRect()) || { left: 0, top: 0 };
        const p = { x: 0, y: 0 };
        const out = [];
        const add = (kind, v) => {
            const m = v.model;
            if (!m) return;
            const pos = v.drawn !== false && v.x !== undefined ? { x: v.x, y: v.y } : m.pos;
            cam.toScreen(pos.x, pos.y, p);
            out.push({
                kind, id: m.id, name: m.name || '', x: Math.round(pos.x), y: Math.round(pos.y),
                sx: Math.round(p.x + rect.left), sy: Math.round(p.y + rect.top - (v.pickH || 0) / 2 * cam.s), // pick centre: the body, not the feet
                hp: m.hp, maxHp: m.maxHp, level: m.level, indicator: m.questIndicator || undefined, self: v.isSelf || undefined,
                monster: typeof m.isMonster === 'function' ? m.isMonster() : undefined,
            });
        };
        for (const v of reg.npcs) add('npc', v);
        for (const v of reg.players) add('player', v);
        for (const v of reg.items) add('item', v);
        for (const v of reg.nodes) add('node', v);
        return out;
    }

    function snapshot() {
        const st = stateOf();
        const a = app();
        const base = { mode: a ? a.mode : 'none', mapId: st ? st.currentMapId : '' };
        if (!st || !st.selfPlayer) return base;
        const me = st.selfPlayer;
        const w = worldOf();
        const tg = st.targeting;
        const target = tg.targetId != null ? st.world.npcs.get(tg.targetId) || st.world.otherPlayers.get(tg.targetId) : null;
        const s = {
            ...base,
            self: safe(() => ({
                id: me.id, name: me.name, level: me.level, hp: me.hp, maxHp: me.maxHp, mp: me.mp, maxMp: me.maxMp, exp: me.exp, expToNext: me.expToNext,
                maxLevel: me.maxLevel, gold: me.gold, x: Math.round(me.pos.x), y: Math.round(me.pos.y), moving: me.isMoving, flagged: me.isFlagged,
            })),
            target: target ? { id: target.id, name: target.name, hp: target.hp, maxHp: target.maxHp, attacking: tg.attackTargetId === target.id } : null,
            interact: tg.hasInteract() ? { kind: tg.interactKind, id: tg.interactId } : null,
            hotbar: safe(() => st.hotbar.displayedSkills().map((sk) => ({ id: sk.templateId ?? sk.id, name: sk.name, locked: st.hotbar.lockedLevel(sk.templateId ?? sk.id) || undefined }))),
            learned: safe(() => plain(st.hotbar.learned)),
            buffs: safe(() => plain(st.buffs.list())),
            inventory: safe(() => ({ items: plain(st.inventory.items), stats: plain(st.inventory.stats) })),
            quests: safe(() => plain(st.quest.log)),
            autoOffers: safe(() => plain(st.quest.autoOffers)),
            dialogue: st.quest.hasDialogue() ? plain({ npcId: st.quest.npcId, npcName: st.quest.npcName, offerable: st.quest.offerable, active: st.quest.active }) : null,
            gossip: st.gossip.npcId != null ? plain({ npcId: st.gossip.npcId, npcName: st.gossip.npcName, greeting: st.gossip.greetingText, options: st.gossip.options }) : null,
            shop: st.shop.hasMerchant() ? plain({ merchantId: st.shop.merchantId, npcName: st.shop.npcName, gold: st.shop.gold, items: st.shop.items }) : null,
            craft: safe(() => (st.craft.hasNpc() ? plain({ npcId: st.craft.npcId, npcName: st.craft.npcName, recipes: st.craft.recipes }) : null)),
            discovery: safe(() => plain({ total: st.discovery.total, discovered: st.discovery.discovered, entries: st.discovery.discoveries })),
            achievements: safe(() => plain(st.discovery.achievements)),
            itemCooldowns: safe(() => {
                const now = a && a.session && a.session.clock ? a.session.clock.now() : 0;
                return plain([...st.inventory.itemCooldowns].map(([group, cd]) => ({ group, ms: cd.ms, remainingMs: Math.max(0, cd.start + cd.ms - now) })));
            }),
            chat: safe(() => plain(st.chat.messages.slice(-12))),
            autopilot: safe(() => plain(st.autopilot)),
            windows: guiList().filter((n) => /Window|Dialog|Modal/i.test(n.name) && n.w > 40).map((n) => n.name),
            toasts: guiList().filter((n) => /toast|notice/i.test(n.path) && n.text).map((n) => n.text),
            counts: w && w.registry ? { npcs: w.registry.npcs.length, players: w.registry.players.length, items: w.registry.items.length, nodes: w.registry.nodes.length } : null,
        };
        for (const [k, fn] of Object.entries(slices)) s[k] = safe(fn);
        return s;
    }

    // Packet log (what the player's client sent and got), capped: `-> MoveStart {...}`, `<- QuestLog {...}`.
    const netLog = [];
    const note = (dir, msg) => {
        if (!msg || msg.type === 'Ping' || msg.type === 'Pong') return;
        netLog.push({ dir, type: msg.type, payload: msg.type === 'Auth' ? '[hidden]' : JSON.stringify(msg.payload === undefined ? null : msg.payload).slice(0, 240) });
        if (netLog.length > 200) netLog.shift();
    };
    const sess = app() && app().session;
    if (sess && sess.net && sess.router) {
        const send = sess.net.send.bind(sess.net);
        sess.net.send = (obj) => { note('->', obj); return send(obj); };
        const dispatch = sess.router.dispatch.bind(sess.router);
        sess.router.dispatch = (msg) => { note('<-', msg); return dispatch(msg); };
    }

    win.__game = {
        slices,
        mode: () => (app() ? app().mode : 'none'),
        state: snapshot,
        gui: guiList,
        find,
        entities,
        toScreen: (x, y) => { const w = worldOf(); const o = { x: 0, y: 0 }; if (w) w.camera.view.toScreen(x, y, o); return o; },
        toWorld: (sx, sy) => { const w = worldOf(); const o = { x: 0, y: 0 }; if (w) w.camera.view.toWorld(sx, sy, o); return o; },
        walk: (x, y) => { const g = gameOf(); if (!g || !g.controllers || !g.controllers.click) return false; g.controllers.click.handleClickOn('right', null, { x, y }); return true; },
        errors: () => safe(() => plain(errorEntries()), []),
        net: (n = 30) => netLog.slice(-n),
    };
    return win.__game;
}
