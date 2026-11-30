// Gui HUD demo: the in-canvas HUD (src/gui/hud) over an ANIMATED fake world, bound to a real GameState filled with fake data and fed through the same
// model calls the packet handlers make. Nothing is DOM except the canvas host: the "Demo" button (left, middle) opens a gui panel with buttons
// that change HP / MP / EXP / gold, start cooldowns, add buffs, pick a target, add quests, switch the scheme and show the banner / notices.
// Query: ?scheme=joystick|mouse  &guest=1  &target=1  &n=<sprites>  &fps=0 (hides the counter)  &slots=0 (hides the slot placeholders)  &open=1 (demo panel)
// Console: __demo.{hud, state, gui, actions, events}  (events = what the HUD emitted: openWindow / logout / switch_character / link_account / skills)
import { initPerf, perf } from '../src/perf/perf.js';
import { initLocale } from '../src/i18n/index.js';
import localeLoaders from '../src/i18n/loaders.js';
import { Camera } from '../src/world/camera.js';
import { createViewport } from '../src/ui/viewport.js';
import { GameState } from '../src/model/gameState.js';
import { NpcModel } from '../src/model/npcModel.js';
import { AutoMode } from '../src/model/controlSettings.js';
import { Status } from '../src/model/autopilotState.js';

initPerf();
perf.mark('bundle-parsed');
const q = new URLSearchParams(location.search);
const N = Math.min(300, Number(q.get('n') || 40));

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

// 17 hotbar skills: ids 1-10 take the keys 1-9,0; 11-17 have no key. "Slash" is a Combat swing and "Bite" a Monster skill (never an Auto-battle choice).
const SKILL_NAMES = ['Fireball', 'Whirlwind', 'Heal', 'Frost Nova', 'Shield Bash', 'Charge', 'Meteor', 'Rage', 'Blink', 'Poison Dart', 'Thunderclap', 'Earthquake', 'Slash', 'Bite', 'Mend', 'Summon Wolf', 'Cleave'];
const SKILLS = SKILL_NAMES.map((name, i) => ({
    templateId: i + 1,
    name,
    class: name === 'Slash' ? 'Combat' : name === 'Bite' ? 'Monster' : 'Skill',
    manaCost: i % 4 === 2 ? 0 : 10 + i * 3,
    cooldownMs: 2000 + (i % 5) * 2500,
    range: 100 + i * 20,
    radius: i === 6 || i === 11 ? 90 : 0,
    requiresTarget: i % 3 === 0,
    tooltipLines: [{ depth: 0, text: `Deals ${20 + i * 5} damage.` }, { depth: 1, text: 'Scales with level' }],
}));

