import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseSpriteSet } from '../../src/world/spriteSetDef.js';
import { ActorAnimator, AnimInput, State, bobAt, cycleRate, idlePhaseOffset, isWalking } from '../../src/world/actorAnimator.js';
import { ringRadius } from '../../src/logic/tokenSizing.js';

const here = dirname(fileURLToPath(import.meta.url));
const warlordJson = JSON.parse(readFileSync(join(here, '../../../shared/sprites/warlord/set.json'), 'utf8'));
const warlord = () => parseSpriteSet(warlordJson, '/sprites/warlord/').def;
// The shipped Warlord is ONE row (frames + client mirror). The sector-table behaviour of a multi-row set is tested on the same set with the
// old S / E / N rows (a 3-row atlas of the same cells: the parser does not read the PNG).
const threeRowJson = JSON.parse(JSON.stringify(warlordJson));
threeRowJson.face.stored = ['S', 'E', 'N'];
threeRowJson.sheets[0].size = [512, 336];
const warlord3 = () => parseSpriteSet(threeRowJson, '/sprites/warlord/').def;

describe('parseSpriteSet (the shipped Warlord)', () => {
    it('parses and exposes the contract numbers', () => {
        const { def, errors } = parseSpriteSet(warlordJson, '/sprites/warlord/');
        expect(errors).toEqual([]);
        expect(def.cellW).toBe(128);
        expect(def.cellH).toBe(112);
        expect(def.pivotX).toBe(64);
        expect(def.pivotY).toBe(104);
        expect(def.pick).toEqual({ x: -31, y: 0, w: 62, h: 99 });
        expect(def.plateHeight).toBe(73);
        expect(def.footprintPx(ringRadius)).toBe(31);
        expect(def.sheets[0].url).toMatch(/^\/sprites\/warlord\/warlord\.[0-9a-f]{8}\.png$/);
        expect([def.sheets[0].w, def.sheets[0].h]).toEqual([512, 112]);
        expect(def.stored).toEqual(['E']);
        expect(def.isOneRow()).toBe(true);
        expect(warlord3().isOneRow()).toBe(false);
        expect(def.poseCells.get('walk')).toEqual({ sheet: 0, col: 1 });
        expect(def.clip('attack').strike).toBe(1);
    });

    it('computes the S / E / N direction table of a multi-row set by the nearest-exact rule (ties go +1)', () => {
        const d = warlord3();
        // Sectors 0 S, 1 SE, 2 E, 3 NE, 4 N, 5 NW, 6 W, 7 SW; stored rows S 0, E 1, N 2; W = E mirrored.
        // Exact: S(0) E(2) N(4) W(6). SE: S vs E tie -> E. NE: E vs N tie -> N. NW: N vs W tie -> W. SW: W vs S tie -> S.
        const expectedRow = [0, 1, 1, 2, 2, 1, 1, 0];
        const expectedMirror = [0, 0, 0, 0, 0, 1, 1, 0];
        for (let s = 0; s < 8; s++) {
            expect(d.rowOf(s), `row ${s}`).toBe(expectedRow[s]);
            expect(d.mirroredOf(s), `mirror ${s}`).toBe(expectedMirror[s]);
        }
    });

    it('refuses a broken set with a rule id', () => {
        const bad = JSON.parse(JSON.stringify(warlordJson));
        bad.pivot = [60, 104];
        const r = parseSpriteSet(bad, '');
        expect(r.def).toBeNull();
        expect(r.errors.some((e) => e.startsWith('R4'))).toBe(true);
        const noIdle = JSON.parse(JSON.stringify(warlordJson));
        delete noIdle.clips.idle;
        expect(parseSpriteSet(noIdle, '').errors.some((e) => e.startsWith('R8'))).toBe(true);
    });
});

const rad = (deg) => (deg * Math.PI) / 180;

function input(over = {}) {
    const i = new AnimInput();
    i.actorId = 1;
    return Object.assign(i, over);
}

