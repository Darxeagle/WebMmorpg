// Port of clientGodot/tests/test_session_controls.gd: createControllers wires the stick, the targeting, Auto-attack and
// the Auto-battle link to each other and to the REAL packet handlers, and drives the 5 Hz autopilot from update().
import { describe, it, expect, beforeEach } from 'vitest';
import { createControllers } from '../../src/app/controllers/index.js';
import { registerAllHandlers } from '../../src/app/handlers/index.js';
import { AutoMode, SCHEME_MOUSE, SCHEME_JOYSTICK } from '../../src/model/controlSettings.js';
import { Emitter } from '../../src/core/emitter.js';
import { makeRouter } from '../handlers/harness.js';
import { makeEnv } from './harness.js';

let env;
let net;
let state;
let router;
let c;

beforeEach(() => {
    env = makeEnv({ catalog: false });
    ({ net, state } = env);
    router = makeRouter();
    registerAllHandlers(router, state, { clock: env.clock, commands: env.commands });
    c = createControllers({ state, commands: env.commands, clock: env.clock });
});

/** Dispatches a packet the way the router hands it over: a JSON round trip. */
function feed(type, payload) {
    router.dispatch(JSON.parse(JSON.stringify({ type, payload })));
}

/** A character standing at (1000, 1000) on the stick scheme with a catalog and one wolf 50 px away. */
function worldWithAWolf() {
    state.selfPlayer.stopAt({ x: 1000, y: 1000 });
    state.controls.setScheme(SCHEME_JOYSTICK);
    feed('SkillCatalog', [{ templateId: 1, name: 'Attack', class: 'Combat' }, { templateId: 2, name: 'Bolt', class: 'Magic', cooldownMs: 3000 }]);
    feed('NpcSpawn', { objectId: -1, name: 'Wolf', hp: 50, maxHp: 50, kind: 'Monster', pos: { x: 1050, y: 1000 } });
}

describe('the stick and Auto-attack', () => {
    it('the stick pauses and resumes Auto-attack (its edges reach it)', () => {
        worldWithAWolf();
        state.controls.setAutoMode(AutoMode.ATTACK);
        c.stick.setInput({ active: true, dx: 1, dy: 0 });
        c.update(16, env.clock.now());
        expect(c.autoAttack.mode()).toBe(AutoMode.ATTACK);
        // Held: 5 Hz ticks send no AttackStart.
        for (let i = 0; i < 10; i++) {
            env.clock.t += 200;
            c.update(200, env.clock.now());
        }
        expect(net.count('AttackStart')).toBe(0);
        expect(net.count('MoveDir')).toBeGreaterThan(1);
        c.stick.setInput({ active: false });
        env.clock.t += 20;
        c.update(20, env.clock.now()); // release: one StopMove
        expect(net.count('StopMove')).toBe(1);
        for (let i = 0; i < 4; i++) {
            env.clock.t += 200;
            c.update(200, env.clock.now());
        }
        expect(net.count('AttackStart')).toBe(1); // 250 ms after the release
    });

    it('a hotbar skill cast by hand makes the held stick yield (own_cast_started from the real handler)', () => {
        worldWithAWolf();
        c.stick.setInput({ active: true, dx: 1, dy: 0 });
        c.update(16, env.clock.now());
        feed('CastStarted', { casterId: 1, skillId: 2, castStart: env.clock.now(), castEnd: env.clock.now() + 500 });
        env.clock.t += 500;
        c.update(16, env.clock.now());
        expect(c.stick.hasYielded()).toBe(true);
    });

    it('server churn around an attack never makes Auto-attack resend', () => {
        worldWithAWolf();
        state.controls.setAutoMode(AutoMode.ATTACK);
        const t0 = env.clock.now();
        c.autoAttack.tick(t0);
        expect(net.types()).toEqual(['AttackStart']);
        for (let i = 1; i < 60; i++) {
            env.clock.t = t0 + i * 200;
            // What the real server does around a running attack: swings starting, the replaced swing's "cancelled" and the
            // queued repeat's "cooldown" - each of which makes the CLIENT forget its attack anchor.
            if (i % 7 === 0) feed('CastStarted', { casterId: 1, skillId: 1, castStart: env.clock.t, castEnd: env.clock.t + 500 });
            if (i % 3 === 0) feed('CastInterrupted', { casterId: 1, skillId: 1, reason: 'cooldown' });
            if (i % 5 === 0) feed('CastInterrupted', { casterId: 1, skillId: 1, reason: 'cancelled' });
            c.autoAttack.tick(env.clock.t);
        }
        expect(net.count('AttackStart')).toBe(1); // twelve seconds of churn, one AttackStart
        expect(net.types()).not.toContain('AttackStop');
    });

    it('a skill the player casts by hand gets the attack back through the real handlers', () => {
        worldWithAWolf();
        state.controls.setAutoMode(AutoMode.ATTACK);
        const t0 = env.clock.now();
        c.autoAttack.tick(t0);
        feed('CastStarted', { casterId: 1, skillId: 1, castStart: t0 + 50, castEnd: t0 + 600 });
        // The player presses Bolt (instant): the server drops the attack and starts the cast.
        env.clock.t = t0 + 1000;
        feed('CastStarted', { casterId: 1, skillId: 2, castStart: t0 + 1000, castEnd: t0 + 1000 });
        let attackStarts = 1;
        let swinging = false;
        for (let i = 6; i < 40; i++) {
            env.clock.t = t0 + i * 200;
            c.autoAttack.tick(env.clock.t);
            if (net.count('AttackStart') > attackStarts) {
                attackStarts = net.count('AttackStart');
                swinging = true; // the server took the new attack and swings from now on
            }
            if (swinging && i % 7 === 0) feed('CastStarted', { casterId: 1, skillId: 1, castStart: env.clock.t, castEnd: env.clock.t + 500 });
        }
        expect(attackStarts).toBe(2); // exactly one re-engage after the skill, none after that
    });

    it('a combat hit from a monster is remembered through the real handler (retaliation)', () => {
        worldWithAWolf();
        feed('NpcSpawn', { objectId: -2, name: 'Bear', hp: 50, maxHp: 50, kind: 'Monster', pos: { x: 1150, y: 1000 } });
        state.controls.setAutoMode(AutoMode.ATTACK);
        feed('CombatHit', { attackerId: -2, targetId: 1, damage: 3, targetHp: 90 });
        c.autoAttack.tick(env.clock.now());
        expect(net.payloads('AttackStart').map((p) => p.targetId)).toEqual([-2]);
    });
});

