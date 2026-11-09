// Scenario: the first minutes of Hearthfield as the onboarding design lays them out, played through the real client against the real server.
//   node clientJS/tools/agent/scenarios/first-hour.mjs     (needs the `server-test` and `clientjs` launch configs; see clientJS/CLAUDE.md)
// Beats: T1 "Kit up" (Constable Hale: kit, Equip x2, turn in) -> Q1 rats (Farmer Aldric, kill, turn in) -> level 2 (nothing opens: Charge is known from the start) ->
// T2 "First skill" (Constable Hale: use Charge x3). A picture is taken at each beat into .claude/temp/clientjs-agent/first-hour/.
// Each beat asserts what the HUD / state shows and the script prints one line per beat; the exit code is 1 on the first failed beat.
import { Agent, sleep } from '../lib.mjs';

process.env.AGENT_ROUND ||= 'first-hour';
const results = [];

async function beat(name, fn) {
    const t0 = Date.now();
    try {
        const note = await fn();
        results.push({ name, ok: true, note: note || '', s: Math.round((Date.now() - t0) / 1000) });
        console.log(`PASS ${name} (${results.at(-1).s}s) ${note || ''}`);
    } catch (e) {
        results.push({ name, ok: false, note: e.message });
        console.log(`FAIL ${name}: ${e.message}`);
        throw e;
    }
}

const must = (cond, msg) => { if (!cond) throw new Error(msg); };

/** Right-clicks the nearest living monster whose name contains `name` until `done()` is true or `ms` ran out. */
async function fight(a, name, done, ms = 120000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        if (await done()) return;
        const ents = await a.entities();
        const me = ents.find((e) => e.self);
        const prey = ents.filter((e) => e.kind === 'npc' && e.monster && e.hp > 0 && e.name.includes(name))
            .sort((x, y) => Math.hypot(x.x - me.x, x.y - me.y) - Math.hypot(y.x - me.x, y.y - me.y))[0];
        if (!prey) { await sleep(1500); continue; }
        if (prey.sx < 0 || prey.sy < 0 || prey.sx > 1280 || prey.sy > 800) { await a.goto(prey.x, prey.y, { near: 250 }); continue; } // off screen: walk closer first
        await a.clickEntity(prey.id, { right: true });
        for (let i = 0; i < 40 && !(await done()); i++) {
            await sleep(500);
            const alive = (await a.entities()).find((e) => e.id === prey.id && e.hp > 0);
            if (!alive) break;
        }
        // Loot is not needed for the beats; keep moving to the next one.
    }
    const seen = (await a.entities()).filter((e) => e.kind === 'npc').map((e) => `${e.name}#${e.id} hp ${e.hp}/${e.maxHp} monster=${e.monster}`);
    throw new Error(`fight "${name}" did not finish in ${ms / 1000}s; npcs in sight: ${seen.join('; ')}; net: ${JSON.stringify(await a.net(6))}`);
}

/** Right-clicks an NPC until its dialogue / menu opens (a player clicks again when nothing happened: the NPC may have just spawned or the walk-up was interrupted). */
async function talk(a, who) {
    for (let attempt = 0; attempt < 3; attempt++) {
        await a.clickEntity(who, { right: true });
        try {
            await a.waitFor('window.__game.state().dialogue || window.__game.state().gossip', { timeout: 8000 });
            return;
        } catch { /* click again */ }
    }
    throw new Error(`no dialogue with ${who} after 3 clicks; net: ${JSON.stringify(await a.net(6))}`);
}

/** Presses a button of an open dialogue; an NPC's menu lists its quests first, so "Select" on the first row comes before "Accept" / "Complete Quest". */
async function choose(a, button) {
    if (!(await a.find(button)).length && (await a.find('Select')).length) {
        await a.clickText('Select');
        await a.waitFor(`window.__game.find(${JSON.stringify(button)}).length`, { timeout: 8000 });
    }
    await a.clickText(button);
}

const a = await Agent.start({ fresh: true });
try {
    await beat('login as guest and enter Hearthfield', async () => {
        const s = await a.login({ name: `Scn${String(Date.now()).slice(-5)}` });
        must(s.mapId === 'dion_world' && s.self.level === 1, `unexpected start: ${JSON.stringify(s.self)}`);
        await a.shot('00-spawn');
    });

    await beat('T1 Kit up: Hale gives a sword and armour, Equip x2, hand in', async () => {
        await a.goto(3100, 470, { near: 120 }); // Constable Hale's post, next to the spawn
        await talk(a, 'Hale');
        await a.shot('01-t1-offer');
        await choose(a, 'Accept');
        await a.waitFor('window.__game.state().quests.some((q) => q.objectiveKind === "Equip")', { timeout: 10000 });
        await a.clickText('inventory');
        await a.waitFor('window.__game.find("Short Sword").length', { timeout: 10000 });
        for (const item of ['Short Sword', 'Leather Armor']) {
            await a.clickText(`${item} |`);
            await a.clickText('Equip');
            await sleep(500);
        }
        await a.shot('02-t1-equipped');
        await a.key('Escape');
        const q = await a.state('quests.0');
        must(q.readyToTurnIn, `Equip quest not ready: ${JSON.stringify(q)}`);
        await talk(a, 'Hale');
        await choose(a, 'Complete Quest');
        await a.waitFor('window.__game.state().self.gold >= 10', { timeout: 10000 });
        await a.shot('03-t1-done');
        return `gold ${(await a.state('self.gold'))}`;
    });

    await beat('Q1 Rats: Farmer Aldric, kill the quest target, hand in', async () => {
        await a.goto(3150, -380, { near: 200 }); // Farmer Aldric's farm yard
        await talk(a, 'Aldric');
        await a.shot('04-q1-offer');
        await choose(a, 'Accept');
        await a.waitFor('window.__game.state().quests.some((q) => q.state === "Active" && q.name !== "Снаряжение")', { timeout: 10000 });
        const q = (await a.state('quests')).find((x) => x.state === 'Active');
        await a.key('Escape');
        await fight(a, q.objectiveTargetName, async () => (await a.state('quests')).find((x) => x.questId === q.questId).readyToTurnIn);
        await a.shot('05-q1-ready');
        await a.goto(3150, -380, { near: 200 });
        await talk(a, 'Aldric');
        await choose(a, 'Complete Quest');
        await a.waitFor(`window.__game.state().self.level >= 2`, { timeout: 15000 });
        await a.shot('06-level2');
        return `level ${await a.state('self.level')}`;
    });

    await beat('Charge is the first hotbar slot and usable, Heroic Strike is gone', async () => {
        const hb = await a.state('hotbar');
        must(hb[0] && hb[0].name === 'Charge' && !hb[0].locked, `Charge is not the first usable slot: ${JSON.stringify(hb)}`);
        must(!hb.some((s) => s.name === 'Heroic Strike'), `Heroic Strike is still on the bar: ${JSON.stringify(hb)}`);
    });
} finally {
    console.log(JSON.stringify(results.map((r) => `${r.ok ? 'PASS' : 'FAIL'} ${r.name}`), null, 1));
    console.log('console / error log:', JSON.stringify(await a.errors()));
    await a.stop();
}
process.exit(results.every((r) => r.ok) ? 0 : 1);