describe('ActorAnimator', () => {
    it('idles facing the viewer when it never moved', () => {
        const a = new ActorAnimator();
        a.update(warlord3(), input({ nowMs: 1000 }), 0.016);
        expect(a.state).toBe(State.IDLE);
        expect(a.sector).toBe(0);
        expect(a.row).toBe(0);
        expect(a.mirrored).toBe(false);
        expect(a.clip).toBe('idle');
        expect(a.column).toBe(0);
    });

    it('picks the row and mirroring of a multi-row set from the heading (W = E mirrored)', () => {
        const a = new ActorAnimator();
        a.update(warlord3(), input({ headingX: -1, headingY: 0 }), 0.016);
        expect(a.sector).toBe(6);
        expect(a.row).toBe(1);
        expect(a.mirrored).toBe(true);
        a.update(warlord3(), input({ headingX: 0, headingY: -1 }), 0.016);
        expect(a.sector).toBe(4);
        expect(a.row).toBe(2);
        expect(a.mirrored).toBe(false);
        // 1.5 degrees off straight down is still the S sector: the sector table is untouched by the one-row rule.
        const b = new ActorAnimator();
        b.update(warlord3(), input({ headingX: Math.sin(rad(-1.5)), headingY: Math.cos(rad(-1.5)) }), 0.016);
        expect([b.sector, b.row, b.mirrored]).toEqual([0, 0, false]);
    });

    describe('a one-row set (frames + mirror)', () => {
        // A heading `deg` degrees off the vertical screen axis: to the right for deg > 0, to the left for deg < 0; down = toward the viewer.
        const off = (deg, up = false) => ({ headingX: Math.sin(rad(deg)), headingY: up ? -Math.cos(rad(deg)) : Math.cos(rad(deg)) });

        it('is flipped by the horizontal heading, not the sector table, and has no sector', () => {
            const d = warlord();
            const a = new ActorAnimator();
            expect(a.update(d, input({ nowMs: 1000 }), 0.016)).toBe(true);
            expect([a.row, a.sector, a.mirrored]).toEqual([0, -1, false]);
            a.update(d, input({ headingX: 1, headingY: 0 }), 0.016);
            expect([a.row, a.mirrored]).toEqual([0, false]);
            expect(a.update(d, input({ headingX: -1, headingY: 0 }), 0.016)).toBe(true);
            expect([a.row, a.sector, a.mirrored]).toEqual([0, -1, true]);
            a.update(d, input({ headingX: -1, headingY: -1 }), 0.016);
            expect(a.mirrored).toBe(true);
            a.update(d, input({ headingX: 1, headingY: 1 }), 0.016);
            expect(a.mirrored).toBe(false);
        });

        it("keeps its facing within 1 degree of straight up or down (the owner's rule) and switches beyond it", () => {
            const d = warlord();
            const a = new ActorAnimator();
            a.update(d, input({ headingX: -1, headingY: 0 }), 0.016);
            expect(a.mirrored).toBe(true);
            expect(a.update(d, input({ headingX: 0, headingY: 1 }), 0.016)).toBe(false);
            expect(a.update(d, input({ headingX: 0, headingY: -1 }), 0.016)).toBe(false);
            expect(a.update(d, input(off(0.5)), 0.016)).toBe(false);
            expect(a.mirrored).toBe(true);
            expect(a.update(d, input(off(1.5)), 0.016)).toBe(true);
            expect(a.mirrored).toBe(false);
            a.update(d, input(off(-0.5, true)), 0.016);
            expect(a.mirrored).toBe(false);
            a.update(d, input(off(-1.5, true)), 0.016);
            expect(a.mirrored).toBe(true);
            // No heading keeps it.
            expect(a.update(d, input({ headingX: 0, headingY: 0 }), 0.016)).toBe(false);
            expect(a.mirrored).toBe(true);
        });

        it('keeps the clips and forgets the mirror on reset', () => {
            const d = warlord();
            const a = new ActorAnimator();
            a.update(d, input({ isMoving: true, destX: 100, finalDestX: 100, arrivalMs: 1e9, nowMs: 1000, speedPxS: 55, headingX: -1 }), 0.1);
            expect([a.clip, a.row, a.mirrored]).toEqual(['walk', 0, true]);
            a.reset();
            expect(a.mirrored).toBe(false);
        });
    });

    it('priority: cast beats walk; a missing gather / hit clip skips its state', () => {
        const a = new ActorAnimator();
        const d = warlord();
        const walking = { isMoving: true, destX: 100, destY: 0, finalDestX: 100, finalDestY: 0, arrivalMs: 5000, nowMs: 1000, speedPxS: 55 };
        a.update(d, input(walking), 0.016);
        expect(a.state).toBe(State.LOCOMOTION);
        expect(a.clip).toBe('walk');
        a.update(d, input({ ...walking, channelProgress: 0.5, lastHitMs: 990 }), 0.016);
        expect(a.state).toBe(State.LOCOMOTION);
        a.update(d, input({ ...walking, castProgress: 0.5, castEndMs: 1500 }), 0.016);
        expect(a.state).toBe(State.CAST);
        expect(a.clip).toBe('attack');
    });

    it('holds the wind-up while the timer runs, shows the strike at cast end for 250 ms, then falls back', () => {
        const a = new ActorAnimator();
        const d = warlord();
        a.update(d, input({ castProgress: 0.7, castEndMs: 2000, nowMs: 1800 }), 0.016);
        expect(a.frame).toBe(0);
        expect(a.column).toBe(d.poseCells.get('windup').col);
        a.update(d, input({ castProgress: -1, castEndMs: 2000, nowMs: 2000 }), 0.016);
        expect(a.frame).toBe(1);
        expect(a.column).toBe(d.poseCells.get('strike').col);
        a.update(d, input({ castProgress: -1, castEndMs: 2000, nowMs: 2249 }), 0.016);
        expect(a.state).toBe(State.CAST);
        a.update(d, input({ castProgress: -1, castEndMs: 2000, nowMs: 2260 }), 0.016);
        expect(a.state).toBe(State.IDLE);
    });

    it('a dash flies in the strike pose for the whole run and finishes the attack clip when the run ends', () => {
        const a = new ActorAnimator();
        const d = warlord();
        // Charge: the cast ends the moment the run starts (castEnd 2000); the actor then travels until 2600.
        const run = { castDash: true, castProgress: -1, castEndMs: 2000, isMoving: true, destX: 300, finalDestX: 300, arrivalMs: 2600, speedPxS: 500 };
        a.update(d, input({ ...run, nowMs: 2000 }), 0.016);
        expect([a.state, a.clip, a.frame]).toEqual([State.CAST, 'attack', 1]);
        expect(a.column).toBe(d.poseCells.get('strike').col);
        // Well past the usual 250 ms strike hold it is still the attack, not the run.
        a.update(d, input({ ...run, nowMs: 2400 }), 0.016);
        expect([a.state, a.clip, a.frame]).toEqual([State.CAST, 'attack', 1]);
        // The last frame of the run is at 2590; the run is over once the actor stood still for the gap between two hops (120 ms): the strike pose is
        // then held for 250 ms, then it falls back to idle.
        a.update(d, input({ ...run, nowMs: 2590 }), 0.016);
        const landed = { ...run, isMoving: false };
        a.update(d, input({ ...landed, nowMs: 2650 }), 0.016);
        expect([a.state, a.frame]).toEqual([State.CAST, 1]);
        a.update(d, input({ ...landed, nowMs: 2720 }), 0.016);
        expect([a.state, a.frame]).toEqual([State.CAST, 1]);
        a.update(d, input({ ...landed, nowMs: 2960 }), 0.016);
        expect([a.state, a.frame]).toEqual([State.CAST, 1]);
        a.update(d, input({ ...landed, nowMs: 3000 }), 0.016);
        expect(a.state).toBe(State.IDLE);
    });

    it('walking again right after a dash landed is the walk cycle, not the strike pose', () => {
        const a = new ActorAnimator();
        const d = warlord();
        const run = { castDash: true, castProgress: -1, castEndMs: 2000, isMoving: true, destX: 300, finalDestX: 300, arrivalMs: 2600, speedPxS: 500 };
        a.update(d, input({ ...run, nowMs: 2590 }), 0.016);
        // The run is over (stood still past the hop gap), then the player walks off within the 3 s dash window.
        a.update(d, input({ ...run, isMoving: false, nowMs: 2650 }), 0.016);
        a.update(d, input({ ...run, isMoving: false, nowMs: 2720 }), 0.016);
        const walking = { castDash: true, castProgress: -1, castEndMs: 2000, isMoving: true, destX: 500, finalDestX: 500, arrivalMs: 1e9, speedPxS: 55 };
        a.update(d, input({ ...walking, nowMs: 3100 }), 0.016); // past the strike hold of the landing
        expect([a.state, a.clip]).toEqual([State.LOCOMOTION, 'walk']);
        a.update(d, input({ ...walking, nowMs: 3500 }), 0.016);
        expect([a.state, a.clip]).toEqual([State.LOCOMOTION, 'walk']);
        // A new charge (a new castEnd) flies in the strike pose again.
        a.update(d, input({ ...run, castEndMs: 3600, arrivalMs: 4200, nowMs: 3650 }), 0.016);
        expect([a.state, a.clip, a.frame]).toEqual([State.CAST, 'attack', 1]);
    });

    it('a dash with no distance to run (already at the target) just shows the usual strike pose', () => {
        const a = new ActorAnimator();
        const d = warlord();
        a.update(d, input({ castDash: true, castProgress: -1, castEndMs: 2000, nowMs: 2050 }), 0.016);
        expect([a.state, a.frame]).toEqual([State.CAST, 1]);
        a.update(d, input({ castDash: true, castProgress: -1, castEndMs: 2000, nowMs: 2300 }), 0.016);
        expect(a.state).toBe(State.IDLE);
    });

    it('keeps walking between legs and stops at the predicted arrival of the final leg', () => {
        expect(isWalking(true, 10, 0, 50, 0, 1000, 2000)).toBe(true);
        expect(isWalking(true, 50, 0, 50, 0, 1000, 2000)).toBe(false);
        expect(isWalking(true, 50, 0, 50, 0, 3000, 2000)).toBe(true);
        expect(isWalking(false, 50, 0, 50, 0, 3000, 2000)).toBe(false);
    });

    it('scales the walk cycle with speed inside 0.5..2 and bobs while walking', () => {
        expect(cycleRate(55, 55)).toBe(1);
        expect(cycleRate(5, 55)).toBe(0.5);
        expect(cycleRate(500, 55)).toBe(2);
        expect(cycleRate(30, 0)).toBe(1);
        expect(bobAt(3, 0)).toBe(0);
        expect(bobAt(3, 0.5)).toBe(3);
        const a = new ActorAnimator();
        const d = warlord();
        const walking = { isMoving: true, destX: 100, destY: 0, finalDestX: 100, finalDestY: 0, arrivalMs: 1e9, nowMs: 1000, speedPxS: 55 };
        const bobs = [];
        for (let i = 0; i < 100; i++) { a.update(d, input(walking), 0.01); bobs.push(a.bobPx); }
        expect(Math.max(...bobs)).toBeGreaterThan(2);
        expect(a.swayRad).not.toBeNaN();
    });

    it('idle phases differ per actor id and are repeatable', () => {
        expect(idlePhaseOffset(1)).toBeCloseTo(0.618034, 5);
        expect(idlePhaseOffset(1)).toBe(idlePhaseOffset(1));
        expect(idlePhaseOffset(2)).not.toBe(idlePhaseOffset(1));
    });

    it('is deterministic and reset forgets everything', () => {
        const run = () => {
            const a = new ActorAnimator();
            const d = warlord();
            const out = [];
            for (let i = 0; i < 30; i++) {
                a.update(d, input({ isMoving: true, destX: 9, finalDestX: 9, arrivalMs: 1e9, speedPxS: 55, headingX: 1 }), 0.02);
                out.push(a.frame, a.row, a.bobPx);
            }
            return out;
        };
        expect(run()).toEqual(run());
        const a = new ActorAnimator();
        a.update(warlord(), input({ headingX: 1 }), 0.1);
        a.reset();
        expect(a.sector).toBe(-1);
        expect(a.clip).toBe('');
    });
});
