// Gui gallery: every toolkit widget over an ANIMATED fake world (the exact configuration that fails with DOM in Telegram's Android WebView:
// a continuously repainted canvas with an interface above it). Query: ?perf=1 (overlay), &n=<sprites>, &scale=<render resolution>.
// Controls: tap the slots (they start a 3 s cooldown), "Modal" opens a dialog, "Toast" shows a message, the list scrolls by drag / wheel,
// the status buttons light up, tapping the world moves the focus (proves pass-through), the number keys 1-8 press slots.
import { initPerf, perf } from '../src/perf/perf.js';
import { initLocale } from '../src/i18n/index.js';
import localeLoaders from '../src/i18n/loaders.js';
import { Camera } from '../src/world/camera.js';
import { createViewport } from '../src/ui/viewport.js';

initPerf();
perf.mark('bundle-parsed');
const q = new URLSearchParams(location.search);
const N = Math.min(500, Number(q.get('n') || 60));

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

async function main() {
    await initLocale({ win: window, loaders: localeLoaders, markMissing: true }); // the texts of the gui come from locales/ui.csv; ?lang=xx shows the pseudo-language
    const { createWorldRenderer, createDrawList, resetDrawList, Marker } = await import('../src/render/index.js');
    const gui = await import('../src/gui/index.js');
    const { createGui, Panel, Label, Icon, Bar, Button, Slot, ScrollView, Flow, Widget, theme } = gui;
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
    window.__demo = { renderer, gui: ui, gallery: gui };

    // ---- the fake world: wandering sprites, pulsing discs, plates ------------------------------------------------------------------------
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
        ents.push({ x: Math.cos(a) * r, y: Math.sin(a) * r, vx: Math.cos(d) * sp, vy: Math.sin(d) * sp, v: i % 4, plate: { x: 0, y: 0, dy: -70, text: `Wolf ${i}`, style: { size: 11, color: 0xffffff, bold: true, stroke: 0x201408 }, hp: Math.random(), mp: -1, alpha: 1 }, body: { frame: `char${i % 4}`, x: 0, y: 0, scale: 1, flip: false, tint: 0xffffff, alpha: 1 }, shadow: { x: 0, y: 0, r: 16, alpha: 1 } });
    }
    const discs = [];
    for (let i = 0; i < 10; i++) discs.push({ kind: Marker.DISC, x: (Math.random() - 0.5) * 900, y: (Math.random() - 0.5) * 700, radius: 60, color: 0xdc2828, alpha: 0.28 });
    const dl = createDrawList();

    // ---- the gallery ---------------------------------------------------------------------------------------------------------------------
    const hudLayer = ui.layers.hud;
    const windows = ui.layers.windows;

    // Top-left: status block (Panel + Labels + Bars).
    const status = new Panel({ style: 'hud', w: 190, h: 74, anchor: 'top-left', to: 'safe', dx: 12, dy: 12 });
    const nameLbl = new Label({ text: 'Warlord', size: 13, color: palette.textStrong, bold: true, x: 7, y: 5, w: 110 });
    const lvlLbl = new Label({ text: 'Lvl 12', size: 13, color: palette.goldHot, bold: true });
    const hp = new Bar({ kind: 'hp', w: 176, h: 14, x: 7, y: 24 });
    const mp = new Bar({ kind: 'mp', w: 176, h: 14, x: 7, y: 40 });
    const exp = new Bar({ kind: 'exp', w: 176, h: 14, x: 7, y: 56 });
    lvlLbl.setPos(190 - 7 - lvlLbl.w, 5);
    status.add(nameLbl, lvlLbl, hp, mp, exp);
    hudLayer.add(status);

    // Top-right: a row of buttons (gold chip, windows, toast, modal) - lit toggles, tap handlers.
    const row = new Flow({ dir: 'row', gap: 6, anchor: 'top-right', to: 'safe', dx: 12, dy: 12, align: 'center', maxW: 300, wrap: true });
    const goldChip = new Panel({ style: 'hud', w: 78, h: 40 });
    const goldLbl = new Label({ text: '1,250 \u{1F4B0}', size: 13, color: palette.gold, bold: true });
    goldChip.add(goldLbl);
    goldLbl.setPos((78 - goldLbl.w) / 2, (40 - goldLbl.h) / 2);
    const bag = new Button({ text: '\u{1F392}', w: 40, h: 40, onTap: () => { bag.setLit(!bag.lit); } });
    const toastBtn = new Button({ text: 'Toast', kind: 'normal', onTap: () => ui.toast(`Not enough mana (${Math.floor(Math.random() * 99)})`) });
    const modalBtn = new Button({ text: 'Modal', kind: 'primary', onTap: () => openModal() });
    const offBtn = new Button({ text: 'Disabled', onTap: () => ui.toast('should not fire') });
    offBtn.setEnabled(false);
    row.add(goldChip, bag, toastBtn, modalBtn, offBtn);
    hudLayer.add(row);

    // Left: a window with text styles, emoji, wrapping and a tooltip.
    const win = new Panel({ style: 'window', w: 250, h: 230, anchor: 'top-left', to: 'safe', dx: 12, dy: 96, blocks: true });
    win.add(new Label({ text: 'Inventory', size: 18, color: palette.gold, bold: true, x: 12, y: 10 }));
    win.add(new Label({ text: 'A paragraph that wraps over several lines inside a fixed width box and ends with an ellipsis when it is cut off at the line limit of three lines.', size: 13, color: palette.text, maxW: 226, maxLines: 3, x: 12, y: 38 }));
    const icons = new Flow({ dir: 'row', gap: 6, wrap: true, w: 226, x: 12, y: 112 });
    ['⚔️', '\u{1F6E1}️', '\u{1F9EA}', '\u{1F4DC}', '\u{1F356}', '\u{1F48E}', '\u{1FA93}', '\u{1F3F9}'].forEach((e, i) => {
        const cell = new Panel({ style: i === 1 ? 'cellSel' : 'cell', w: 48, h: 48, interactive: true });
        cell.add(new Icon({ emoji: e, size: 30, x: 9, y: 9 }));
        cell.tooltip = () => ({ name: `Item ${i + 1} ${e}`, meta: 'Weapon · level 3', lines: ['Damage 12-18', { depth: 1, text: 'bonus +2 strength' }, 'Sells for 40 gold'] });
        icons.add(cell);
    });
    win.add(icons);
    windows.add(win);

    // Right: a scroll list of 60 rows.
    const listPanel = new Panel({ style: 'window', w: 236, h: 300, anchor: { h: 'right', v: 'top', dx: 12, dy: 96, to: 'safe' }, blocks: true });
    const list = new ScrollView({ w: 220, h: 284, x: 8, y: 8, gap: 2 });
    for (let i = 0; i < 60; i++) {
        const r = new Panel({ style: i % 2 ? 'cell' : 'hudDim', w: 220, h: 30, interactive: true });
        r.add(new Label({ text: `Quest log entry ${i + 1}`, size: 13, color: palette.textHud, x: 8, y: 6 }));
        r.onTap = () => ui.toast(`Row ${i + 1} tapped`, { kind: 'info' });
        list.addItem(r);
    }
    listPanel.add(list);
    windows.add(listPanel);

    // Bottom: the hotbar - wrapping centred row of slots with cooldowns, an armed one, an auto mark and tooltips.
    const hotbar = new Flow({ dir: 'row', gap: 2, wrap: true, justify: 'center', w: 400, anchor: 'bottom', to: 'safe', dy: 12 });
    const names = ['Slash', 'Whirlwind', 'Fireball', 'Heal', 'Shield Bash', 'Charge', 'Frost Nova', 'Rage'];
    const slots = names.map((n, i) => {
        const s = new Slot({ key: String((i + 1) % 10), name: n, cost: i % 3 === 1 ? '' : `${10 + i * 5} MP`, auto: i === 2, onPress: () => press(i) });
        s.tooltip = () => ({ name: n, meta: `${10 + i * 5} mana · cooldown 3.0s · range 150`, lines: ['Hits the target', 'Scales with strength'] });
        hotbar.add(s);
        return s;
    });
    hotbar.setSize(400, 0);
    hudLayer.add(hotbar);
    function press(i) {
        if (slots[i].cooldownRemaining > 0) { ui.toast('Skill on cooldown'); return; }
        slots[i].setCooldown(3000, 3000);
        slots.forEach((s, k) => s.setArmed(k === i && i === 2));
        hp.setValue(Math.max(1, Math.round(hp.ratio * 200 - 20)), 200);
    }
    window.addEventListener('keydown', (e) => {
        const k = '12345678'.indexOf(e.key);
        if (k >= 0 && !ui.focus.isTyping()) press(k);
    });

    // FPS label (updated twice a second) in the safe top centre.
    const fpsLbl = new Label({ text: '-- fps', size: 11, color: 0xe8e2d0, anchor: 'top', to: 'safe', dy: 2 });
    ui.layers.overlay.add(fpsLbl);
    setInterval(() => { fpsLbl.setText(`${Math.round(renderer.stats().fps)} fps  x${renderer.resolution}  ui ${ui.uiScale.toFixed(2)}`); }, 500);

    hp.setValue(180, 200);
    mp.setValue(60, 120);
    exp.setValue(340, 1000);

    function openModal() {
        const dlg = new Panel({ style: 'window', w: 260, h: 150, blocks: true });
        dlg.add(new Label({ text: 'Leave the game?', size: 18, color: palette.gold, bold: true, x: 16, y: 14 }));
        dlg.add(new Label({ text: 'Tap outside, press Escape or use a button to dismiss this dialog.', size: 13, color: palette.text, maxW: 228, x: 16, y: 46 }));
        dlg.add(new Button({ text: 'Cancel', x: 16, y: 98, w: 100, h: 40, onTap: () => ui.modal.close(dlg) }));
        dlg.add(new Button({ text: 'Leave', kind: 'danger', x: 144, y: 98, w: 100, h: 40, onTap: () => { ui.modal.close(dlg); ui.toast('Left (not really)', { kind: 'info' }); } }));
        ui.modal.open(dlg);
    }

    // Pass-through proof: a tap in the world (not taken by the gui) moves the camera focus.
    stage.addEventListener('pointerdown', (e) => {
        camera.follow(camera.x + (e.clientX - renderer.width / 2) * 0.2, camera.y + (e.clientY - renderer.height / 2) * 0.2);
        ui.notice('World tap: pointer reached the world input');
        clearTimeout(window.__noticeT);
        window.__noticeT = setTimeout(() => ui.notice(''), 900);
    });
    stage.addEventListener('wheel', (e) => { e.preventDefault(); camera.zoomBySteps(e.deltaY < 0 ? 1 : -1); }, { passive: false });

    let last = performance.now();
    function frame(now) {
        requestAnimationFrame(frame);
        const dtMs = Math.min(100, now - last);
        last = now;
        step(now, dtMs / 1000);
        ui.update(dtMs);
        renderer.render(dl);
    }
    function step(now, dt) {
        const t = now / 1000;
        camera.update(dt);
        resetDrawList(dl);
        camera.writeTo(dl.camera);
        for (let i = 0; i < discs.length; i++) { discs[i].radius = 60 + 12 * Math.sin(t * 3 + i); dl.markers.push(discs[i]); }
        for (let i = 0; i < ents.length; i++) {
            const e = ents[i];
            e.x += e.vx * dt; e.y += e.vy * dt;
            if (Math.hypot(e.x, e.y) > 600) { e.vx = -e.vx; e.vy = -e.vy; }
            e.shadow.x = e.x; e.shadow.y = e.y;
            e.body.x = e.x; e.body.y = e.y; e.body.flip = e.vx < 0;
            e.plate.x = e.x; e.plate.y = e.y;
            dl.shadows.push(e.shadow);
            dl.bodies.push(e.body);
            if (i < 30) dl.plates.push(e.plate);
        }
    }
    window.__demo.press = press;
    requestAnimationFrame(frame);
}

main().catch((e) => { console.error(e); });