describe('update(): the cadence', () => {
    it('Auto-attack and the Auto-battle timeout run at 5 Hz, the stick every frame', () => {
        worldWithAWolf();
        state.controls.setAutoMode(AutoMode.ATTACK);
        for (let i = 0; i < 11; i++) { // 11 frames of 16 ms: 176 ms
            env.clock.t += 16;
            c.update(16, env.clock.now());
        }
        expect(net.types()).toEqual([]); // not yet 200 ms
        env.clock.t += 16;
        c.update(16, env.clock.now()); // 192 ms
        env.clock.t += 16;
        c.update(16, env.clock.now()); // 208 ms: the first autopilot tick
        expect(net.types()).toEqual(['AttackStart']);
    });

    it('a long gap is one tick, not a catch-up burst', () => {
        worldWithAWolf();
        state.controls.setAutoMode(AutoMode.ATTACK);
        env.clock.t += 60000;
        c.update(60000, env.clock.now());
        expect(net.count('AttackStart')).toBe(1);
    });

    it('the same cadence gives up on an Auto-battle the server never answers', () => {
        worldWithAWolf();
        state.controls.setAutoMode(AutoMode.BATTLE);
        expect(c.autoBattle.isWaiting()).toBe(true);
        for (let i = 0; i < 20; i++) {
            env.clock.t += 200;
            c.update(200, env.clock.now());
        }
        expect(state.controls.autoMode).toBe(AutoMode.OFF);
        expect(state.autopilot.text()).toBe('Auto-battle stopped: no response');
        expect(net.types()).toEqual(['SetAutoBattle', 'SetAutoBattle']); // the ON, then the best-effort OFF
    });

    it('nowMs defaults to the clock', () => {
        worldWithAWolf();
        state.controls.setAutoMode(AutoMode.ATTACK);
        c.update(250);
        expect(net.count('AttackStart')).toBe(1);
    });
});

