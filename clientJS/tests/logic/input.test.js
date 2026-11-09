import { describe, it, expect, beforeEach } from 'vitest';
import { StickGesture, NO_POINTER } from '../../src/logic/stickGesture.js';
import { MoveInput } from '../../src/logic/moveInput.js';
import * as StickMath from '../../src/logic/stickMath.js';
import { PinchTracker, PinchState, JITTER_PX } from '../../src/logic/pinchTracker.js';
import { pick } from '../../src/logic/targetPicker.js';
import { WorldModel } from '../../src/model/worldModel.js';
import { NpcModel } from '../../src/model/npcModel.js';
import { GroundItemModel } from '../../src/model/groundItemModel.js';
import { ResourceNodeModel } from '../../src/model/resourceNodeModel.js';

const v = (x, y) => ({ x, y });
const near = (a, b, eps = 1e-5) => expect(Math.abs(a - b)).toBeLessThan(eps);

describe('StickGesture', () => {
    it('is zero until a pointer presses', () => {
        const g = new StickGesture(80, 0.15);
        expect(g.isActive()).toBe(false);
        expect(g.value()).toEqual(v(0, 0));
        expect(g.owner()).toBe(NO_POINTER);
    });

    it('press, drag, release follow the owner', () => {
        const g = new StickGesture(80, 0.15);
        expect(g.press(0, v(0, -80))).toBe(true);
        near(g.value().x, 0);
        near(g.value().y, -1);
        expect(g.drag(0, v(80, 0))).toBe(true);
        near(g.value().x, 1);
        expect(g.release(0)).toBe(true);
        expect(g.isActive()).toBe(false);
        expect(g.value()).toEqual(v(0, 0));
    });

    it('the ring clamps the offset', () => {
        const g = new StickGesture(80, 0.15);
        g.press(0, v(300, 0));
        near(g.knobOffset().x, 80, 1e-4);
        near(Math.hypot(g.value().x, g.value().y), 1);
        g.drag(0, v(-1000, 1000));
        near(Math.hypot(g.knobOffset().x, g.knobOffset().y), 80, 1e-3);
    });

    it('the dead zone is cut out and the rest rescaled', () => {
        const g = new StickGesture(100, 0.2);
        g.press(0, v(15, 0));
        expect(g.value()).toEqual(v(0, 0));
        g.drag(0, v(19, 0));
        expect(g.value()).toEqual(v(0, 0));
        g.drag(0, v(60, 0));
        near(Math.hypot(g.value().x, g.value().y), (0.6 - 0.2) / 0.8);
        near(g.value().y, 0);
        g.drag(0, v(100, 0));
        near(g.value().x, 1);
    });

    it('has a single owner', () => {
        const g = new StickGesture();
        expect(g.press(2, v(50, 0))).toBe(true);
        expect(g.press(3, v(0, 50))).toBe(false);
        expect(g.press(2, v(0, 50))).toBe(false);
        expect(g.owner()).toBe(2);
        expect(g.drag(3, v(0, -80))).toBe(false);
        expect(g.knobOffset()).toEqual(v(50, 0));
    });

    it('ignores a release from a pointer that does not own it; cancel drops it whoever owns it', () => {
        const g = new StickGesture();
        g.press(5, v(60, 0));
        expect(g.release(0)).toBe(false);
        expect(g.isActive()).toBe(true);
        expect(g.release(5)).toBe(true);
        expect(g.release(5)).toBe(false);
        g.press(1, v(70, 0));
        g.cancel();
        expect(g.isActive()).toBe(false);
        expect(g.value()).toEqual(v(0, 0));
        expect(g.press(4, v(0, 70))).toBe(true);
    });

    it('does not alias the offset it was given', () => {
        const g = new StickGesture(100, 0);
        const o = v(50, 0);
        g.press(0, o);
        o.x = 0;
        expect(g.knobOffset().x).toBe(50);
    });
});

