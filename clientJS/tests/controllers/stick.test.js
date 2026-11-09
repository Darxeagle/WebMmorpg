// Port of clientGodot/tests/test_stick_controller.gd: the MoveDir / StopMove stream a held stick produces, driven with a
// fake socket and explicit times.
import { describe, it, expect, beforeEach } from 'vitest';
import { TargetingController } from '../../src/app/controllers/targetingController.js';
import { StickMoveController, SETTLE_MS } from '../../src/app/controllers/stickMoveController.js';
import { INTERACT_NPC, INTERACT_ITEM } from '../../src/model/targetingState.js';
import { GameCommands } from '../../src/net/commands.js';
import { makeEnv, FakeNet, fakeClock } from './harness.js';

const T0 = 1000;
let env;
let targeting;
let stick;
let engaged;
let released;

function build() {
    env = makeEnv({ catalog: false });
    env.state.hotbar.setCatalog([
        { templateId: 1, name: 'Attack', class: 'Combat' },
        { templateId: 2, name: 'Bolt', class: 'Magic', requiresTarget: true },
    ]);
    targeting = new TargetingController(env.state, env.commands);
    stick = new StickMoveController(env.state, env.commands, targeting);
    engaged = 0;
    released = 0;
    stick.on('engaged', () => engaged++);
    stick.on('released', () => released++);
}

beforeEach(build);

const dirs = () => env.net.payloads('MoveDir').map((p) => p.dir);
const count = (type) => env.net.count(type);
const hold = (dx, dy) => stick.setInput({ active: true, dx, dy });
const letGo = () => stick.setInput({ active: false, dx: 0, dy: 0 });
const angle = (deg) => hold(Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180));
/** Presses the stick to the right (screen) and updates once: one MoveDir 0. */
const pressRight = (at = T0) => {
    hold(1, 0);
    stick.update(at);
};

