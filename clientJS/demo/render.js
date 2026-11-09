// Renderer demo: the baked map plus ~200 fake sprites with plates, rings and AoE. Wheel = zoom, drag = pan, keys 1/2/3 = zoom presets (one per
// LOD), L = lose the GL context (restore test), F = toggle the flat fallback. Query: ?perf=1 &map=<id> &n=<sprites> &flat=1 &scale=<render resolution> &origin=<static host>
import { initPerf, perf } from '../src/perf/perf.js';
import { Camera } from '../src/world/camera.js';

initPerf();
perf.mark('bundle-parsed');

const q = new URLSearchParams(location.search);
const mapId = q.get('map') || 'walled_town';
const N = Math.min(1000, Number(q.get('n') || 200));
const origin = q.get('origin') || '';
const MAP_CENTER = { 'walled_town': [250, -100] }[mapId] || [0, 0];

const hint = document.getElementById('hint');
hint.textContent = 'wheel: zoom   drag: pan\n1/2/3: zoom 0.18 / 0.5 / 2.0   L: lose GL context   F: flat map';

function fail(msg) {
    const d = document.createElement('div');
    d.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;color:#fff;font:16px system-ui;background:#400';
    d.textContent = msg;
    document.body.appendChild(d);
}

/** A procedural "character": body, head, a stripe in the variant colour. 40x64 with the feet at the bottom centre. */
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
    x.fillStyle = '#fff'; x.fillRect(16, 34, 8, 4);
    return c;
}

