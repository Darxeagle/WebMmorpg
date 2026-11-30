// Gui windows demo: the in-canvas windows (inventory, merchant, gossip, quest dialogue, quest log, settings, confirm) over an
// ANIMATED fake world, driven by a real GameState filled with fake data (the same data as demo/windows.js). The buttons at the bottom are gui
// Buttons too (no DOM above the canvas). Every command a window sends is recorded in __demo.commands.log and shown as a toast.
// Query: ?open=inventory|shop|gossip|quest|questActive|quests|settings &many=1 (a long bag) &n=<sprites> &scale=<render resolution>.
import { initPerf, perf } from '../src/perf/perf.js';
import { initLocale } from '../src/i18n/index.js';
import localeLoaders from '../src/i18n/loaders.js';
import { Camera } from '../src/world/camera.js';
import { createViewport } from '../src/ui/viewport.js';
import { Emitter } from '../src/core/emitter.js';
import { GameState } from '../src/model/gameState.js';

initPerf();
perf.mark('bundle-parsed');
const q = new URLSearchParams(location.search);
const N = Math.min(500, Number(q.get('n') || 40));

function fail(msg) {
    const d = document.createElement('div');
    d.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;color:#fff;font:16px system-ui;background:#400';
    d.textContent = msg;
    document.body.appendChild(d);
}

function makeSpriteCanvas(color) {
    const c = document.createElement('canvas');
    c.width = 40;
    c.height = 64;
    const x = c.getContext('2d');
    x.fillStyle = color;
    x.strokeStyle = '#1a1208';
    x.lineWidth = 2;
    x.beginPath();
    x.moveTo(8, 60); x.lineTo(14, 26); x.lineTo(26, 26); x.lineTo(32, 60); x.closePath();
    x.fill(); x.stroke();
    x.fillStyle = '#e8c9a0';
    x.beginPath(); x.arc(20, 17, 11, 0, Math.PI * 2); x.fill(); x.stroke();
    return c;
}

/** A fake quest scene: a sky-to-field gradient with a sun, 640 x 360. */
function makeSceneCanvas() {
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 360;
    const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 0, 360);
    g.addColorStop(0, '#6aa6d8');
    g.addColorStop(0.6, '#d9c98a');
    g.addColorStop(1, '#5b7a3a');
    x.fillStyle = g;
    x.fillRect(0, 0, 640, 360);
    x.fillStyle = '#fff2a8';
    x.beginPath(); x.arc(500, 90, 40, 0, Math.PI * 2); x.fill();
    x.fillStyle = '#3a2a1a';
    for (let i = 0; i < 6; i++) { x.beginPath(); x.ellipse(80 + i * 90, 280 + (i % 2) * 20, 28, 14, 0, 0, Math.PI * 2); x.fill(); }
    return c;
}