describe('Auto-attack <-> Auto-battle: who sends what, in which order', () => {
    it('switching from an Auto-attack fight to Auto-battle sends the AttackStop first', () => {
        worldWithAWolf();
        state.controls.setAutoMode(AutoMode.ATTACK);
        c.autoAttack.tick(env.clock.now());
        expect(net.types()).toEqual(['AttackStart']);
        state.controls.toggleAutoMode(AutoMode.BATTLE);
        // The two controllers react to the same 'changed' in the order they were built: Auto-attack ends its fight BEFORE
        // the server hears about Auto-battle.
        expect(net.types()).toEqual(['AttackStart', 'AttackStop', 'SetAutoBattle']);
        expect(net.last().payload).toEqual({ enabled: true, skills: [] });
        expect(c.autoAttack.mode()).toBe(AutoMode.OFF);
    });

    it('switching from Auto-battle to Auto-attack switches the server off at once', () => {
        worldWithAWolf();
        state.controls.setAutoMode(AutoMode.BATTLE);
        feed('AutoBattleStatus', { enabled: true, status: 'fighting', reason: '', ack: 1 });
        expect(c.autoBattle.isOn()).toBe(true);
        net.sent.length = 0;
        state.controls.toggleAutoMode(AutoMode.ATTACK);
        expect(net.types()).toEqual(['SetAutoBattle']); // OFF goes out immediately, not on the next tick
        expect(net.last().payload).toEqual({ enabled: false, skills: [] });
        c.autoAttack.tick(env.clock.now());
        expect(c.autoAttack.mode()).toBe(AutoMode.ATTACK); // and Auto-attack is live
    });

    it('Auto-battle keeps running when the scheme goes back to the mouse', () => {
        worldWithAWolf();
        state.controls.setAutoMode(AutoMode.BATTLE);
        feed('AutoBattleStatus', { enabled: true, status: 'fighting', reason: '', ack: 1 });
        net.sent.length = 0;
        state.controls.setScheme(SCHEME_MOUSE);
        expect(net.types()).toEqual([]); // the server is not told anything
        expect(state.controls.autoMode).toBe(AutoMode.BATTLE);
        expect(state.autopilot.text()).toBe('Auto-battle: fighting');
    });

    it('logging out, switching character and reconnecting say nothing about Auto-battle', () => {
        worldWithAWolf();
        state.controls.setAutoMode(AutoMode.BATTLE);
        feed('AutoBattleStatus', { enabled: true, status: 'fighting', reason: '', ack: 1 });
        net.sent.length = 0;
        state.closeWindows();
        state.endSession(); // back in the lobby
        state.beginSession(2); // and into the world again
        expect(net.types()).not.toContain('SetAutoBattle'); // the character is meant to keep fighting
        expect(state.controls.autoMode).toBe(AutoMode.OFF); // the local idea is forgotten; the next first status re-learns it
        expect(c.autoBattle.isOn()).toBe(false);
    });

    it('the status in the burst after a login turns the mode on through the real handler', () => {
        worldWithAWolf();
        feed('AutoBattleStatus', { enabled: true, status: 'seeking', reason: '', skills: [2] });
        expect(state.controls.autoMode).toBe(AutoMode.BATTLE); // a character that was left fighting
        expect(state.controls.autoSkills).toEqual([2]);
        expect(state.autopilot.text()).toBe('Auto-battle: seeking');
        expect(net.types()).toEqual([]); // adopting the server's word sends nothing back
    });
});

describe('dropping the held input', () => {
    const hold = () => {
        c.stick.setInput({ active: true, dx: 1, dy: 0 });
        c.update(16, env.clock.now());
        expect(c.stick.isHeld()).toBe(true);
        net.sent.length = 0;
    };

    it('reset() (hidden / blur / window open) drops the stick without a packet', () => {
        hold();
        c.reset();
        expect(c.stick.isHeld()).toBe(false);
        expect(state.stickDriving).toBe(false);
        c.update(16, env.clock.now() + 16);
        expect(net.types()).toEqual([]); // and the input went with it
    });

    it('a map change drops it', () => {
        hold();
        feed('MapChanged', { mapId: 'walled_town', pos: { x: 10, y: 10 } });
        expect(c.stick.isHeld()).toBe(false);
        expect(net.types()).not.toContain('StopMove');
    });

    it('session_replaced drops it', () => {
        hold();
        feed('SessionReplaced', { reason: 'another login' });
        expect(c.stick.isHeld()).toBe(false);
    });

    it('a closed connection (session event) drops it', () => {
        const session = new Emitter();
        c.dispose();
        c = createControllers({ state, commands: env.commands, clock: env.clock, session });
        hold();
        session.emit('connectionClosed', false);
        expect(c.stick.isHeld()).toBe(false);
    });

    it('a new session drops it', () => {
        hold();
        state.beginSession(2);
        expect(c.stick.isHeld()).toBe(false);
    });

    it('switching the scheme lets the stick go like a normal release (one StopMove)', () => {
        state.controls.setScheme(SCHEME_JOYSTICK);
        hold();
        state.controls.setScheme(SCHEME_MOUSE);
        c.update(16, env.clock.now() + 16);
        expect(c.stick.isHeld()).toBe(false);
        expect(net.count('StopMove')).toBe(1);
    });

    it('dispose unsubscribes everything', () => {
        c.dispose();
        state.controls.setScheme(SCHEME_JOYSTICK);
        state.controls.setAutoMode(AutoMode.BATTLE);
        feed('AutoBattleStatus', { enabled: true, status: 'seeking', reason: '' });
        expect(net.types()).toEqual([]);
    });
});

describe('the public API', () => {
    it('exposes the controllers the world and HUD agents call', () => {
        for (const key of ['targeting', 'hotbar', 'click', 'stick', 'autoAttack', 'autoBattle']) expect(c[key], key).toBeTruthy();
        expect(typeof c.update).toBe('function');
        expect(typeof c.reset).toBe('function');
        expect(typeof c.dispose).toBe('function');
        expect(typeof c.hotbar.press).toBe('function');
        expect(typeof c.hotbar.isManualSkill).toBe('function');
        expect(typeof c.click.handleClickOn).toBe('function');
        expect(typeof c.stick.setInput).toBe('function');
    });
});
