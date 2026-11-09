import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { gradeBitmap, gradeKey, gradePixels, hasNeutralGrade, isValidSetId, parseLook } from '../../src/world/spriteLook.js';
import { parseSpriteSet } from '../../src/world/spriteSetDef.js';
import { SetRuntime, SpriteSets } from '../../src/world/spriteSets.js';
import { NpcModel } from '../../src/model/npcModel.js';
import { GameState } from '../../src/model/gameState.js';
import { createDrawList } from '../../src/render/drawlist.js';
import { WorldView } from '../../src/world/worldSpace.js';
import { ViewRegistry } from '../../src/world/views.js';
import { DrawListBuilder } from '../../src/world/drawListBuilder.js';

const here = dirname(fileURLToPath(import.meta.url));
const wolfJson = JSON.parse(readFileSync(join(here, '../../../shared/sprites/wolf/set.json'), 'utf8'));

describe('parseLook (the NpcSpawn sprite object)', () => {
    it('a set alone is neutral', () => {
        const look = parseLook({ set: 'wolf' });
        expect(look).toEqual({ scale: 1, brightness: 1, contrast: 1, hue: 0 });
        expect(hasNeutralGrade(look)).toBe(true);
        expect(gradeKey(look)).toBe('');
    });

    it('reads the four numbers, wraps the hue and clamps what cannot be drawn', () => {
        expect(parseLook({ scale: 0.7, brightness: 1.15, contrast: 0.9, hue: 150 })).toEqual({ scale: 0.7, brightness: 1.15, contrast: 0.9, hue: 150 });
        expect(parseLook({ hue: -90 }).hue).toBe(270);
        expect(parseLook({ hue: 450 }).hue).toBe(90);
        const wild = parseLook({ scale: 0, brightness: 99, contrast: -3 });
        expect([wild.scale, wild.brightness, wild.contrast]).toEqual([0.05, 4, 0]);
        expect(parseLook({ scale: 50 }).scale).toBe(4);
        expect(parseLook({ scale: 'big', hue: null })).toEqual({ scale: 1, brightness: 1, contrast: 1, hue: 0 });
        for (const bad of [null, undefined, 'wolf', 5, []]) expect(parseLook(bad)).toBeNull();
    });

    it('a size alone leaves the colours alone; a colour change has its own key', () => {
        expect(hasNeutralGrade(parseLook({ scale: 1.3 }))).toBe(true);
        expect(gradeKey(parseLook({ brightness: 0.75 }))).not.toBe(gradeKey(parseLook({ brightness: 0.8 })));
        expect(gradeKey(parseLook({ brightness: 0.75, scale: 2 }))).toBe(gradeKey(parseLook({ brightness: 0.75 })));
    });

    it('set ids follow the format rule', () => {
        for (const ok of ['wolf', 'warlord', 'a_b9']) expect(isValidSetId(ok)).toBe(true);
        for (const bad of ['', '..', '../x', 'a/b', 'Wolf', 'w', 5, null]) expect(isValidSetId(bad)).toBe(false);
    });
});

describe('gradePixels', () => {
    const px = (r, g, b, a = 255) => new Uint8ClampedArray([r, g, b, a]);

    it('does nothing for a neutral look', () => {
        const d = px(10, 120, 250, 77);
        gradePixels(d, parseLook({ set: 'wolf' }));
        expect([...d]).toEqual([10, 120, 250, 77]);
    });

    it('brightness darkens and lightens, alpha stays', () => {
        const dark = px(200, 150, 100, 90);
        gradePixels(dark, parseLook({ brightness: 0.5 }));
        expect(dark[0]).toBeLessThan(200);
        expect(dark[3]).toBe(90);
        const light = px(100, 100, 100);
        gradePixels(light, parseLook({ brightness: 1.5 }));
        expect(light[0]).toBeGreaterThan(100);
    });

    it('zero contrast makes a flat grey, more contrast pushes away from mid grey', () => {
        const flat = px(250, 40, 130);
        gradePixels(flat, parseLook({ contrast: 0 }));
        expect(flat[0]).toBe(flat[1]);
        expect(flat[1]).toBe(flat[2]);
        const hard = px(200, 60, 120);
        gradePixels(hard, parseLook({ contrast: 2 }));
        expect(hard[0]).toBeGreaterThan(200);
        expect(hard[1]).toBeLessThan(60);
    });

    it('a hue turn of 120 degrees sends red to green and a turn of 360 changes nothing; greys stay grey', () => {
        const red = px(220, 20, 20);
        gradePixels(red, parseLook({ hue: 120 }));
        expect(red[1]).toBeGreaterThan(red[0]);
        expect(red[1]).toBeGreaterThan(red[2]);
        const grey = px(90, 90, 90);
        gradePixels(grey, parseLook({ hue: 77 }));
        expect([grey[0], grey[1], grey[2]]).toEqual([90, 90, 90]);
        const same = px(33, 99, 201);
        gradePixels(same, parseLook({ hue: 360, brightness: 1.0001 }));
        expect([same[0], same[1], same[2]].map((v, i) => Math.abs(v - [33, 99, 201][i]) <= 1)).toEqual([true, true, true]);
    });
});