describe('MoveInput', () => {
    it('starts idle', () => {
        const m = new MoveInput();
        expect(m.vector()).toEqual(v(0, 0));
        expect(m.isActive()).toBe(false);
    });

    it('keys give a unit axis and a normalised diagonal', () => {
        const m = new MoveInput();
        m.setKeys(1, 0);
        expect(m.vector()).toEqual(v(1, 0));
        m.setKeys(0, -1);
        expect(m.vector()).toEqual(v(0, -1));
        m.setKeys(1, 1);
        near(Math.hypot(m.vector().x, m.vector().y), 1);
        near(m.vector().x, m.vector().y);
        expect(m.isActive()).toBe(true);
    });

    it('opposing keys cancel', () => {
        expect(MoveInput.keysAxis(true, true)).toBe(0);
        expect(MoveInput.keysAxis(true, false)).toBe(-1);
        expect(MoveInput.keysAxis(false, true)).toBe(1);
        expect(MoveInput.keysAxis(false, false)).toBe(0);
        const m = new MoveInput();
        m.setKeys(MoveInput.keysAxis(true, true), MoveInput.keysAxis(false, true));
        expect(m.vector()).toEqual(v(0, 1));
    });

    it('the pad wins over keys while it is deflected', () => {
        const m = new MoveInput();
        m.setKeys(1, 0);
        m.setPad(v(0, -0.5));
        expect(m.vector()).toEqual(v(0, -0.5));
        m.setPad(v(0, 0));
        expect(m.vector()).toEqual(v(1, 0));
    });

    it('clamps the pad to unit length', () => {
        const m = new MoveInput();
        m.setPad(v(3, 4));
        near(Math.hypot(m.vector().x, m.vector().y), 1);
    });

    it("'changed' fires only when the effective vector changes", () => {
        const m = new MoveInput();
        const seen = [];
        m.on('changed', (vec) => seen.push(vec));
        m.setKeys(1, 0);
        m.setKeys(1, 0);
        expect(seen.length).toBe(1);
        m.setPad(v(0, 1));
        expect(seen.length).toBe(2);
        m.setKeys(-1, 0);
        expect(seen.length).toBe(2);
        m.setPad(v(0, 0));
        expect(seen.length).toBe(3);
        expect(seen[2]).toEqual(v(-1, 0));
    });

    it('clear forgets every source and is silent when idle', () => {
        const m = new MoveInput();
        const seen = [];
        m.on('changed', (vec) => seen.push(vec));
        m.setKeys(1, 0);
        m.setPad(v(0, 1));
        m.clear();
        expect(m.vector()).toEqual(v(0, 0));
        expect(seen.at(-1)).toEqual(v(0, 0));
        const count = seen.length;
        m.clear();
        m.setPad(v(0, 0));
        m.setKeys(0, 0);
        expect(seen.length).toBe(count);
    });
});

describe('StickMath', () => {
    it('server degrees follow the server compass', () => {
        expect(StickMath.serverDegrees(v(1, 0))).toBe(0);
        expect(StickMath.serverDegrees(v(0, 1))).toBe(90);
        expect(StickMath.serverDegrees(v(-1, 0))).toBe(180);
        expect(StickMath.serverDegrees(v(0, -1))).toBe(270);
        expect(StickMath.serverDegrees(v(1, -1))).toBe(315);
        expect(StickMath.serverDegrees(v(1, 1))).toBe(45);
    });

    it('server degrees round and wrap into 0..359 as integers', () => {
        const fromAngle = (deg) => v(Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180));
        expect(StickMath.serverDegrees(fromAngle(10.4))).toBe(10);
        expect(StickMath.serverDegrees(fromAngle(10.6))).toBe(11);
        expect(StickMath.serverDegrees(fromAngle(359.6))).toBe(0);
        for (let deg = 0; deg < 360; deg += 7) {
            const wire = StickMath.serverDegrees(fromAngle(deg));
            expect(Number.isInteger(wire)).toBe(true);
            expect(wire).toBeGreaterThanOrEqual(0);
            expect(wire).toBeLessThanOrEqual(359);
        }
    });

    it('angleBetween takes the short way round', () => {
        near(StickMath.angleBetweenDeg(350, 10), 20);
        near(StickMath.angleBetweenDeg(10, 350), 20);
        near(StickMath.angleBetweenDeg(0, 180), 180);
        near(StickMath.angleBetweenDeg(90, 90), 0);
        near(StickMath.angleBetweenDeg(-90, 270), 0);
    });

    it('shouldSend rules', () => {
        const gap = StickMath.MIN_GAP_MS;
        expect(StickMath.shouldSend(0, 90, 1000, 1000 + gap - 1)).toBe(false);
        expect(StickMath.shouldSend(0, 90, 1000, 1000 + gap)).toBe(true);
        expect(StickMath.shouldSend(0, 5, 1000, 1200)).toBe(false);
        expect(StickMath.shouldSend(0, 6, 1000, 1200)).toBe(true);
        expect(StickMath.shouldSend(359, 3, 1000, 1200)).toBe(false);
        expect(StickMath.shouldSend(10, 10, 1000, 1000 + StickMath.KEEPALIVE_MS - 1)).toBe(false);
        expect(StickMath.shouldSend(10, 10, 1000, 1000 + StickMath.KEEPALIVE_MS)).toBe(true);
        expect(StickMath.shouldSend(0, 0, -Infinity, 5)).toBe(true);
    });

    it('the constants equal Godot stick_math.gd', () => {
        expect([StickMath.TURN_DEG, StickMath.MIN_GAP_MS, StickMath.KEEPALIVE_MS]).toEqual([6, 100, 400]);
    });
});

