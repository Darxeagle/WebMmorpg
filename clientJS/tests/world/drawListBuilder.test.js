import { describe, it, expect } from 'vitest';
import { GameState } from '../../src/model/gameState.js';
import { NpcModel } from '../../src/model/npcModel.js';
import { PlayerModel } from '../../src/model/playerModel.js';
import { GroundItemModel } from '../../src/model/groundItemModel.js';
import { ResourceNodeModel } from '../../src/model/resourceNodeModel.js';
import { createDrawList } from '../../src/render/drawlist.js';
import { Marker } from '../../src/render/drawlist.js';
import { WorldView } from '../../src/world/worldSpace.js';
import { ViewRegistry } from '../../src/world/views.js';
import { DrawListBuilder, MAX_DRAWN } from '../../src/world/drawListBuilder.js';

const frames = {
    disc: (r) => ({ id: `disc${Math.round(r)}`, w: 2 * Math.round(r), h: 2 * Math.round(r) }),
    stump: () => ({ id: 'stump', w: 6, h: 10 }),
    shot: (r) => ({ id: `shot${r}`, w: 2 * r, h: 2 * r }),
    glyph: (t) => ({ id: `glyph${t}`, w: 20, h: 20 }),
};

function npc(id, x, y, over = {}) {
    const n = new NpcModel(id, `Npc${-id}`);
    n.kind = 'Monster';
    n.canAggro = true;
    n.pos = { x, y };
    Object.assign(n, over);
    return n;
}

function world() {
    const state = new GameState();
    state.beginSession(1);
    state.selfPlayer.stopAt({ x: 1000, y: 1000 });
    const registry = new ViewRegistry(state);
    registry.bind();
    const builder = new DrawListBuilder({ state, registry, frames });
    builder.bind();
    const view = new WorldView();
    view.resize(560, 420);
    view.set(1000, 1000, 1);
    return { state, registry, builder, view, dl: createDrawList() };
}