describe('gradeBitmap', () => {
    function fakeCanvas(w, h) {
        const data = new Uint8ClampedArray(w * h * 4).fill(0);
        const ctx = {
            drawImage: (src) => data.set(src.data),
            getImageData: () => ({ data, width: w, height: h }),
            putImageData: (img) => data.set(img.data),
        };
        return { width: w, height: h, getContext: () => ctx, data };
    }
    const source = (r, g, b) => ({ width: 2, height: 1, data: new Uint8ClampedArray([r, g, b, 255, r, g, b, 255]) });

    it('hands back the same bitmap for a neutral look and a graded copy otherwise', () => {
        const src = source(200, 100, 50);
        expect(gradeBitmap(src, parseLook({ scale: 2 }), fakeCanvas)).toBe(src);
        const out = gradeBitmap(src, parseLook({ brightness: 0.5 }), fakeCanvas);
        expect(out).not.toBe(src);
        expect([out.width, out.height]).toEqual([2, 1]);
        expect(out.data[0]).toBeLessThan(200);
        expect(src.data[0]).toBe(200); // the source is not touched
    });
});

describe('SpriteSets.forId (the set the server names)', () => {
    function setup() {
        const sheets = [];
        const renderer = { registerSheet: (id, bitmap, frames) => sheets.push({ id, bitmap, frames }) };
        const fetched = [];
        const fetchFn = async (url) => { fetched.push(url); return { ok: true, json: async () => wolfJson }; };
        const loaded = [];
        const loadImage = async (url) => { loaded.push(url); return { width: 512, height: 112, data: new Uint8ClampedArray(512 * 112 * 4).fill(120) }; };
        const makeCanvas = (w, h) => {
            const data = new Uint8ClampedArray(w * h * 4);
            const ctx = { drawImage: (s) => data.set(s.data), getImageData: () => ({ data }), putImageData: (img) => data.set(img.data) };
            return { width: w, height: h, getContext: () => ctx, data };
        };
        const sets = new SpriteSets(renderer, 'http://static', { fetchFn, loadImage, makeCanvas, log: { warn() {} } });
        return { sets, sheets, fetched, loaded };
    }
    const settle = () => new Promise((r) => setTimeout(r, 0));

    it('loads /sprites/<id>/set.json directly (no index) and registers the cells', async () => {
        const { sets, sheets, fetched } = setup();
        expect(sets.forId('wolf', null)).toBeNull();
        await settle();
        const rt = sets.forId('wolf', null);
        expect(rt && rt.ready).toBe(true);
        expect(fetched).toEqual(['http://static/sprites/wolf/set.json']);
        expect(sheets.map((s) => s.id)).toEqual(['set:wolf:0']);
        expect(rt.frameId(0, 1, 0)).toBe('set:wolf:0:1:0');
        expect(sets.forId('wolf', null)).toBe(rt);
        expect(fetched).toHaveLength(1);
    });

    it('a graded look is its own copy of the sheets; the same colours share it, a new scale needs none', async () => {
        const { sets, sheets, loaded } = setup();
        const dark = parseLook({ brightness: 0.75, hue: 150, scale: 1.15 });
        sets.forId('wolf', null);
        sets.forId('wolf', dark);
        await settle();
        const plain = sets.forId('wolf', null);
        const graded = sets.forId('wolf', dark);
        expect(graded).not.toBe(plain);
        expect(graded.frameId(0, 0, 0)).not.toBe(plain.frameId(0, 0, 0));
        expect(sheets.map((s) => s.id)).toEqual(['set:wolf:0', `set:wolf${gradeKey(dark)}:0`]);
        expect(sheets[1].bitmap.data[0]).not.toBe(sheets[0].bitmap.data[0]);
        expect(sets.forId('wolf', parseLook({ brightness: 0.75, hue: 150, scale: 0.7 }))).toBe(graded); // same colours, any scale
        expect(loaded).toHaveLength(2);
    });

    it('an id that is not a set id loads nothing', async () => {
        const { sets, fetched } = setup();
        expect(sets.forId('../x', null)).toBeNull();
        await settle();
        expect(fetched).toEqual([]);
    });

    it('a failed download is null and is not tried every frame', async () => {
        const warnings = [];
        const sets = new SpriteSets({ registerSheet() {} }, '', { fetchFn: async () => ({ ok: false, status: 404 }), log: { warn: (m) => warnings.push(m) } });
        expect(sets.forId('wolf', null)).toBeNull();
        await settle();
        expect(sets.forId('wolf', null)).toBeNull();
        await settle();
        expect(warnings).toHaveLength(1);
    });
});