describe('PinchTracker', () => {
    let t;
    beforeEach(() => { t = new PinchTracker(); });
    const two = (a = v(400, 450), b = v(600, 450)) => { t.press(0, a); t.press(1, b); };

    it('starts idle and one finger is not a pinch', () => {
        expect(t.state()).toBe(PinchState.IDLE);
        expect(t.press(0, v(100, 100))).toBe(false);
        expect(t.state()).toBe(PinchState.ONE);
        expect(t.isPinching()).toBe(false);
        expect(t.isIgnored(0)).toBe(false);
        expect(t.drag(0, v(150, 100))).toBe(false);
        near(t.scale(), 1);
        expect(t.release(0)).toBe(false);
        expect(t.state()).toBe(PinchState.IDLE);
    });

    it('the second finger starts the pinch and takes both fingers', () => {
        t.press(0, v(400, 450));
        expect(t.press(1, v(600, 450))).toBe(true);
        expect(t.state()).toBe(PinchState.PINCHING);
        expect(t.isIgnored(0) && t.isIgnored(1)).toBe(true);
        near(t.scale(), 1);
    });

    it('spreading scales up and pinching scales down', () => {
        two();
        expect(t.drag(1, v(800, 450))).toBe(true);
        near(t.scale(), 2);
        t.drag(0, v(500, 450));
        near(t.scale(), 1.5);
        t.drag(1, v(500, 550));
        near(t.scale(), 0.5);
    });

    it('the distance is straight, not per axis', () => {
        two(v(0, 0), v(300, 400));
        t.drag(1, v(600, 800));
        near(t.scale(), 2);
    });

    it('small jitter does not zoom but a real move follows exactly', () => {
        two();
        t.drag(1, v(600 + JITTER_PX - 1, 450));
        expect(t.scale()).toBe(1);
        t.drag(1, v(600 + JITTER_PX + 8, 450));
        near(t.scale(), (200 + JITTER_PX + 8) / 200);
        t.drag(1, v(605, 450));
        near(t.scale(), 205 / 200);
    });

    it('lifting a finger ends the pinch and leaves the other ignored', () => {
        two();
        t.drag(1, v(800, 450));
        expect(t.release(1)).toBe(true);
        expect(t.isPinching()).toBe(false);
        expect(t.state()).toBe(PinchState.IDLE);
        expect(t.scale()).toBe(1);
        expect(t.isIgnored(0)).toBe(true);
        expect(t.drag(0, v(500, 500))).toBe(false);
        expect(t.release(0)).toBe(true);
        expect(t.isIgnored(0)).toBe(false);
    });

    it('the order of the lifts does not matter; a fresh pair is a new pinch', () => {
        two();
        expect(t.release(0)).toBe(true);
        expect(t.isIgnored(1)).toBe(true);
        expect(t.release(1)).toBe(true);
        expect(t.state()).toBe(PinchState.IDLE);
        expect(t.press(0, v(100, 100))).toBe(false);
        expect(t.press(1, v(300, 100))).toBe(true);
        t.drag(1, v(500, 100));
        near(t.scale(), 2);
    });

    it('a third finger is ignored until it lifts', () => {
        two();
        expect(t.press(2, v(100, 100))).toBe(false);
        expect(t.isIgnored(2)).toBe(true);
        t.drag(2, v(900, 900));
        expect(t.scale()).toBe(1);
        t.drag(1, v(800, 450));
        near(t.scale(), 2);
        expect(t.release(2)).toBe(true);
        expect(t.isPinching()).toBe(true);
        expect(t.isIgnored(2)).toBe(false);
    });

    it('a third finger still down after the pinch ends stays ignored', () => {
        two();
        t.press(2, v(100, 100));
        t.release(0);
        t.release(1);
        expect(t.isIgnored(2)).toBe(true);
        expect(t.release(2)).toBe(true);
        expect(t.state()).toBe(PinchState.IDLE);
    });

    it('unknown fingers and repeated presses are harmless; reset forgets everything', () => {
        expect(t.release(5)).toBe(false);
        expect(t.drag(5, v(1, 1))).toBe(false);
        t.press(0, v(100, 100));
        expect(t.press(0, v(100, 100))).toBe(false);
        expect(t.state()).toBe(PinchState.ONE);
        t.press(1, v(200, 100));
        t.press(2, v(0, 0));
        t.reset();
        expect(t.state()).toBe(PinchState.IDLE);
        expect(t.isIgnored(0) || t.isIgnored(1) || t.isIgnored(2)).toBe(false);
        expect(t.scale()).toBe(1);
    });
});

