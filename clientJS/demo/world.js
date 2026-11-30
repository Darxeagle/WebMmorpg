// World demo: guest login against the dev server, a character named JS<digits> (created once, then reused), the real packet handlers and
// the real controllers, then startWorld. Query: ?perf=1 &scheme=joystick|mouse &phone=1 &flat=1 &map=<ignored> &server=<http://host:5000>.
// Console helpers: __demo.session.commands.moveTo(x, y), __demo.world.camera.zoomBySteps(n), __demo.state.
import { initPerf, perf } from '../src/perf/perf.js';
import { initLocale } from '../src/i18n/index.js';
import localeLoaders from '../src/i18n/loaders.js';
import { Session } from '../src/net/session.js';
import { GameState } from '../src/model/gameState.js';
import { createControllers } from '../src/app/controllers/index.js';
import { createGame } from '../src/app/gameModules.js';
import { startWorld } from '../src/world/gameWorld.js';
import { Emitter } from '../src/core/emitter.js';
import { Clock } from '../src/net/clock.js';
import { resolveConfig } from '../src/net/config.js';
import { NpcModel } from '../src/model/npcModel.js';
import { GroundItemModel } from '../src/model/groundItemModel.js';
import { ResourceNodeModel } from '../src/model/resourceNodeModel.js';
import { PlayerModel } from '../src/model/playerModel.js';
import { ProjectileModel } from '../src/model/projectileModel.js';

initPerf();
perf.mark('bundle-parsed');

const q = new URLSearchParams(location.search);
const info = document.getElementById('info');
const hint = document.getElementById('hint');
hint.textContent = 'right click: walk / attack   left click: select   wheel: zoom   WASD (joystick scheme)\nHome: reset zoom   1-9: hotbar   Esc: cancel aim';

function status(text) {
    info.textContent = text;
}

// ---- offline mode (?offline=1, or when the game server is unreachable): synthetic models, no network ----------------------------------------
// Real art from shared/art-cache: ordinary sprites (40-100 px wide) and white halo blobs (any silhouette works for the demo).
const ART = [
    '1-Erc_yAzsvO56zMA4AYlAPW0sHZa2F-9.png', '1-WPCFhKQAdzT4Hjg_nJPD9iBZ55aZwBr.png', '1-lHB0ohYaHahpGbE3BudsWojMWBgjJTd.png',
    '102lbbJwQKuR3J2D8v04eMAl4V1F_ic-x.png', '10uCPtCyHV3EJeJ5_0B-Z5VsIMApjG5nO.png', '11CWCDFXUXYDZbctdxZ7qiwyOP4am12jG.png',
    '11EhCejzpLfMiCceU8ym9VQjksx0twQGn.png', '11kGA9uefbKY_63aovg_OY4e84afS3rf-.png',
].map((f) => `/art-cache/${f}`);
const BLOBS = [
    '1-1_7zbzp1R4Wm5jpztEX8CEk3EiEP4q1.png', '1-3tMRFBKqBXLRKic7Z4I7bZSrceMW4oc.png', '1-4Cmlis0IA8Q0DW02Kd4dCrIgazgBrNo.png',
    '1-D6dfCMC_RgRspzF9G-yXYJzrWFkXJ9z.png', '1-Furdq1Fi7SQVCvV4QdDez6qQtaa7EVI.png', '1-IwiQ0LanD3pmzSWJtVlWXPjcYkjN9XZ.png',
    '1-My9sZ-KiKYWn3rUuqsDe44bLFid44IT.png', '1-QG7DsgwkhNdpHj9KaAcplY1rY5rv-Lf.png',
].map((f) => `/art-cache/${f}`);
const rand = (a, b) => a + Math.random() * (b - a);