describe('stick controller', () => {
    it('a press prepares the walk and sends one MoveDir at once', () => {
        pressRight();
        expect(env.net.types()).toEqual(['GatherStop', 'MoveDir']); // beginManualMove, then the immediate send
        expect(env.net.last().payload).toEqual({ dir: 0 });
        expect(JSON.stringify(env.net.last().payload)).toBe('{"dir":0}'); // an int on the wire
        expect(env.state.stickDriving).toBe(true);
        expect(engaged).toBe(1);
    });

    it('screen directions become compass degrees (0 east, 90 south, 180 west, 270 north)', () => {
        const expected = [[1, 0, 0], [0, 1, 90], [-1, 0, 180], [0, -1, 270], [3, -3, 315], [0.2, 0, 0]];
        for (const [dx, dy, want] of expected) {
            build();
            hold(dx, dy);
            stick.update(T0);
            expect(dirs(), `${dx},${dy}`).toEqual([want]);
        }
    });

    it('a steady thumb is resent at the keepalive rate (400 ms) and never faster', () => {
        pressRight();
        for (let t = T0 + 16; t < T0 + 2000; t += 16) stick.update(t);
        const n = count('MoveDir');
        expect(n).toBeGreaterThanOrEqual(5); // 2 s at 2.5 Hz is about 6 sends
        expect(n).toBeLessThanOrEqual(7);
        expect(dirs().filter((d) => d !== 0)).toEqual([]);
        expect(count('StopMove')).toBe(0);
    });

    it('the first resend comes exactly at 400 ms', () => {
        pressRight();
        stick.update(T0 + 399);
        expect(count('MoveDir')).toBe(1);
        stick.update(T0 + 400);
        expect(count('MoveDir')).toBe(2);
    });

    it('jitter under six degrees sends nothing, a real turn does', () => {
        pressRight();
        angle(4);
        stick.update(T0 + 150);
        expect(count('MoveDir')).toBe(1); // 4 degrees is jitter
        angle(10);
        stick.update(T0 + 160);
        expect(count('MoveDir')).toBe(2); // 10 degrees off the last SENT direction: a turn
        expect(dirs().at(-1)).toBe(10); // the thumb's own angle
    });

    it('a turn inside the 100 ms gap waits for the gap (the 10 Hz cap beats even a big turn)', () => {
        pressRight();
        hold(0, 1);
        stick.update(T0 + 99);
        expect(count('MoveDir')).toBe(1);
        stick.update(T0 + 100);
        expect(count('MoveDir')).toBe(2);
        expect(dirs().at(-1)).toBe(90);
    });

    it('a release sends exactly one StopMove, without a payload', () => {
        pressRight();
        letGo();
        stick.update(T0 + 50);
        expect(count('StopMove')).toBe(1);
        expect(env.net.last().payload).toBeUndefined();
        for (let i = 0; i < 20; i++) stick.update(T0 + 100 + i * 16);
        expect(count('StopMove')).toBe(1);
        expect(released).toBe(1);
    });

    it('a zero vector or a release without a press sends nothing', () => {
        for (let i = 0; i < 10; i++) stick.update(T0 + i * 16);
        stick.setInput({ active: true, dx: 0, dy: 0 });
        stick.update(T0 + 200);
        expect(env.net.types()).toEqual([]);
        expect(engaged).toBe(0);
        expect(released).toBe(0);
    });

    it('a press the server never heard has nothing to stop (retried at 10 Hz, not every frame)', () => {
        const refusing = new FakeNet();
        refusing.accept = false;
        const dead = new StickMoveController(env.state, new GameCommands(refusing, fakeClock()), targeting);
        dead.setInput({ active: true, dx: 1, dy: 0 });
        dead.update(T0);
        dead.update(T0 + 16);
        expect(refusing.attempts.filter((t) => t === 'MoveDir').length).toBe(1);
        dead.update(T0 + 120);
        expect(refusing.attempts.filter((t) => t === 'MoveDir').length).toBe(2);
        dead.setInput({ active: false });
        dead.update(T0 + 200);
        expect(refusing.attempts).not.toContain('StopMove');
        dead.dispose();
    });

    it('rooted, feared and charging characters send nothing, not even the attack-cancelling prep', () => {
        for (const status of ['Root', 'Fear', 'Charging', 'Stun']) {
            build();
            env.state.buffs.apply('b', 1, 0, 1e18, status);
            hold(1, 0);
            stick.update(T0);
            stick.update(T0 + 500);
            expect(env.net.types(), status).toEqual([]);
            expect(stick.isHeld(), status).toBe(true);
            letGo();
            stick.update(T0 + 600);
            expect(env.net.types(), `${status} release`).toEqual([]);
        }
    });

    it('a status that ends while the stick is held lets the walk begin', () => {
        env.state.buffs.apply('rooted', 1, 0, 1e18, 'Root');
        pressRight();
        expect(env.net.types()).toEqual([]);
        env.state.buffs.expire('rooted');
        stick.update(T0 + 700);
        expect(env.net.types()).toEqual(['GatherStop', 'MoveDir']);
    });

    it('a status that starts mid-walk silences the release too', () => {
        pressRight();
        env.state.buffs.apply('rooted', 1, 0, 1e18, 'Root');
        letGo();
        stick.update(T0 + 700);
        expect(count('StopMove')).toBe(0); // a dash in flight must not be stranded by a stop
        expect(released).toBe(1);
    });

    it('Slow does not silence the stick', () => {
        env.state.buffs.apply('slow', 1, 0, 1e18, 'Slow');
        pressRight();
        expect(count('MoveDir')).toBe(1);
    });
});

