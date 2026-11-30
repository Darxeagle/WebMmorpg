// Gui input demo: the in-canvas text entry and joystick over an ANIMATED fake world (the configuration that fails with DOM in Telegram's Android
// WebView). A login-like form (email + password TextFields, Enter hops to the next field), the chat panel with fake incoming messages, the on-screen
// stick (drives the camera), and the on-screen keyboard that opens for every field. The physical keyboard works too (Enter focuses the chat).
// Query: ?perf=1 (overlay), &n=<sprites>, &scale=<render resolution>, &stick=0 (start without the joystick scheme).
import { initPerf, perf } from '../src/perf/perf.js';
import { initLocale } from '../src/i18n/index.js';
import localeLoaders from '../src/i18n/loaders.js';
import { Camera } from '../src/world/camera.js';
import { createViewport } from '../src/ui/viewport.js';
import { Emitter } from '../src/core/emitter.js';
import { ChatModel } from '../src/model/chatModel.js';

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

class FakeControls extends Emitter {
    constructor(joystick) { super(); this.joystick = joystick; }
    isJoystick() { return this.joystick; }
    set(v) { this.joystick = v; this.emit('scheme_changed', v ? 'joystick' : 'mouse'); }
}

async function main() {
    await initLocale({ win: window, loaders: localeLoaders, markMissing: true }); // the texts of the gui come from locales/ui.csv; ?lang=xx shows the pseudo-language
    const { createWorldRenderer, createDrawList, resetDrawList } = await import('../src/render/index.js');
    const gui = await import('../src/gui/index.js');
    const { createGui, Panel, Label, Button, Flow, theme } = gui;
    const { palette } = theme;
    const { TextField } = await import('../src/gui/keyboard/textField.js');
    const { createKeyboard } = await import('../src/gui/keyboard/keyboard.js');
    const { Stick } = await import('../src/gui/hud/stick.js');
    const { Chat } = await import('../src/gui/hud/chat.js');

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
    createKeyboard(ui);
    window.__demo = { renderer, gui: ui };

    // ---- the fake world ------------------------------------------------------------------------------------------------------------------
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
        ents.push({ x: Math.cos(a) * r, y: Math.sin(a) * r, vx: Math.cos(d) * sp, vy: Math.sin(d) * sp, body: { frame: `char${i % 4}`, x: 0, y: 0, scale: 1, flip: false, tint: 0xffffff, alpha: 1 }, shadow: { x: 0, y: 0, r: 16, alpha: 1 } });
    }
    const dl = createDrawList();

    // ---- the state the real HUD gets --------------------------------------------------------------------------------------------------------
    const controls = new FakeControls(q.get('stick') !== '0');
    const chatModel = new ChatModel();
    const state = { chat: chatModel, controls };
    const commands = { sendChatMessage: (text) => { chatModel.addMessage({ senderId: 1, senderName: 'You', text }); } };
    const names = ['Ann', 'Warlord', 'Mira', 'Gorsh the Unbreakable Mountain-Walker'];
    const lines = ['Anyone up for the cave?', 'Selling wolf pelts, 12 gold each', 'Привет всем!', 'LFG dungeon: need a healer and a tank for the north gate run, level 12+',
        'brb', 'The merchant by the well has new boots', 'watch out, a boar pack near the bridge', 'ok'];
    let msg = 0;
    for (let i = 0; i < 6; i++) chatModel.addMessage({ senderId: 2, senderName: names[i % 4], text: lines[i % lines.length] });
    setInterval(() => { chatModel.addMessage({ senderId: 3, senderName: names[msg % 4], text: lines[msg % lines.length] }); msg++; }, 4000);

    // ---- widgets ----------------------------------------------------------------------------------------------------------------------------
    const stick = new Stick({ controls });
    ui.layers.hud.add(stick);
    const readout = new Label({ text: 'stick: idle', size: 12, color: palette.textDim, anchor: 'top-left', to: 'safe', dx: 12, dy: 12 });
    ui.layers.hud.add(readout);
    const input = { active: false, dx: 0, dy: 0 };
    stick.events.on('change', (v) => {
        input.active = v.active; input.dx = v.dx; input.dy = v.dy;
        readout.setText(v.active ? `stick: dx ${v.dx.toFixed(2)}  dy ${v.dy.toFixed(2)}` : 'stick: idle');
    });

    const chat = new Chat({ state, commands });
    ui.layers.hud.add(chat);

    const toggle = new Button({ text: 'Stick: on', anchor: 'top-right', to: 'safe', dx: 12, dy: 12, onTap: () => { controls.set(!controls.isJoystick()); toggle.setText(controls.isJoystick() ? 'Stick: on' : 'Stick: off'); } });
    ui.layers.hud.add(toggle);
    if (!controls.isJoystick()) toggle.setText('Stick: off');

    // The login-like form: two fields, Enter on the email hops to the password, Enter on the password "signs in".
    const form = new Panel({ style: 'window', w: 300, h: 220, anchor: { h: 'center', v: 'top', dy: 56, to: 'safe' }, blocks: true });
    const col = new Flow({ dir: 'column', gap: 8, w: 268, x: 16, y: 12, align: 'stretch' });
    const title = new Label({ text: 'Sign in (demo)', size: 18, color: palette.gold, bold: true });
    const status = new Label({ text: 'Tap a field: the keyboard opens', size: 12, color: palette.textDim, maxW: 268 });
    const pw = new TextField({ kind: 'password', placeholder: 'Password' });
    const email = new TextField({ kind: 'email', placeholder: 'Email', next: pw, onChange: (t) => status.setText(`email: ${t.length} chars`) });
    pw.onSubmit = (text) => { ui.toast(`Signed in as ${email.getText() || '(nobody)'}, password length ${text.length}`, { kind: 'info' }); status.setText('signed in (not really)'); };
    const go = new Button({ text: 'Sign in', kind: 'primary', h: 40, onTap: () => { pw.focus({ osk: false }); pw.submit(); } });
    col.add(title, status, email, pw, go);
    form.add(col);
    ui.layers.windows.add(form);
    ui.flush();
    form.setSize(300, col.h + 24);
    // A form low on the screen would sit under the keyboard: lift it just enough while the keyboard is up.
    ui.events.on('keyboard', (h, kb) => {
        const raw = h > 0 && kb.field && kb.field !== chat.input ? Math.max(0, form.y + form.h + 8 - kb.coverTop) : 0;
        const need = Math.min(raw, 56); // never further than the top of the safe area
        form.setAnchor({ h: 'center', v: 'top', dy: 56 - need, to: 'safe' });
    });

    const fps = new Label({ text: '-- fps', size: 11, color: 0xe8e2d0, anchor: 'top', to: 'safe', dy: 2 });
    ui.layers.overlay.add(fps);
    setInterval(() => { fps.setText(`${Math.round(renderer.stats().fps)} fps  x${renderer.resolution}  ui ${ui.uiScale.toFixed(2)}`); }, 500);

    // Pass-through proof: a tap in the world (not taken by the gui) shows a notice.
    stage.addEventListener('pointerdown', () => {
        ui.notice('World tap: pointer reached the world input');
        clearTimeout(window.__noticeT);
        window.__noticeT = setTimeout(() => ui.notice(''), 900);
    });

    let last = performance.now();
    function frame(now) {
        requestAnimationFrame(frame);
        const dtMs = Math.min(100, now - last);
        last = now;
        step(dtMs / 1000);
        ui.update(dtMs);
        renderer.render(dl);
    }
    let cx = 0;
    let cy = 0;
    function step(dt) {
        if (input.active) { cx += input.dx * 240 * dt; cy += input.dy * 240 * dt; camera.follow(cx, cy); }
        camera.update(dt);
        resetDrawList(dl);
        camera.writeTo(dl.camera);
        for (let i = 0; i < ents.length; i++) {
            const e = ents[i];
            e.x += e.vx * dt; e.y += e.vy * dt;
            if (Math.hypot(e.x, e.y) > 600) { e.vx = -e.vx; e.vy = -e.vy; }
            e.shadow.x = e.x; e.shadow.y = e.y;
            e.body.x = e.x; e.body.y = e.y; e.body.flip = e.vx < 0;
            dl.shadows.push(e.shadow);
            dl.bodies.push(e.body);
        }
    }
    Object.assign(window.__demo, { stick, chat, email, pw, form, controls, chatModel });
    requestAnimationFrame(frame);
}

main().catch((e) => { console.error(e); });