async function main() {
    const { createWorldRenderer, createDrawList, resetDrawList, Marker } = await import('../src/render/index.js');
    const stage = document.getElementById('stage');
    let renderer;
    try {
        renderer = await createWorldRenderer({ parent: stage, countDraws: perf.enabled, fixedScale: Number(q.get('scale')) || 0 });
    } catch (e) {
        fail(e.message === 'WEBGL_UNAVAILABLE' ? 'WebGL is not available on this device.' : String(e));
        throw e;
    }
    window.__demo = { renderer };

    // Art: 4 colour variants, a tinted halo of the first.
    const colors = ['#b03030', '#3050b0', '#308040', '#a07020'];
    colors.forEach((c, i) => renderer.registerTexture(`char${i}`, makeSpriteCanvas(c), { pivotX: 20, pivotY: 62 }));
    const halo = renderer.compose('halo0', [{ id: renderer.tinted('char0', 0xffd24a), alpha: 0.8 }, { id: 'char0' }]);
    void halo;

    const camera = new Camera({ phone: q.get('phone') === '1', width: renderer.width, height: renderer.height });
    camera.follow(MAP_CENTER[0], MAP_CENTER[1]);
    renderer.on('resize', (w, h) => camera.resize(w, h));
    renderer.on('contextlost', () => console.warn('[demo] context lost'));
    renderer.on('contextrestored', () => console.warn('[demo] context restored'));
    window.__demo.camera = camera;

    const kind = await renderer.setMap(mapId, { origin, forceFlat: q.get('flat') === '1' });
    console.log(`[demo] map ${mapId}: ${kind}`);
    if (kind === 'none') fail(`Map ${mapId} could not be loaded.`);

    // Entities.
    const ents = [];
    for (let i = 0; i < N; i++) {
        const a = Math.random() * Math.PI * 2;
        const r = Math.sqrt(Math.random()) * 1100;
        const sp = 25 + Math.random() * 45;
        const d = Math.random() * Math.PI * 2;
        ents.push({
            x: MAP_CENTER[0] + Math.cos(a) * r, y: MAP_CENTER[1] + Math.sin(a) * r, vx: Math.cos(d) * sp, vy: Math.sin(d) * sp,
            v: i % 4, name: `Wolf ${i}`, hp: Math.random(), mp: i % 3 === 0 ? Math.random() : -1, key: 0,
            body: { frame: `char${i % 4}`, x: 0, y: 0, scale: 1, flip: false, tint: 0xffffff, alpha: 1 },
            shadow: { x: 0, y: 0, r: 16, alpha: 1 },
            plate: { x: 0, y: 0, dy: -70, text: `Wolf ${i}`, style: null, hp: 0, mp: -1, alpha: 1 },
        });
    }
    const style = { size: 11, color: 0xffffff, bold: true, stroke: 0x201408 };
    ents.forEach((e) => { e.plate.style = style; });
    const markers = [];
    for (let i = 0; i < 20; i++) markers.push({ kind: Marker.DISC, x: 0, y: 0, radius: 60, color: 0xdc2828, alpha: 0.28, ox: (Math.random() - 0.5) * 1400, oy: (Math.random() - 0.5) * 1000 });
    const ring = { kind: Marker.RING, x: 0, y: 0, radius: 24, width: 2, color: 0xffe070, alpha: 1 };
    const aoeRings = [];
    for (let i = 0; i < 5; i++) aoeRings.push({ kind: Marker.RING, x: 0, y: 0, radius: 80 + i * 20, width: 3, color: 0xff6040, alpha: 0.9, ox: (i - 2) * 220, oy: (i % 2) * 180 });
    const arcs = [];
    for (let i = 0; i < 3; i++) arcs.push({ kind: Marker.ARC, x: 0, y: 0, radius: 32, width: 3, color: 0x60c0ff, alpha: 1, progress: 0 });
    const flashes = [];
    for (let i = 0; i < 4; i++) flashes.push({ x: 0, y: 0, radius: 40, color: 0xffd080, alpha: 0.5 });
    const keys = new Float64Array(Math.max(N, 1));
    const order = new Int32Array(Math.max(N, 1));

    const dl = createDrawList();

    // Input: wheel zooms, drag pans (the focus is the demo's own; a game would follow an actor).
    let drag = null;
    stage.addEventListener('wheel', (e) => { e.preventDefault(); camera.zoomBySteps(e.deltaY < 0 ? 1 : -1); }, { passive: false });
    stage.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; stage.setPointerCapture(e.pointerId); });
    stage.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const s = camera.view.s;
        camera.follow(camera.x - (e.clientX - drag.x) / s, camera.y - (e.clientY - drag.y) / s);
        drag.x = e.clientX;
        drag.y = e.clientY;
    });
    stage.addEventListener('pointerup', () => { drag = null; });
    window.addEventListener('keydown', (e) => {
        if (e.key === '1') camera.setUserZoom(0.18);
        else if (e.key === '2') camera.setUserZoom(0.5);
        else if (e.key === '3') camera.setUserZoom(2.0);
        else if (e.key === 'l' || e.key === 'L') renderer.debugLoseContext();
        else if (e.key === 'f' || e.key === 'F') { q.set('flat', q.get('flat') === '1' ? '0' : '1'); renderer.setMap(mapId, { origin, forceFlat: q.get('flat') === '1' }); }
    });
    window.__demo.setZoom = (z) => camera.setUserZoom(z);
    window.__demo.focus = (x, y) => camera.follow(x, y);

    let last = performance.now();
    function frame(now) {
        requestAnimationFrame(frame);
        const dt = Math.min(0.1, (now - last) / 1000);
        last = now;
        step(now, dt);
    }

    function step(now, dt) {
        const t = now / 1000;
        camera.update(dt);
        for (let i = 0; i < N; i++) {
            const e = ents[i];
            e.x += e.vx * dt; e.y += e.vy * dt;
            if (Math.hypot(e.x - MAP_CENTER[0], e.y - MAP_CENTER[1]) > 1200) { e.vx = -e.vx; e.vy = -e.vy; }
            keys[i] = Math.round((e.y + 20000) * 16) * 1024 + i; // offset: keys must stay positive for the % 1024 below
        }
        const sorted = keys.subarray(0, N).sort();
        resetDrawList(dl);
        camera.writeTo(dl.camera);
        // Markers.
        for (let i = 0; i < markers.length; i++) {
            const m = markers[i];
            m.x = MAP_CENTER[0] + m.ox; m.y = MAP_CENTER[1] + m.oy;
            m.radius = 60 + 12 * Math.sin(t * 3 + i);
            dl.markers.push(m);
        }
        for (let i = 0; i < aoeRings.length; i++) {
            const m = aoeRings[i];
            m.x = MAP_CENTER[0] + m.ox; m.y = MAP_CENTER[1] + m.oy;
            dl.markers.push(m);
        }
        const sel = ents[0];
        ring.x = sel.x; ring.y = sel.y;
        dl.markers.push(ring);
        for (let i = 0; i < arcs.length; i++) {
            const a = arcs[i];
            a.x = ents[i + 1].x; a.y = ents[i + 1].y;
            a.progress = ((t * 0.5 + i * 0.3) % 1);
            dl.markers.push(a);
        }
        // Shadows, bodies, plates in feet-y order.
        let plates = 0;
        for (let k = 0; k < N; k++) {
            const e = ents[sorted[k] % 1024];
            e.shadow.x = e.x; e.shadow.y = e.y;
            dl.shadows.push(e.shadow);
            const b = e.body;
            b.x = e.x; b.y = e.y; b.flip = e.vx < 0;
            b.frame = e === sel ? 'halo0' : `char${e.v}`;
            dl.bodies.push(b);
            if (plates < 100) {
                const p = e.plate;
                p.x = e.x; p.y = e.y; p.hp = e.hp; p.mp = e.mp;
                dl.plates.push(p);
                plates++;
            }
        }
        for (let i = 0; i < flashes.length; i++) {
            const f = flashes[i];
            f.x = ents[i + 5].x; f.y = ents[i + 5].y;
            f.alpha = 0.5 * (0.5 + 0.5 * Math.sin(t * 6 + i));
            dl.flashes.push(f);
        }
        renderer.render(dl);
    }
    // Throughput check without vsync: n frames back to back (build + submit), then wait for the GPU. Returns ms per frame.
    window.__demo.bench = (n = 300) => {
        const t0 = performance.now();
        for (let i = 0; i < n; i++) step(t0 + i * 16.7, 1 / 60);
        renderer.gl.gl.finish();
        return (performance.now() - t0) / n;
    };
    requestAnimationFrame(frame);
}

main().catch((e) => { console.error(e); });