async function main() {
    await initLocale({ win: window, loaders: localeLoaders, markMissing: true }); // the texts of the gui come from locales/ui.csv; ?lang=xx shows the pseudo-language
    const { createWorldRenderer, createDrawList, resetDrawList, Marker } = await import('../src/render/index.js');
    const gui = await import('../src/gui/index.js');
    const { createGui, Panel, Label, Button, Flow, theme } = gui;
    const { createHudGui } = await import('../src/gui/hud/index.js');
    const { palette } = theme;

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

    // ---- the fake world (as in demo/gui.js) ---------------------------------------------------------------------------------------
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
        ents.push({
            x: Math.cos(a) * r, y: Math.sin(a) * r, vx: Math.cos(d) * sp, vy: Math.sin(d) * sp,
            plate: { x: 0, y: 0, dy: -70, text: `Wolf ${i}`, style: { size: 11, color: 0xffffff, bold: true, stroke: 0x201408 }, hp: Math.random(), mp: -1, alpha: 1 },
            body: { frame: `char${i % 4}`, x: 0, y: 0, scale: 1, flip: false, tint: 0xffffff, alpha: 1 },
            shadow: { x: 0, y: 0, r: 16, alpha: 1 },
        });
    }
    const discs = [];
    for (let i = 0; i < 8; i++) discs.push({ kind: Marker.DISC, x: (Math.random() - 0.5) * 900, y: (Math.random() - 0.5) * 700, radius: 60, color: 0xdc2828, alpha: 0.28 });
    const dl = createDrawList();

    // ---- the model: a real GameState with fake data -------------------------------------------------------------------------------
    const clock = { now: () => Date.now() };
    const now = () => clock.now();
    const state = new GameState({ storage: null });
    state.isGuest = q.get('guest') === '1';
    state.beginSession(1);
    const self = state.selfPlayer;
    self.applySpawn({ name: 'Warlord', hp: 180, maxHp: 200, level: 12, pos: { x: 0, y: 0 } });
    self.setMana(60, 120);
    self.setExperience(12, 340, 1000);
    self.setGold(1250);
    state.hotbar.setCatalog(SKILLS);
    state.buffCatalog.setCatalog([
        { buffId: 'bless', name: 'Blessing', tooltipLines: [{ depth: 0, text: '+10% damage' }] },
        { buffId: 'regen', name: 'Regeneration', tooltipLines: [{ depth: 0, text: 'Restores health over time' }] },
        { buffId: 'frost_root', name: 'Frost Root', tooltipLines: [{ depth: 0, text: 'Cannot move' }] },
        { buffId: 'hazard_slow', name: 'Swamp', tooltipLines: [] },
    ]);
    state.controls.setScheme(q.get('scheme') === 'joystick' ? 'joystick' : 'mouse');
    state.quest.setLog({
        quests: [
            { questId: 1, name: 'Keltir Hunt', state: 'Active', progress: 1, target: 3, objectiveKind: 'Kill', objectiveTargetName: 'Keltir' },
            { questId: 3, name: 'Wood for the Smith', state: 'Active', progress: 4, target: 10, objectiveKind: 'Gather', objectiveTargetName: 'Wood Log' },
            { questId: 2, name: 'First Steps', state: 'Completed', progress: 1, target: 1 },
        ],
    });
    state.buffs.apply('bless', 1, now(), now() + 40000);
    state.buffs.apply('regen', 3, now(), now() + 15000);

    const events = [];
    const hud = createHudGui({ gui: ui, state, renderer, clock, query: Object.fromEntries(q) });
    for (const name of ['openWindow', 'logout', 'switch_character', 'link_account']) {
        hud.events.on(name, (...args) => { events.push([name, ...args]); ui.toast(`event: ${name} ${args.join(' ')}`, { kind: 'info' }); });
    }
    // A hotbar press, the way the hotbar controller answers it: cooldown and mana checks, then the cooldown anchor (ground skills arm first).
    let armed = null;
    hud.onSkill = (id, force) => {
        events.push(['skill', id, force]);
        const skill = state.hotbar.getSkill(id);
        if (!skill) return;
        const cd = state.hotbar.cooldownStart.get(id);
        if (cd && cd.castStart + cd.cooldownMs > now()) { state.hotbar.flash('Skill on cooldown'); return; }
        if (skill.radius > 0 && armed !== id) { armed = id; hud.setArmedSkill(id); return; }
        if (skill.radius > 0) { armed = null; hud.setArmedSkill(null); }
        if (skill.requiresTarget && !state.targeting.hasTarget()) { state.hotbar.flash('No target'); return; }
        if (skill.manaCost > self.mp) { state.hotbar.flash('Not enough mana'); return; }
        self.setMana(self.mp - skill.manaCost, self.maxMp);
        state.hotbar.startCooldown(id, now(), skill.cooldownMs);
    };
    hud.setActive(true);

    // ---- the debug panel (gui, not DOM) -----------------------------------------------------------------------------------------
    let buffN = 0;
    const BUFFS = [['bless', ''], ['regen', ''], ['frost_root', 'Root'], ['hazard_slow', 'Slow']];
    let targetOn = false;
    function setTarget(on) {
        targetOn = on;
        if (on) {
            if (!state.world.npcs.get(-5)) {
                const n = new NpcModel(-5, 'Old Keltir');
                Object.assign(n, { kind: 'Monster', hp: 60, maxHp: 80, level: 4, description: 'A mangy beast that lurks near the old mill.' });
                state.world.addNpc(n);
            }
            state.targeting.setTarget(-5, false, false);
        } else {
            state.targeting.clearTarget();
        }
    }
    const actions = {
        'HP -30': () => { self.hp = Math.max(1, self.hp - 30); self.emit('changed'); },
        'HP +30': () => { self.hp = Math.min(self.maxHp, self.hp + 30); self.emit('changed'); },
        'MP -20': () => self.setMana(Math.max(0, self.mp - 20), self.maxMp),
        'MP +20': () => self.setMana(Math.min(self.maxMp, self.mp + 20), self.maxMp),
        'EXP +150': () => self.setExperience(self.level, (self.exp + 150) % 1000, 1000),
        'Level up': () => { self.setExperience(self.level + 1, 0, 1000); self.emit('level_up'); },
        'Gold +500': () => self.setGold(self.gold + 500),
        Cooldowns: () => SKILLS.forEach((s, i) => state.hotbar.startCooldown(s.templateId, now() + i * 300, s.cooldownMs)),
        'Buff +': () => { const [id, st] = BUFFS[buffN++ % BUFFS.length]; state.buffs.apply(id, 1 + (buffN % 3), now(), now() + 8000 + buffN * 3000, st); },
        'Buffs clear': () => state.buffs.clear(),
        Target: () => setTarget(!targetOn),
        'Target HP': () => { const n = state.world.npcs.get(-5); if (n) { n.hp = Math.max(5, n.hp - 15); n.emit('changed'); } },
        'Target buff': () => state.world.buffsFor(-5).apply('frost_root', 1, now(), now() + 6000, 'Root'),
        'Quest +': () => { const l = state.quest.log.slice(); l.push({ questId: 10 + l.length, name: `Quest ${l.length + 1}`, state: 'Active', progress: 0, target: 5, objectiveKind: 'Kill', objectiveTargetName: 'Wolf' }); state.quest.setLog({ quests: l }); },
        'Quests -': () => state.quest.setLog({ quests: state.quest.log.slice(0, 1) }),
        Scheme: () => state.controls.setScheme(state.controls.isJoystick() ? 'mouse' : 'joystick'),
        'Auto mode': () => state.controls.setAutoMode((state.controls.autoMode + 1) % 3),
        'Auto skills': () => state.controls.setAutoSkills(state.controls.autoSkills.length ? [] : [1, 3, 7]),
        Autopilot: () => state.autopilot.setStatus(state.controls.autoMode || AutoMode.BATTLE, state.autopilot.status === Status.FIGHTING ? Status.SEEKING : Status.FIGHTING),
        Guest: () => { state.isGuest = !state.isGuest; state.emit('self_player_changed', state.selfPlayer); },
        Banner: () => (hud.banner.isShown() ? hud.banner.hide() : hud.banner.show()),
        Notice: () => hud.showNotice('Entering the Old Mill...'),
        'No notice': () => hud.showNotice(''),
        Flash: () => state.hotbar.flash('Not enough mana'),
        Toast: () => ui.toast('Inventory is full'),
        'HUD off 1s': () => { hud.setActive(false); setTimeout(() => hud.setActive(true), 1000); },
    };
    const panel = new Panel({ style: 'window', w: 330, h: 120, blocks: true, visible: false, anchor: 'center' });
    const flow = new Flow({ dir: 'row', gap: 4, wrap: true, w: 310, x: 10, y: 10 });
    for (const [label, fn] of Object.entries(actions)) {
        flow.add(new Button({ text: label, textStyle: theme.textStyle({ size: 12, color: palette.textHud }), onTap: fn }));
    }
    panel.add(flow);
    // The panel is as high as its buttons (the flow wraps); measured after the flow, bottom-up.
    panel.onMeasure = () => { const h = flow.h + 20; if (h !== panel.h) { panel.h = h; panel.onResize(); } };
    ui.layers.windows.add(panel);
    const demoBtn = new Button({ text: 'Demo', kind: 'primary', anchor: 'left', to: 'safe', dx: 4, onTap: () => { panel.visible = !panel.visible; } });
    ui.layers.windows.add(demoBtn);
    if (q.get('open') === '1') panel.visible = true;

    // The slot placeholders: outlines where the integration step mounts the chat, the stick and the controls.
    if (q.get('slots') !== '0') {
        for (const [key, text] of [['chat', 'chat slot'], ['stick', 'stick slot']]) {
            const ph = new Panel({ style: 'log', anchor: 'fill' });
            ph.add(new Label({ text, size: 11, color: palette.textFaint, x: 4, y: 2 }));
            hud.slots[key].add(ph);
        }
    }

    if (q.get('target') === '1') setTarget(true);
    window.__demo = { hud, state, gui: ui, renderer, events, actions, SKILLS, setTarget };

    // Pass-through proof: a tap in the world (not taken by the gui) moves the camera focus.
    stage.addEventListener('pointerdown', (e) => {
        camera.follow(camera.x + (e.clientX - renderer.width / 2) * 0.2, camera.y + (e.clientY - renderer.height / 2) * 0.2);
        events.push(['world-tap']);
    });

    let last = performance.now();
    function frame(t) {
        requestAnimationFrame(frame);
        const dtMs = Math.min(100, t - last);
        last = t;
        step(t, dtMs / 1000);
        ui.update(dtMs);
        renderer.render(dl);
    }
    function step(t, dt) {
        const s = t / 1000;
        camera.update(dt);
        resetDrawList(dl);
        camera.writeTo(dl.camera);
        for (let i = 0; i < discs.length; i++) { discs[i].radius = 60 + 12 * Math.sin(s * 3 + i); dl.markers.push(discs[i]); }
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
    }
    requestAnimationFrame(frame);
}

main().catch((e) => { console.error(e); });