describe('stick controller yielding (the later action wins)', () => {
    it('a hand-cast skill makes the stick yield until it is pressed again', () => {
        pressRight();
        stick.onOwnCastStarted(2);
        stick.update(T0 + 500);
        expect(stick.hasYielded()).toBe(true);
        expect(env.state.stickDriving).toBe(false); // a ground right-click may walk again
        const sent = env.net.sent.length;
        for (let i = 0; i < 10; i++) stick.update(T0 + 1000 + i * 100);
        expect(env.net.sent.length).toBe(sent); // not even a keepalive
        letGo();
        stick.update(T0 + 3000);
        expect(env.net.sent.length).toBe(sent); // and no StopMove: the later action owns the movement now
        expect(released).toBe(1); // the release is still reported to the autopilot
        pressRight(T0 + 3100);
        expect(count('MoveDir')).toBe(2); // released and pressed again: the stick drives once more
        expect(stick.hasYielded()).toBe(false);
    });

    it('an auto-attack swing or an unknown skill does not make the stick yield', () => {
        pressRight();
        stick.onOwnCastStarted(1); // a swing that began before the server saw our move
        stick.onOwnCastStarted(999);
        stick.update(T0 + 500);
        expect(stick.hasYielded()).toBe(false);
        expect(count('MoveDir')).toBe(2); // the keepalive still goes out
    });

    it('a cast before the press does not count', () => {
        stick.onOwnCastStarted(2);
        pressRight();
        stick.update(T0 + 500);
        expect(stick.hasYielded()).toBe(false);
    });

    it('starting an attack makes the stick yield', () => {
        pressRight();
        targeting.setTarget(-3);
        stick.update(T0 + 500);
        expect(stick.hasYielded()).toBe(true);
        expect(count('MoveDir')).toBe(1);
    });

    it('selecting a target does not (a selection is not an action)', () => {
        pressRight();
        targeting.selectTarget(-3);
        stick.update(T0 + 500);
        expect(stick.hasYielded()).toBe(false);
    });

    it('starting an interaction makes the stick yield', () => {
        pressRight();
        targeting.setInteract(INTERACT_NPC, -7);
        stick.update(T0 + 500);
        expect(stick.hasYielded()).toBe(true);
    });

    it('starting a gather channel makes the stick yield', () => {
        pressRight();
        env.state.selfPlayer.setChannel(env.clock.now(), env.clock.now() + 3000);
        stick.update(T0 + 500);
        expect(stick.hasYielded()).toBe(true);
    });

    it('a fight in progress at the press is cancelled, not mistaken for a new action', () => {
        targeting.setTarget(-3); // the autopilot / the player was already fighting
        targeting.setInteract(INTERACT_NPC, -7);
        env.net.sent.length = 0;
        pressRight();
        stick.update(T0 + 500);
        expect(stick.hasYielded()).toBe(false); // the press itself clears the old attack anchor and ring
        expect(count('MoveDir')).toBe(2);
    });

    it('pressing clears the interact ring and keeps the selection', () => {
        targeting.selectTarget(-3);
        targeting.setInteract(INTERACT_ITEM, 9);
        pressRight();
        expect(env.state.targeting.hasInteract()).toBe(false);
        expect(env.state.targeting.targetId).toBe(-3); // walking away does not deselect
    });
});

describe('stick controller lifecycle', () => {
    it('reset forgets the throttle and the input and sends nothing', () => {
        pressRight();
        const sent = env.net.sent.length;
        stick.reset();
        expect(env.net.sent.length).toBe(sent); // no StopMove: the server's leg ends by itself
        expect(env.state.stickDriving).toBe(false);
        expect(stick.isHeld()).toBe(false);
        expect(released).toBe(1); // whoever paused for the stick is told it is gone
        stick.update(T0 + 10);
        expect(env.net.sent.length).toBe(sent); // the input went with it: nothing re-presses by itself
        pressRight(T0 + 20);
        expect(count('MoveDir')).toBe(2); // 20 ms after the last send, yet sent: no stale gap
        expect(engaged).toBe(2);
    });

    it('a new session resets the stick', () => {
        pressRight();
        env.state.beginSession(2);
        expect(stick.isHeld()).toBe(false);
        expect(env.state.stickDriving).toBe(false);
        expect(released).toBe(1);
    });

    it('no character, no packets (and a held stick is dropped)', () => {
        env.state.endSession();
        hold(1, 0);
        stick.update(T0);
        expect(env.net.types()).toEqual([]);
    });

    it('a released stick keeps driving until the character has stopped', () => {
        pressRight();
        env.state.selfPlayer.setMove({ x: 500, y: 500 }, { x: 600, y: 500 }, 0, 1000);
        letGo();
        stick.update(T0 + 50);
        expect(env.state.stickDriving).toBe(true); // the MoveStop is still on its way: no move marker flash, no ground click
        env.state.selfPlayer.stopAt({ x: 520, y: 500 });
        stick.update(T0 + 100);
        expect(env.state.stickDriving).toBe(false);
    });

    it('the settle window is bounded', () => {
        pressRight();
        env.state.selfPlayer.setMove({ x: 500, y: 500 }, { x: 600, y: 500 }, 0, 1000);
        letGo();
        stick.update(T0 + 50);
        stick.update(T0 + 50 + SETTLE_MS);
        expect(env.state.stickDriving).toBe(false); // a lost MoveStop does not wedge the flag
    });

    it('WASD-style input drives the same controller (W walks north)', () => {
        hold(0, -1);
        stick.update(T0);
        expect(dirs()).toEqual([270]);
    });

    it('setInput tolerates NaN and a missing object', () => {
        stick.setInput({ active: true, dx: NaN, dy: 1 });
        stick.update(T0);
        stick.setInput();
        stick.update(T0 + 10);
        expect(env.net.types()).toEqual([]);
    });
});
