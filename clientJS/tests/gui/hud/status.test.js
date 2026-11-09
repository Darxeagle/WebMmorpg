import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createPlayerStatus, GLOW_MS } from '../../../src/gui/hud/playerStatus.js';
import { createTapCounter } from '../../../src/perf/tapCounter.js';
import { makeHudEnv } from './hudEnv.js';

let env;
beforeEach(() => { env = makeHudEnv(); });
afterEach(() => env.dispose());

describe('player status', () => {
    it('is hidden without a player and shows name, level and the three bars once one exists', () => {
        const s = createPlayerStatus({ state: env.state });
        expect(s.widget.visible).toBe(false);
        env.state.beginSession(1);
        const p = env.state.selfPlayer;
        Object.assign(p, { name: 'Tester', level: 5, hp: 40, maxHp: 80, exp: 30, expToNext: 120 });
        p.emit('changed');
        env.frame();
        expect(s.widget.visible).toBe(true);
        expect(s.name.text).toBe('Tester');
        expect(s.level.text).toBe('Lvl 5');
        expect(s.hp.label.text).toBe('40/80');
        expect(s.hp.ratio).toBeCloseTo(0.5);
        expect(s.exp.label.text).toBe('30/120');
    });

    it('at the level cap the exp bar is full and reads MAX; below it the numbers come back', () => {
        const s = createPlayerStatus({ state: env.state });
        env.state.beginSession(1);
        const p = env.state.selfPlayer;
        p.setExperience(5, 30, 120, 10);
        expect(s.exp.label.text).toBe('30/120');
        p.setExperience(10, 0, 0, 10);
        expect(s.exp.label.text).toBe('MAX');
        expect(s.exp.ratio).toBe(1);
        p.setExperience(10, 0, 0); // a later packet without the cap keeps it
        expect(s.exp.label.text).toBe('MAX');
        p.setExperience(4, 10, 50, 0); // the server says "no cap": a bar again
        expect(s.exp.label.text).toBe('10/50');
        expect(s.exp.ratio).toBeCloseTo(0.2);
    });

    it('shows a dash for mana until the first ManaUpdate, then the numbers', () => {
        const s = createPlayerStatus({ state: env.state });
        env.state.beginSession(1);
        expect(s.mp.label.text).toBe('-');
        expect(s.mp.ratio).toBe(0);
        env.state.selfPlayer.setMana(30, 60);
        expect(s.mp.label.text).toBe('30/60');
        expect(s.mp.ratio).toBeCloseTo(0.5);
    });

    it('colours the HP bar by ratio (green, yellow, red)', () => {
        const s = createPlayerStatus({ state: env.state });
        env.state.beginSession(1);
        const p = env.state.selfPlayer;
        const colorAt = (hp) => { p.hp = hp; p.maxHp = 100; p.emit('changed'); return s.hp.fill.color; };
        const full = colorAt(100);
        const mid = colorAt(40);
        const low = colorAt(10);
        expect(new Set([full, mid, low]).size).toBe(3);
    });

    it('writes nothing again when an update changes nothing (no text re-acquired)', () => {
        const s = createPlayerStatus({ state: env.state });
        env.state.beginSession(1);
        env.state.selfPlayer.setMana(10, 20);
        const before = env.renderer.acquires;
        env.state.selfPlayer.emit('changed');
        env.state.selfPlayer.emit('changed');
        expect(env.renderer.acquires).toBe(before);
        expect(s.hp.label.text).toBe('100/100');
    });

    it('a level-up lights the halo and it fades out over about 1.2 s', () => {
        const s = createPlayerStatus({ state: env.state });
        env.state.beginSession(1);
        expect(s.glow.visible).toBe(false);
        env.state.selfPlayer.emit('level_up');
        expect(s.glow.visible).toBe(true);
        expect(s.glow.alpha).toBe(1);
        env.frame(GLOW_MS / 2);
        expect(s.glow.visible).toBe(true);
        expect(s.glow.alpha).toBeCloseTo(0.5, 1);
        env.frame(GLOW_MS);
        expect(s.glow.visible).toBe(false);
        expect(s.glow._updating).toBe(false);
    });

    it('five quick taps on the head open the debug panel', () => {
        let t = 0;
        let opened = 0;
        const s = createPlayerStatus({ state: env.state, onDebugOpen: () => { opened++; }, tapCounter: createTapCounter({ now: () => t }) });
        env.state.beginSession(1);
        for (let i = 0; i < 4; i++) { t += 100; expect(s.head.onPointerDown({})).toBe(true); }
        expect(opened).toBe(0);
        t += 100;
        s.head.onPointerDown({});
        expect(opened).toBe(1);
        t += 2000; // too slow: a fresh run
        s.head.onPointerDown({});
        expect(opened).toBe(1);
    });

    it('hides again when the session is wiped, follows a replaced player and stops listening after dispose', () => {
        const s = createPlayerStatus({ state: env.state });
        env.state.beginSession(1);
        const first = env.state.selfPlayer;
        env.state.beginSession(2);
        first.name = 'Old';
        first.emit('changed');
        expect(s.name.text).not.toBe('Old');
        env.state.endSession();
        expect(s.widget.visible).toBe(false);
        env.state.beginSession(3);
        s.dispose();
        env.state.selfPlayer.name = 'Late';
        env.state.selfPlayer.emit('changed');
        expect(s.widget.destroyed).toBe(true);
    });
});