describe('DrawListBuilder', () => {
    it('draws the local player, with a shadow, a white ring, a name + HP plate and a level plate', () => {
        const w = world();
        w.state.selfPlayer.name = 'Hero';
        w.builder.build(w.dl, w.view, 10000, 0.016);
        expect(w.dl.bodies).toHaveLength(1);
        expect(w.dl.bodies[0].x).toBe(1000);
        expect(w.dl.shadows).toHaveLength(1);
        const ring = w.dl.markers.find((m) => m.kind === Marker.RING);
        expect(ring.color).toBe(0xffffff);
        const main = w.dl.plates.find((p) => p.text === 'Hero');
        expect(main.hp).toBe(1);
        expect(w.dl.plates.some((p) => p.text === '1')).toBe(true);
    });

    it('an actor plate is gui-sized: only the way up to the head follows the body, the gap and the level offset are fixed gui px', () => {
        const w = world();
        w.state.selfPlayer.name = 'Hero';
        w.builder.build(w.dl, w.view, 10000, 0.016);
        const name = w.dl.plates.find((p) => p.text === 'Hero');
        const level = w.dl.plates.find((p) => p.text === '1');
        expect(name.dyBody).toBeLessThan(0);
        expect(name.dy).toBe(-10);
        expect(name.ox).toBe(0);
        expect(level.dyBody).toBe(name.dyBody);
        expect(level.ox).toBeLessThan(0);
        expect(level.x).toBe(name.x); // the level's side offset is not a world offset any more
    });

    it('sorts bodies by feet y ascending (stable on ties) across frames', () => {
        const w = world();
        const a = npc(-1, 1010, 1040);
        const b = npc(-2, 1000, 1000);
        const c = npc(-3, 1020, 1040);
        w.state.world.addNpc(a);
        w.state.world.addNpc(b);
        w.state.world.addNpc(c);
        w.builder.build(w.dl, w.view, 1, 0.016);
        const ys = w.dl.bodies.map((x) => x.y);
        expect(ys).toEqual([...ys].sort((p, q) => p - q));
        const xs = w.dl.bodies.filter((x) => x.y === 1040).map((x) => x.x);
        expect(xs).toEqual([1010, 1020]); // registration order kept on a tie
        // Move b below the others: it moves to the end, ties keep their order.
        b.pos = { x: 1000, y: 1100 };
        w.builder.build(w.dl, w.view, 2, 0.016);
        expect(w.dl.bodies[w.dl.bodies.length - 1].x).toBe(1000);
        expect(w.dl.bodies.map((x) => x.y)).toEqual([...w.dl.bodies.map((x) => x.y)].sort((p, q) => p - q));
    });

    it('culls what is far outside the view but keeps the local player', () => {
        const w = world();
        w.state.world.addNpc(npc(-1, 1050, 1050));
        w.state.world.addNpc(npc(-2, 5000, 5000));
        w.builder.build(w.dl, w.view, 1, 0.016);
        expect(w.dl.bodies).toHaveLength(2);
        w.state.selfPlayer.stopAt({ x: 9000, y: 9000 });
        w.builder.build(w.dl, w.view, 2, 0.016);
        expect(w.dl.bodies).toHaveLength(2); // the self view is never culled; the near npc is now far, the far one still far
        expect(w.dl.bodies.every((b) => b.x === 9000)).toBe(false);
    });

    it('draws at most MAX_DRAWN, nearest to the focus first', () => {
        const w = world();
        for (let i = 1; i <= 300; i++) w.state.world.addNpc(npc(-i, 1000 + (i % 30) * 6, 1000 + Math.floor(i / 30) * 6));
        w.view.set(1000, 1000, 0.18);
        w.builder.build(w.dl, w.view, 1, 0.016);
        expect(w.dl.bodies.length).toBeLessThanOrEqual(MAX_DRAWN);
        expect(w.dl.bodies.length).toBeGreaterThan(100);
    });

    it('rings the target in the selection colour and a hostile NPC wears its colour on the fallback disc', () => {
        const w = world();
        w.state.world.addNpc(npc(-1, 1050, 1000));
        w.state.targeting.setTarget(-1, false, false);
        w.builder.build(w.dl, w.view, 1, 0.016);
        const rings = w.dl.markers.filter((m) => m.kind === Marker.RING);
        expect(rings.map((r) => r.color).sort()).toEqual([0xffe066, 0xffffff].sort());
        expect(w.dl.bodies.some((b) => b.frame.startsWith('disc'))).toBe(true);
    });

    it('plates: HP colour by ratio, mana bar only for the local player once known, quest glyph for a quest giver', () => {
        const w = world();
        w.state.selfPlayer.setMana(30, 60);
        const q = npc(-1, 1050, 1000, { kind: 'Civilian', canAggro: false, questIndicator: 'GoldQuestion', hp: 10, maxHp: 100 });
        w.state.world.addNpc(q);
        w.builder.build(w.dl, w.view, 1, 0.016);
        const mine = w.dl.plates.find((p) => p.mp >= 0);
        expect(mine.mp).toBeCloseTo(0.5);
        const qp = w.dl.plates.find((p) => p.text === '?');
        expect(qp).toBeTruthy();
        const bar = w.dl.plates.find((p) => p.text === 'Npc1');
        expect(bar.hp).toBeCloseTo(0.1);
        expect(bar.hpColor).toBe(0xd24f4f);
    });

    it('a cast shows as a thin progress bar under the HP bar', () => {
        const w = world();
        const n = npc(-1, 1050, 1000);
        n.setCast(1000, 3000);
        w.state.world.addNpc(n);
        w.builder.build(w.dl, w.view, 2000, 0.016);
        const bar = w.dl.plates.find((p) => p.text === '' && p.hp >= 0);
        expect(bar.hp).toBeCloseTo(0.5);
        expect(bar.hpColor).toBe(0xb98cff);
    });

    it('fades the plate of a unit covered by a tree and restores it afterwards', () => {
        const w = world();
        w.builder.frames = { ...frames, disc: (r) => (r === 11 ? { id: 'tree', w: 80, h: 120 } : frames.disc(r)) };
        const node = new ResourceNodeModel();
        node.id = 9;
        node.name = 'Oak';
        node.pos = { x: 1000, y: 1030 };
        w.state.world.addResourceNode(node);
        const unit = npc(-1, 1000, 1000);
        w.state.world.addNpc(unit);
        for (let i = 0; i < 20; i++) w.builder.build(w.dl, w.view, 1 + i, 0.05);
        const covered = w.dl.plates.find((p) => p.text === 'Npc1');
        expect(covered.alpha).toBeCloseTo(0.2);
        const treeName = w.dl.plates.find((p) => p.text === 'Oak');
        expect(treeName.alpha).toBe(1);
        unit.pos = { x: 1300, y: 1000 };
        for (let i = 0; i < 20; i++) w.builder.build(w.dl, w.view, 100 + i, 0.05);
        expect(w.dl.plates.find((p) => p.text === 'Npc1').alpha).toBe(1);
    });

    it('loot label shows the stack count; a depleted node draws a stump with no shadow', () => {
        const w = world();
        const item = new GroundItemModel();
        item.id = 4;
        item.templateId = 1;
        item.name = 'Potion';
        item.stackable = true;
        item.count = 3;
        item.pos = { x: 1040, y: 1000 };
        w.state.world.addGroundItem(item);
        const node = new ResourceNodeModel();
        node.id = 5;
        node.name = 'Tree';
        node.available = false;
        node.pos = { x: 960, y: 1000 };
        w.state.world.addResourceNode(node);
        w.builder.build(w.dl, w.view, 1, 0.016);
        expect(w.dl.plates.some((p) => p.text === 'Potion x3')).toBe(true);
        expect(w.dl.bodies.some((b) => b.frame === 'stump')).toBe(true);
        expect(w.dl.shadows).toHaveLength(2); // self + loot
    });

    it('AoE indicators draw a fill and a ring until they expire; bursts become flashes that fade', () => {
        const w = world();
        w.state.world.addGroundIndicator(1000, 1000, 50, 5000);
        w.state.world.addEffectBurst(1000, 1000, 40, '#ff8800', 5000, 1000);
        w.builder.build(w.dl, w.view, 4500, 0.016);
        expect(w.dl.markers.filter((m) => m.kind === Marker.DISC)).toHaveLength(1);
        expect(w.dl.flashes).toHaveLength(1);
        expect(w.dl.flashes[0].color).toBe(0xff8800);
        expect(w.dl.flashes[0].alpha).toBeCloseTo(0.8 * 0.5);
        w.builder.build(w.dl, w.view, 5001, 0.016);
        expect(w.dl.markers.filter((m) => m.kind === Marker.DISC)).toHaveLength(0);
        expect(w.dl.flashes).toHaveLength(0);
    });

    it('move marker only while walking with nothing selected', () => {
        const w = world();
        w.state.selfPlayer.setMove({ x: 1000, y: 1000 }, { x: 1200, y: 1000 }, 0, 5000, { x: 1200, y: 1000 });
        w.builder.build(w.dl, w.view, 100, 0.016);
        expect(w.dl.markers.some((m) => m.color === 0x00e5ff && m.radius === 6)).toBe(true);
        w.state.targeting.setTarget(-5, false, false);
        w.builder.build(w.dl, w.view, 100, 0.016);
        expect(w.dl.markers.some((m) => m.color === 0x00e5ff)).toBe(false);
    });

    it('draws an armed ground skill reticle from the aim provider', () => {
        const w = world();
        w.builder.aim = () => ({ x: 1100, y: 1000, radius: 60 });
        w.builder.build(w.dl, w.view, 1, 0.016);
        expect(w.dl.markers.some((m) => m.color === 0x00e5ff && m.radius === 60)).toBe(true);
    });

    it('steady state reuses every item object and every list (no per-frame allocation of draw-list items)', () => {
        const w = world();
        for (let i = 1; i <= 40; i++) w.state.world.addNpc(npc(-i, 1000 + (i % 8) * 30, 1000 + Math.floor(i / 8) * 30));
        w.builder.build(w.dl, w.view, 1, 0.016);
        const lists = { bodies: w.dl.bodies, plates: w.dl.plates, markers: w.dl.markers };
        const bodies = new Set(w.dl.bodies);
        const plates = new Set(w.dl.plates);
        for (let f = 0; f < 30; f++) w.builder.build(w.dl, w.view, 100 + f * 16, 0.016);
        expect(w.dl.bodies).toBe(lists.bodies);
        expect(w.dl.plates).toBe(lists.plates);
        expect(w.dl.markers).toBe(lists.markers);
        expect(w.dl.bodies.every((b) => bodies.has(b))).toBe(true);
        expect(w.dl.plates.every((p) => plates.has(p))).toBe(true);
        expect(w.dl.bodies).toHaveLength(41);
    });

    it('a removed NPC leaves the next frame', () => {
        const w = world();
        w.state.world.addNpc(npc(-1, 1050, 1000));
        w.builder.build(w.dl, w.view, 1, 0.016);
        expect(w.dl.bodies).toHaveLength(2);
        w.state.world.removeNpc(-1);
        w.builder.build(w.dl, w.view, 2, 0.016);
        expect(w.dl.bodies).toHaveLength(1);
    });

    it('a corpse (hp 0) is drawn grey and opaque, with no ring, name or bars, and cannot be picked', () => {
        const w = world();
        w.state.world.addNpc(npc(-1, 1050, 1000, { hp: 0, maxHp: 50 }));
        w.state.targeting.setTarget(-1, false, false); // a stale selection must not ring a body either
        w.builder.build(w.dl, w.view, 1, 0.016);
        expect(w.dl.bodies).toHaveLength(2);
        const body = w.dl.bodies.find((b) => b.x === 1050);
        expect(body.tint).toBe(0x8c8c8c);
        expect(body.alpha).toBe(1);
        expect(w.dl.markers.filter((m) => m.kind === Marker.RING)).toHaveLength(1); // only the local player's
        expect(w.dl.plates.some((p) => p.text === 'Npc1')).toBe(false);
        expect(w.registry.npcs[0].pickable).toBe(false);
    });

    it('the same NPC drawn alive again (respawn) is a normal pickable body', () => {
        const w = world();
        const m = npc(-1, 1050, 1000, { hp: 0, maxHp: 50 });
        w.state.world.addNpc(m);
        w.builder.build(w.dl, w.view, 1, 0.016);
        m.setHp(50);
        w.builder.build(w.dl, w.view, 2, 0.016);
        const body = w.dl.bodies.find((b) => b.x === 1050);
        expect([body.tint, body.alpha, w.registry.npcs[0].pickable]).toEqual([0xffffff, 1, true]);
        expect(w.dl.plates.some((p) => p.text === 'Npc1')).toBe(true);
    });

    it('other players: flagged and PK names get their colours', () => {
        const w = world();
        const p = new PlayerModel(7, 'Rogue');
        p.pos = { x: 1030, y: 1000 };
        p.stopAt({ x: 1030, y: 1000 });
        p.setFlags(true, false);
        w.state.world.getOrCreatePlayer(7, 'Rogue');
        const model = w.state.world.otherPlayers.get(7);
        model.stopAt({ x: 1030, y: 1000 });
        model.setFlags(true, false);
        w.builder.build(w.dl, w.view, 1, 0.016);
        expect(w.dl.plates.find((q) => q.text === 'Rogue').style.color).toBe(0xc04cff);
        model.setFlags(true, true);
        w.builder.build(w.dl, w.view, 2, 0.016);
        expect(w.dl.plates.find((q) => q.text === 'Rogue').style.color).toBe(0xff3b3b);
    });

    it('one view that throws does not break the frame: it becomes a magenta disc, the failure is counted, the others still draw', () => {
        const w = world();
        const good = npc(-1, 1010, 1040);
        const bad = npc(-2, 1030, 1040);
        w.state.world.addNpc(good);
        w.state.world.addNpc(bad);
        let n = 0;
        const orig = w.builder._npcBody.bind(w.builder);
        w.builder._npcBody = (v, ...rest) => { if (v.model === bad) { n++; throw new Error('halo canvas failed'); } return orig(v, ...rest); };
        expect(() => w.builder.build(w.dl, w.view, 1, 0.016)).not.toThrow();
        expect(n).toBe(1);
        expect(w.builder.stats.failures).toBe(1);
        expect(w.builder.stats.lastError).toMatch(/halo canvas failed/);
        expect(w.dl.bodies).toHaveLength(3); // self + good + the stand-in
        expect(w.dl.bodies.some((b) => b.frame.includes('disc9') || b.frame.startsWith('disc'))).toBe(true);
        expect(w.dl.plates.some((p) => p.text === 'Npc2')).toBe(true);
    });

    it('a failing emit stage is skipped, the other stages still run', () => {
        const w = world();
        w.state.selfPlayer.name = 'Hero';
        w.builder._emitFlashes = () => { throw new Error('flash stage exploded'); };
        expect(() => w.builder.build(w.dl, w.view, 1, 0.016)).not.toThrow();
        expect(w.builder.stats.failures).toBe(1);
        expect(w.dl.bodies).toHaveLength(1);
        expect(w.dl.plates.some((p) => p.text === 'Hero')).toBe(true);
    });

});