async function main() {
    await initLocale({ win: window, loaders: localeLoaders, markMissing: true }); // the texts of the gui come from locales/ui.csv; ?lang=xx shows the pseudo-language
    const { createWorldRenderer, createDrawList, resetDrawList } = await import('../src/render/index.js');
    const { createGui, Button, Flow, Label, theme } = await import('../src/gui/index.js');
    const { mountWindowsGui } = await import('../src/gui/windows/index.js');
    const { discoveryToast, achievementToast } = await import('../src/logic/discoveryText.js');

    const stage = document.getElementById('stage');
    let renderer;
    try {
        renderer = await createWorldRenderer({ parent: stage, countDraws: perf.enabled, fixedScale: Number(q.get('scale')) || 0 });
    } catch (e) {
        fail(e.message === 'WEBGL_UNAVAILABLE' ? 'WebGL is not available on this device.' : String(e));
        throw e;
    }
    const viewport = createViewport();
    const ui = createGui({ renderer, viewport });

    // ---- the fake world --------------------------------------------------------------------------------------------------------------
    ['#b03030', '#3050b0', '#308040', '#a07020'].forEach((c, i) => renderer.registerTexture(`char${i}`, makeSpriteCanvas(c), { pivotX: 20, pivotY: 62 }));
    const camera = new Camera({ phone: false, width: renderer.width, height: renderer.height });
    camera.setUiScale(viewport.current().scale);
    viewport.subscribe((vp) => camera.setUiScale(vp.scale));
    renderer.on('resize', (w, h) => camera.resize(w, h));
    camera.follow(0, 0);
    const ents = [];
    for (let i = 0; i < N; i++) {
        const a = Math.random() * Math.PI * 2;
        const r = Math.sqrt(Math.random()) * 500;
        const d = Math.random() * Math.PI * 2;
        const sp = 20 + Math.random() * 40;
        ents.push({ x: Math.cos(a) * r, y: Math.sin(a) * r, vx: Math.cos(d) * sp, vy: Math.sin(d) * sp, plate: { x: 0, y: 0, dy: -70, text: `Wolf ${i}`, style: { size: 11, color: 0xffffff, bold: true, stroke: 0x201408 }, hp: Math.random(), mp: -1, alpha: 1 }, body: { frame: `char${i % 4}`, x: 0, y: 0, scale: 1, flip: false, tint: 0xffffff, alpha: 1 }, shadow: { x: 0, y: 0, r: 16, alpha: 1 } });
    }
    const dl = createDrawList();

    // ---- the game state with fake data ------------------------------------------------------------------------------------------------
    const log = [];
    const commands = new Proxy({}, {
        get: (_t, name) => (name === 'log' ? log : (...args) => {
            log.push([String(name), ...args]);
            console.log('command', name, ...args);
            ui.toast(`${String(name)}(${args.join(', ')})`, { kind: 'info' });
            return true;
        }),
    });
    const state = new GameState({ storage: null });
    state.beginSession(1);
    state.selfPlayer.name = 'Demo';
    state.selfPlayer.level = 4;
    state.selfPlayer.setGold(120);

    state.hotbar.setCatalog([
        { templateId: 1, name: 'Fireball', class: 'Skill', manaCost: 20, cooldownMs: 3000, range: 400, requiresTarget: true, tooltipLines: [] },
        { templateId: 2, name: 'Auto swing', class: 'Combat', manaCost: 0, cooldownMs: 1000, range: 60, tooltipLines: [] },
        { templateId: 3, name: 'Bite', class: 'Monster', manaCost: 0, cooldownMs: 2000, range: 60, tooltipLines: [] },
        { templateId: 4, name: 'Heal', class: 'Skill', manaCost: 15, cooldownMs: 8000, range: 0, tooltipLines: [] },
        { templateId: 5, name: 'Whirlwind', class: 'Skill', manaCost: 30, cooldownMs: 12000, range: 80, tooltipLines: [] },
    ]);
    const mk = (objectId, templateId, name, over = {}) => ({ objectId, templateId, name, description: '', stackable: false, equipSlot: '', count: 1, slot: '', price: 0, itemStats: {}, ...over });
    const bag = [
        mk(11, 1, 'Health Potion', { stackable: true, count: 3, price: 20, description: 'Restores 50 health.', use: { healHp: 50, healPct: 0, cooldownMs: 15000, cooldownGroup: 'potion' } }),
        mk(12, 2, 'Short Sword', { equipSlot: 'Weapon', price: 10, itemStats: { attackDamage: 5, attackSpeed: 0.1 }, description: 'A plain blade.' }),
        mk(13, 3, 'Leather Armor', { equipSlot: 'Armor', slot: 'Armor', price: 30, itemStats: { armor: 4, health: 20 } }),
        mk(14, 14, 'Wood Log', { stackable: true, count: 12, price: 2 }),
        mk(15, 15, 'Iron Ore', { stackable: true, count: 5, price: 6 }),
        mk(16, 4, 'Rusty Dagger', { equipSlot: 'Weapon', price: 1, itemStats: { attackDamage: 2 } }),
        mk(17, 17, 'Moldy Recipe Book', { description: 'Smells like old cellars.' }),
        mk(18, 25, 'Blessed Lantern Oil with a very long name', { stackable: true, count: 2 }),
    ];
    if (q.get('many')) for (let i = 0; i < 24; i++) bag.push(mk(100 + i, 14 + (i % 10), `Item ${i + 1}`, { stackable: true, count: i + 1, price: i }));
    state.inventory.setAll(bag, { armor: 4, health: 20 });
    state.quest.setLog({ quests: [
        { questId: 1, name: 'Keltir Hunt', state: 'Active', progress: 1, target: 3, objectiveKind: 'Kill', objectiveTargetName: 'Keltir', description: 'Thin out the keltir pack to the east of the village.' },
        { questId: 2, name: 'First Steps', state: 'Completed', progress: 1, target: 1, description: 'Talk to the elder.' },
        { questId: 3, name: 'Wood for the Smith', state: 'Active', progress: 4, target: 10, objectiveKind: 'Gather', objectiveTargetName: 'Wood Log', description: 'Bring logs to Brom.' },
        { questId: 6, name: 'Wolf Bounty', state: 'Active', repeatable: true, progress: 2, target: 5, objectiveKind: 'Kill', objectiveTargetName: 'Wolf', description: 'The board wants more pelts.' },
        { questId: 7, name: 'Rat Bounty', state: 'Completed', repeatable: true, timesCompleted: 3, progress: 5, target: 5, objectiveKind: 'Kill', objectiveTargetName: 'Rat', description: 'Cellar rats, again.' },
    ] });
    state.discovery.setDiscoveryLog({ total: 4, discovered: 2, entries: [
        { id: 1, name: 'Hearthfield Square', xp: 25, discovered: true },
        { id: 2, name: 'Old Mill', xp: 25, discovered: true },
        { id: 3, name: 'Wolf Den', xp: 60, discovered: false },
        { id: 4, name: 'Hollow Oak', xp: 40, discovered: false },
    ] });
    state.discovery.setAchievementLog({ entries: [
        { id: 1, name: 'First Blood', description: 'Win your first fight.', unlocked: true, title: 'Newcomer' },
        { id: 2, name: 'Pathfinder', description: 'Discover every place in Hearthfield.', unlocked: false, title: 'Pathfinder' },
        { id: 3, name: 'Penny Pincher', description: 'Hold 1000 gold at once.', unlocked: false },
    ] });

    // ---- the windows -----------------------------------------------------------------------------------------------------------------
    const hudEvents = new Emitter();
    const windows = mountWindowsGui({
        gui: ui, state, commands, hudEvents, session: { config: { staticBase: '' } },
        loadImage: () => new Promise((resolve) => setTimeout(() => resolve(makeSceneCanvas()), 400)),
    });

    const openers = {
        inventory: () => hudEvents.emit('openWindow', 'inventory'),
        quests: () => hudEvents.emit('openWindow', 'quests'),
        settings: () => hudEvents.emit('openWindow', 'settings'),
        journal: () => hudEvents.emit('openWindow', 'journal'),
        craft: () => state.craft.setData({ npcId: -4, npcName: 'Smith Brom', recipes: [
            { recipeId: 1, name: 'Iron Sword', resultTemplateId: 20, resultItemName: 'Iron Sword', minLevel: 1, meetsLevel: true, canCraft: true,
                ingredients: [{ templateId: 15, name: 'Iron Ore', need: 3, have: 5 }, { templateId: 14, name: 'Wood Log', need: 1, have: 12 }] },
            { recipeId: 2, name: 'Iron Helm', resultTemplateId: 21, resultItemName: 'Iron Helm', minLevel: 3, meetsLevel: true, canCraft: false,
                ingredients: [{ templateId: 15, name: 'Iron Ore', need: 8, have: 5 }] },
            { recipeId: 3, name: 'Steel Plate', resultTemplateId: 22, resultItemName: 'Steel Plate', minLevel: 9, meetsLevel: false, canCraft: false,
                ingredients: [{ templateId: 16, name: 'Steel Bar', need: 4, have: 0 }] }] }),
        cooldown: () => { state.inventory.noteUsed('Health Potion', 'potion', 90000, Date.now()); hudEvents.emit('openWindow', 'inventory'); },
        toasts: () => {
            // The HUD (not mounted in this demo) turns the model events into these toasts; here they are shown directly.
            ui.toast(discoveryToast({ name: 'Wolf Den', xp: 60 }), { kind: 'info', ms: 60000 });
            ui.toast(achievementToast({ name: 'Pathfinder', title: 'Pathfinder' }), { kind: 'info', ms: 60000 });
            ui.toast('Third line', { kind: 'info', ms: 60000 });
        },
        shop: () => state.shop.setData({ merchantId: -3, npcName: 'Brom the Smith', npcDescription: 'A weathered trader with a fine selection of wares.', gold: 120,
            items: [{ templateId: 1, name: 'Health Potion', price: 25 }, { templateId: 2, name: 'Short Sword', price: 100 }, { templateId: 3, name: 'Leather Armor', price: 180 }] }),
        gossip: () => state.gossip.setData({ npcId: -3, npcName: 'Elder Maren', greetingText: 'Well met, traveler. What brings you to the village?', options: [
            { kind: 'Quest', name: 'Keltir Hunt', questId: 4, indicator: 'GoldExclamation' },
            { kind: 'Quest', name: 'Old Debts', questId: 5, indicator: 'GrayQuestion' },
            { kind: 'Merchant', name: 'Browse wares' }] }),
        quest: () => state.quest.setDialogue({ npcId: -3, npcName: 'Elder Maren', offerable: [{ questId: 4, name: 'Keltir Hunt', description: 'Thin out the keltir pack to the east of the village.',
            text: 'The keltir came down from the ridge at dusk, and they have not stopped since.', minLevel: 3, meetsLevel: true, objectiveKind: 'Kill', objectiveTargetName: 'Keltir',
            rewardGold: 20, rewardExp: 50, rewardItemName: 'Keltir Pelt', rewardItemCount: 2, imageLink: '/art-cache/demo-scene.png' }], active: [] }),
        questActive: () => state.quest.setDialogue({ npcId: -3, npcName: 'Elder Maren', offerable: [], active: [{ questId: 4, name: 'Keltir Hunt', description: 'Keep at it.',
            objectiveKind: 'Kill', objectiveTargetName: 'Keltir', progress: 2, target: 3, readyToTurnIn: false, rewardGold: 20 }] }),
    };
    window.__demo = { renderer, gui: ui, state, commands, windows, openers, hudEvents };

    // The open buttons: a wrapping row at the bottom of the hud layer.
    const bar = new Flow({ dir: 'row', gap: 4, wrap: true, justify: 'center', w: 520, anchor: 'bottom', to: 'safe', dy: 6 });
    for (const [name, fn] of Object.entries(openers)) bar.add(new Button({ text: name, onTap: fn }));
    bar.setSize(520, 0);
    ui.layers.hud.add(bar);

    const fpsLbl = new Label({ text: '-- fps', size: 11, color: theme.palette.text, anchor: 'top', to: 'safe', dy: 2 });
    ui.layers.overlay.add(fpsLbl);
    setInterval(() => { fpsLbl.setText(`${Math.round(renderer.stats().fps)} fps  x${renderer.resolution}  ui ${ui.uiScale.toFixed(2)}`); }, 500);

    let last = performance.now();
    function frame(now) {
        requestAnimationFrame(frame);
        const dtMs = Math.min(100, now - last);
        last = now;
        const dt = dtMs / 1000;
        camera.update(dt);
        resetDrawList(dl);
        camera.writeTo(dl.camera);
        for (let i = 0; i < ents.length; i++) {
            const e = ents[i];
            e.x += e.vx * dt; e.y += e.vy * dt;
            if (Math.hypot(e.x, e.y) > 600) { e.vx = -e.vx; e.vy = -e.vy; }
            e.shadow.x = e.x; e.shadow.y = e.y;
            e.body.x = e.x; e.body.y = e.y; e.body.flip = e.vx < 0;
            e.plate.x = e.x; e.plate.y = e.y;
            dl.shadows.push(e.shadow);
            dl.bodies.push(e.body);
            if (i < 20) dl.plates.push(e.plate);
        }
        ui.update(dtMs);
        renderer.render(dl);
    }
    requestAnimationFrame(frame);
    const first = q.get('open');
    if (first && openers[first]) openers[first]();
}

main().catch((e) => { console.error(e); });