describe('targetPicker.pick', () => {
    let world;
    beforeEach(() => { world = new WorldModel(); });

    const mob = (id, pos, kind = 'Monster', hp = 10) => {
        const npc = NpcModel.fromSpawn({ objectId: id, name: `N${id}`, hp, maxHp: 10, kind, pos });
        world.addNpc(npc);
        return npc;
    };
    const P = (origin, opts = {}, now = 0) => pick(world, origin, now, opts);
    const O = v(0, 0);

    it('only fights living monsters', () => {
        for (const [i, kind] of ['Civilian', 'Merchant', 'Guard', ''].entries()) mob(-(i + 1), v(10, 0), kind);
        mob(-6, v(10, 0), 'Monster', 0);
        expect(P(O)).toBeNull();
        mob(-7, v(200, 0));
        expect(P(O)).toBe(-7);
    });

    it('never picks players, even flagged / PK / selected / current / attackers', () => {
        const bob = world.getOrCreatePlayer(42, 'Bob');
        bob.stopAt(v(5, 0));
        bob.setFlags(true, true);
        expect(P(O)).toBeNull();
        expect(P(O, { selected: 42, current: 42, attackers: [42] })).toBeNull();
    });

    it('never picks loot or resource nodes', () => {
        world.addGroundItem(GroundItemModel.fromSpawn({ objectId: 9, name: 'Log', pos: v(5, 0) }));
        world.addResourceNode(ResourceNodeModel.fromSpawn({ objectId: 5, name: 'Oak', available: true, pos: v(5, 0) }));
        expect(P(O, { selected: 9, current: 5 })).toBeNull();
    });

    it('takes the nearest by interpolated position', () => {
        mob(-1, v(100, 0));
        const runner = mob(-2, v(500, 0));
        runner.setMove(v(500, 0), v(0, 0), 0, 1000);
        expect(P(O, {}, 0)).toBe(-1);
        expect(P(O, {}, 900)).toBe(-2);
    });

    it('radius edge', () => {
        mob(-1, v(200, 0));
        expect(P(O, { radius: 200 })).toBe(-1);
        expect(P(O, { radius: 199 })).toBeNull();
        expect(P(v(150, 0), { radius: 100 })).toBe(-1);
        expect(P(v(-300, 0), { radius: 100 })).toBeNull();
    });

    it('the blacklist expires', () => {
        mob(-1, v(50, 0));
        mob(-2, v(90, 0));
        expect(P(O, { blacklist: new Map([[-1, 5000]]) }, 1000)).toBe(-2);
        expect(P(O, { blacklist: new Map([[-1, 5000]]) }, 5000)).toBe(-1);
    });

    it('sticks to the current target while it stays valid', () => {
        mob(-1, v(150, 0));
        mob(-2, v(40, 0));
        expect(P(O, { current: -1 })).toBe(-1);
        expect(P(O, { current: -1, radius: 100, currentRadius: 200 })).toBe(-1);
        expect(P(O, { current: -1, radius: 100, currentRadius: 120 })).toBe(-2);
        world.npcs.get(-1).setHp(0);
        expect(P(O, { current: -1 })).toBe(-2);
        world.npcs.get(-1).setHp(10);
        expect(P(O, { current: -1, blacklist: new Map([[-1, 99]]) }, 0)).toBe(-2);
    });

    it('prefers current, then selected, then attackers, then nearest', () => {
        mob(-1, v(30, 0));
        mob(-2, v(100, 0));
        mob(-3, v(160, 0));
        expect(P(O)).toBe(-1);
        expect(P(O, { attackers: [-3, -2] })).toBe(-3);
        expect(P(O, { attackers: [-3], selected: -2 })).toBe(-2);
        expect(P(O, { selected: -3, radius: 150 })).toBe(-1);
        expect(P(O, { attackers: [-9, -3] })).toBe(-3);
        expect(P(O, { selected: -1, current: -3 })).toBe(-3);
    });
});