async function offline(why) {
    status(`offline demo (${why})`);
    const config = resolveConfig({ location });
    const session = new Emitter();
    session.clock = new Clock();
    session.config = config;
    const state = new GameState({ storage: null });
    if (q.get('scheme') === 'joystick') state.controls.setScheme('joystick');
    const now = () => session.clock.now();
    const commands = new Proxy({
        moveTo(x, y) {
            const me = state.selfPlayer;
            const p = me.positionAt(now());
            const dist = Math.hypot(x - p.x, y - p.y);
            const t = now();
            me.setMove(p, { x, y }, t, t + (dist / 160) * 1000, { x, y });
        },
    }, { get: (t, k) => t[k] || ((...a) => console.log('[demo cmd]', k, a)) });
    const controllers = createControllers({ state, commands, clock: session.clock, session });
    const mapId = q.get('map') || 'walled_town';
    const center = { walled_town: { x: 250, y: -100 }, hearthfield: { x: 0, y: 0 } }[mapId] || { x: 0, y: 0 };
    state.beginSession(1);
    state.currentMapId = mapId;
    const me = state.selfPlayer;
    me.name = 'Hero';
    me.level = 7;
    me.hp = 80;
    me.stopAt(center);
    me.setMana(30, 50);
    const movers = [];
    const N = Number(q.get('n') || 40);
    for (let i = 0; i < N; i++) {
        const n = new NpcModel(-(i + 1), ['Wolf', 'Bandit', 'Guard', 'Elder', 'Boar'][i % 5] + ` ${i}`);
        n.kind = i % 5 === 2 || i % 5 === 3 ? 'Civilian' : 'Monster';
        n.canAggro = i % 2 === 0;
        n.level = 1 + (i % 9);
        n.maxHp = 60 + i * 5;
        n.hp = Math.round(n.maxHp * rand(0.2, 1));
        n.imageLink = i % 9 === 8 ? '' : ART[i % ART.length];
        n.blobLink = i % 4 === 3 ? '' : BLOBS[i % BLOBS.length];
        n.questIndicator = i % 5 === 3 ? 'GoldQuestion' : '';
        n.pos = { x: center.x + rand(-500, 500), y: center.y + rand(-400, 400) };
        state.world.addNpc(n);
        movers.push(n);
    }
    for (let i = 0; i < 6; i++) {
        const p = state.world.getOrCreatePlayer(100 + i, `Player${i}`);
        p.level = 3 + i;
        p.stopAt({ x: center.x + rand(-300, 300), y: center.y + rand(-250, 250) });
        if (i === 1) p.setFlags(true, false);
        if (i === 2) p.setFlags(true, true);
        movers.push(p);
    }
    for (let i = 0; i < 8; i++) {
        const node = new ResourceNodeModel();
        node.id = 1000 + i;
        node.name = 'Oak';
        node.available = i !== 3;
        node.imageLink = ART[(i + 2) % ART.length];
        node.blobLink = BLOBS[i % BLOBS.length];
        node.pos = { x: center.x + rand(-500, 500), y: center.y + rand(-400, 400) };
        state.world.addResourceNode(node);
    }
    for (let i = 0; i < 6; i++) {
        const it = new GroundItemModel();
        it.id = 2000 + i;
        it.templateId = 1 + i;
        it.name = 'Loot';
        it.stackable = true;
        it.count = 1 + i;
        it.pos = { x: center.x + rand(-250, 250), y: center.y + rand(-200, 200) };
        state.world.addGroundItem(it);
    }
    state.hotbar.setCatalog([{ templateId: 1, name: 'Fireball', requiresTarget: false, isGroundTargeted: true, radius: 70, class: 'Magic' }]);
    const shot = new ProjectileModel();
    shot.id = 3000;
    shot.targetId = -1;
    shot.origin = { x: center.x, y: center.y };
    shot.speed = 80;
    shot.launchTime = now();
    state.world.addProjectile(shot);
    window.__demo = { session, state, controllers, commands, world: null };
    setInterval(() => {
        const t = now();
        for (const m of movers) {
            if (Math.random() < 0.35) {
                const p = m.positionAt(t);
                const d = { x: p.x + rand(-160, 160), y: p.y + rand(-160, 160) };
                m.setMove(p, d, t, t + (Math.hypot(d.x - p.x, d.y - p.y) / 55) * 1000, d);
            }
        }
        shot.launchTime = t;
    }, 2500);
    // A burst of effects so the markers / flashes show.
    setTimeout(() => {
        state.world.addGroundIndicator(center.x + 80, center.y + 20, 60, now() + 600000);
        state.world.addEffectBurst(center.x - 60, center.y, 50, '#ff8800', now() + 60000, 60000);
    }, 1500);
    const w = await startWorld({ session, state, canvasHost: document.getElementById('stage'), config, inputs: { controllers, perf } });
    window.__demo.world = w;
    infoLoop(state, session, w, 'Hero');
}