describe('NpcModel.fromSpawn sprite', () => {
    const spawn = (extra) => NpcModel.fromSpawn({ objectId: -5, name: 'Wolf', hp: 40, maxHp: 40, kind: 'Monster', pos: { x: 1, y: 2 }, ...extra });

    it('names the set and keeps the look', () => {
        const npc = spawn({ sprite: { set: 'wolf', scale: 0.7, brightness: 1.15, contrast: 0.9, hue: 0 } });
        expect(npc.spriteSetId).toBe('wolf');
        expect(npc.spriteLook).toEqual({ scale: 0.7, brightness: 1.15, contrast: 0.9, hue: 0 });
    });

    it('has none without a usable sprite', () => {
        for (const extra of [{}, { sprite: null }, { sprite: { set: '' } }, { sprite: { set: '../evil' } }, { sprite: { set: 5 } }, { sprite: 'wolf' }]) {
            const npc = spawn(extra);
            expect([npc.spriteSetId, npc.spriteLook]).toEqual(['', null]);
        }
    });
});

describe('DrawListBuilder with a named set', () => {
    const frames = { disc: (r) => ({ id: `disc${Math.round(r)}`, w: 2 * Math.round(r), h: 2 * Math.round(r) }), stump: () => ({ id: 'stump', w: 6, h: 10 }), shot: () => ({ id: 'shot', w: 4, h: 4 }), glyph: () => ({ id: 'glyph', w: 20, h: 20 }) };
    const def = parseSpriteSet(wolfJson, '/sprites/wolf/').def;
    const runtime = new SetRuntime(def);
    runtime.ids[0] = runtime.ids[0].map((_, i) => `wolf:${i}`);
    runtime.ready = true;

    function build(npcOver, sets) {
        const state = new GameState();
        state.beginSession(1);
        state.selfPlayer.stopAt({ x: 1000, y: 1000 });
        const registry = new ViewRegistry(state);
        registry.bind();
        const builder = new DrawListBuilder({ state, registry, frames, sets });
        builder.bind();
        const n = new NpcModel(-1, 'Wolf');
        n.kind = 'Monster';
        n.pos = { x: 1000, y: 1000 };
        Object.assign(n, npcOver);
        state.world.addNpc(n);
        const view = new WorldView();
        view.resize(560, 420);
        view.set(1000, 1000, 1);
        const dl = createDrawList();
        builder.build(dl, view, 10000, 0.016);
        return { dl, builder, registry };
    }

    it('draws the set the server named even though the NPC has no art link, at the NPC\'s scale', () => {
        const asked = [];
        const sets = { forId: (id, look) => { asked.push([id, look]); return runtime; }, forLink: () => { throw new Error('the art link is not asked for'); } };
        const look = parseLook({ scale: 0.5, brightness: 0.8 });
        const { registry, dl } = build({ spriteSetId: 'wolf', spriteLook: look }, sets);
        expect(asked.at(-1)).toEqual(['wolf', look]);
        const v = registry.npcs.find((x) => x.model.id === -1);
        expect(v.frame.startsWith('wolf:')).toBe(true);
        expect(v.scale).toBeCloseTo(def.scale * 0.5);
        expect(dl.bodies.some((b) => b.frame === v.frame && Math.abs(b.scale - def.scale * 0.5) < 1e-9)).toBe(true); // the renderer draws it at that scale
        expect(v.pickW).toBeCloseTo(def.pick.w * 0.5);
        expect(v.pickH).toBeCloseTo(def.pick.h * 0.5);
        expect(v.plateHeight).toBeCloseTo(def.plateHeight * 0.5);
        expect(v.ringR).toBeCloseTo(def.footprintPx((w) => w) * 0.5);
    });

    it('without a look the set is drawn as made', () => {
        const sets = { forId: () => runtime, forLink: () => null };
        const { registry } = build({ spriteSetId: 'wolf', spriteLook: null }, sets);
        const v = registry.npcs.find((x) => x.model.id === -1);
        expect(v.pickW).toBe(def.pick.w);
        expect(v.plateHeight).toBe(def.plateHeight);
    });

    it('keeps the static path (a disc here) while the named set is still loading', () => {
        const sets = { forId: () => null, forLink: () => null };
        const { registry } = build({ spriteSetId: 'wolf', spriteLook: parseLook({ scale: 2 }) }, sets);
        const v = registry.npcs.find((x) => x.model.id === -1);
        expect(v.frame.startsWith('disc')).toBe(true);
        expect(v.scale).toBe(1);
    });
});