function infoLoop(state, session, w, name) {
    setInterval(() => {
        const me = state.selfPlayer;
        if (!w || !me) return;
        const p = me.positionAt(session.clock.now());
        const s = w.builder.stats;
        status(`${name}  map ${state.currentMapId}  (${p.x.toFixed(0)}, ${p.y.toFixed(0)})
zoom ${w.camera.zoom.toFixed(2)}  views ${w.registry.count}  drawn ${s.drawn}  plates ${s.plates}
npcs ${state.world.npcs.size} players ${state.world.otherPlayers.size} nodes ${state.world.resourceNodes.size} loot ${state.world.groundItems.size}
art in flight ${w.art.inFlight}  player set ${w.sets.player ? 'yes' : 'no'}  map ${w.renderer.mapKind}`);
    }, 500);
}

async function main() {
    await initLocale({ win: window, loaders: localeLoaders, markMissing: true }); // the texts of the gui come from locales/ui.csv; ?lang=xx shows the pseudo-language
    if (q.get('offline') === '1') return offline('?offline=1');
    const session = new Session({ reconnect: false });
    // The same assembly the app uses (state, packet handlers, controllers; the HUD and windows are built but never mounted here).
    const { state, controllers } = createGame({ session, win: window, doc: document, storage: null });
    if (q.get('scheme') === 'joystick') state.controls.setScheme('joystick');
    window.__demo = { session, state, controllers, world: null };

    status('logging in...');
    if (!session.auth.hasSession()) {
        const res = await session.auth.guestLogin();
        if (!res.ok) return offline(`guest login failed: ${res.error}`);
    }
    const list = await session.connectAndListCharacters();
    if (!list.ok) { session.dispose(); return offline(`server unreachable: ${list.error}`); }
    let character = list.characters.find((c) => /^JS\d+$/.test(String(c.name)));
    if (!character) {
        status('creating a character...');
        const name = `JS${Math.floor(1000 + Math.random() * 9000)}`;
        const res = await session.createCharacter(name);
        if (!res.ok || !(res.value && res.value.success)) { status(`create failed: ${res.error || (res.value && res.value.message)}`); return; }
        const again = await session.requestCharacterList();
        character = (again.value || []).find((c) => c.name === name);
        if (!character) { status('character not found after create'); return; }
    }

    session.on('characterSelected', (i) => {
        state.beginSession(i.characterId);
        state.currentMapId = i.mapId;
        startWorld({ session, state, canvasHost: document.getElementById('stage'), config: session.config, inputs: { controllers, perf } })
            .then((w) => { window.__demo.world = w; perf.mark('world-started'); })
            .catch((e) => { status(`world failed: ${e && e.message}`); console.error(e); });
    });
    status(`entering as ${character.name}...`);
    const res = await session.enterGame(character.id);
    if (!res.ok) { status(`enter failed: ${res.error}`); return; }

    const wait = setInterval(() => {
        if (window.__demo.world) { clearInterval(wait); infoLoop(state, session, window.__demo.world, character.name); }
    }, 300);
}

main().catch((e) => { status(`error: ${e && e.message}`); console.error(e); });
