// Port of the AutoAttackController half of clientGodot/tests/test_auto_attack.gd (the picker half lives in
// tests/logic/input.test.js), driven with a fake socket and explicit server-clock times. The fake clock stands still at
// t0: it is what the controller reads for events that carry no time of their own (a hand-driven walk).
import { describe, it, expect, beforeEach } from 'vitest';
import { TargetingController } from '../../src/app/controllers/targetingController.js';
import { AutoAttackController } from '../../src/app/controllers/autoAttackController.js';
import { AutoMode, SCHEME_JOYSTICK, SCHEME_MOUSE } from '../../src/model/controlSettings.js';
import { Status } from '../../src/model/autopilotState.js';
import { INTERACT_NPC, INTERACT_ITEM } from '../../src/model/targetingState.js';
import { GameCommands } from '../../src/net/commands.js';
import { GameState } from '../../src/model/gameState.js';
import { NpcModel } from '../../src/model/npcModel.js';
import { makeEnv, addNpc, FakeNet, fakeClock } from './harness.js';

let env;
let net;
let state;
let targeting;
let ap;
let t0;
let served;
let nextSwing;

function build(netOverride = null) {
    env = makeEnv({ joystick: true, catalog: true });
    if (netOverride) env.commands = new GameCommands(netOverride, env.clock);
    ({ net, state } = env);
    if (netOverride) net = netOverride;
    state = env.state;
    targeting = new TargetingController(state, env.commands);
    ap = new AutoAttackController(state, env.commands, targeting, env.clock);
    state.controls.setAutoMode(AutoMode.ATTACK);
    t0 = env.clock.now();
    served = 0;
    nextSwing = 0;
}

beforeEach(() => build());

const mob = (id, x, y = 1000, kind = 'Monster', hp = 10) => addNpc(state, id, { x, y }, kind, hp);
const count = (type) => net.count(type);
const attackTargets = () => net.payloads('AttackStart').map((p) => p.targetId);
const casts = () => net.sent.filter((p) => p.type === 'CastSkillStart');

/** One auto-attack swing began (what the server sends while an attack runs): the attack is acknowledged. */
const swing = (at) => ap.onOwnCastStarted(1, at, at + 600, at);

/** A stand-in for the server: answers what Auto-attack sent since the last call. An AttackStart gets a swing. */
function serve(at) {
    while (served < net.sent.length) {
        const packet = net.sent[served++];
        if (packet.type === 'AttackStart') {
            swing(at + 50);
            nextSwing = at + 1500;
        }
    }
}

/** Ticks every 200 ms from `from` to `to` (inclusive) with the stand-in server answering and swinging every 1.5 s. */
function run(from, to) {
    for (let t = from; t <= to; t += 200) {
        ap.tick(t);
        serve(t);
        if (ap.ownsAttack() && t >= nextSwing) {
            swing(t);
            nextSwing = t + 1500;
        }
    }
}

describe('gating', () => {
    it('off sends nothing and says nothing', () => {
        state.controls.setAutoMode(AutoMode.OFF);
        mob(-1, 1050);
        run(t0, t0 + 3000);
        expect(net.types()).toEqual([]);
        expect(state.autopilot.text()).toBe('');
    });

    it('the mouse scheme fights too: Auto-attack is not tied to the stick', () => {
        state.controls.setScheme(SCHEME_MOUSE);
        mob(-1, 1050);
        run(t0, t0 + 3000);
        expect(net.types()).toEqual(['AttackStart']);
    });

    it('a held stick sends nothing', () => {
        mob(-1, 1050);
        ap.setManualInput(true, t0);
        run(t0, t0 + 4000);
        expect(net.types()).toEqual([]);
        expect(state.autopilot.status).toBe(Status.PAUSED);
        expect(state.autopilot.reason).toBe('moving');
    });

    it('release plus the 250 ms debounce sends exactly one AttackStart', () => {
        mob(-1, 1050);
        ap.setManualInput(true, t0);
        run(t0, t0 + 1000);
        ap.setManualInput(false, t0 + 1000);
        ap.tick(t0 + 1100);
        expect(net.types()).toEqual([]); // inside the 250 ms debounce
        ap.tick(t0 + 1300);
        expect(net.types()).toEqual(['AttackStart']);
        expect(net.last().payload).toEqual({ targetId: -1, force: false });
        serve(t0 + 1300);
        run(t0 + 1500, t0 + 9000);
        expect(count('AttackStart')).toBe(1); // repeated ticks never re-send
        expect(state.autopilot.status).toBe(Status.FIGHTING);
    });

    it('engages through the shared selection (no second selection state)', () => {
        mob(-1, 1100);
        ap.tick(t0);
        expect(state.targeting.targetId).toBe(-1);
        expect(state.targeting.isAttacking(-1)).toBe(true);
        expect(ap.ownsAttack()).toBe(true);
        expect(ap.targetId()).toBe(-1);
    });

    it('engage radius edge: 201 px is out, 200 px is in', () => {
        mob(-1, 1201);
        ap.tick(t0);
        expect(net.types()).toEqual([]);
        state.world.npcs.get(-1).stopAt({ x: 1200, y: 1000 });
        ap.tick(t0 + 300);
        expect(count('AttackStart')).toBe(1);
    });

    it('picks the nearest monster and ignores everything else', () => {
        mob(-1, 1020, 1000, 'Civilian');
        mob(-2, 1030, 1000, 'Guard');
        state.world.getOrCreatePlayer(42, 'Bob').stopAt({ x: 1040, y: 1000 });
        mob(-3, 1190);
        mob(-4, 1100);
        ap.tick(t0);
        expect(attackTargets()).toEqual([-4]);
    });

    it('never attacks a flagged player', () => {
        const bob = state.world.getOrCreatePlayer(42, 'Bob');
        bob.stopAt({ x: 1040, y: 1000 });
        bob.setFlags(true, true);
        run(t0, t0 + 3000);
        expect(net.types()).toEqual([]);
    });

    it('does not engage dead monsters', () => {
        mob(-1, 1050, 1000, 'Monster', 0);
        run(t0, t0 + 2000);
        expect(net.types()).toEqual([]);
    });

    it('does nothing while the socket is closed (no selection churn offline)', () => {
        const closed = new FakeNet();
        closed.open = false;
        const quiet = new GameState();
        quiet.beginSession(1);
        const cmd = new GameCommands(closed, fakeClock());
        const tg = new TargetingController(quiet, cmd);
        const offline = new AutoAttackController(quiet, cmd, tg, fakeClock());
        quiet.controls.setScheme(SCHEME_JOYSTICK);
        quiet.controls.setAutoMode(AutoMode.ATTACK);
        quiet.world.addNpc(NpcModel.fromSpawn({ objectId: -1, hp: 5, maxHp: 5, kind: 'Monster', pos: { x: 100, y: 400 } }));
        offline.tick(t0);
        expect(quiet.targeting.hasTarget()).toBe(false);
    });

    it('never casts a skill, even marked ones', () => {
        state.controls.setAutoSkill(2, true);
        mob(-1, 1100);
        run(t0, t0 + 8000);
        expect(casts().length).toBe(0);
        expect(count('AttackStart')).toBe(1);
    });
});

describe('the ghost-spam trap', () => {
    it('CastInterrupted churn (cancelled / cooldown of a swing) never causes a resend', () => {
        mob(-1, 1050);
        ap.tick(t0);
        serve(t0);
        let i = 0;
        for (let t = t0 + 200; t < t0 + 12000; t += 200, i++) {
            if (i % 3 === 0) {
                ap.onOwnCastInterrupted(1, t);
                targeting.onOwnCastStopped();
                ap.onOwnCastInterrupted(1, t);
            }
            if (i % 7 === 0) swing(t);
            ap.tick(t);
        }
        expect(count('AttackStart')).toBe(1); // one engage, no ghosts
        expect(count('AttackStop')).toBe(0);
    });

    it('a refused skill press resends the attack once, not in a loop', () => {
        mob(-1, 1050);
        ap.tick(t0);
        serve(t0);
        ap.onOwnCastInterrupted(2, t0 + 1000); // on cooldown: the server cancelled the attack and answered
        targeting.onOwnCastStopped();
        run(t0 + 1000, t0 + 9000);
        expect(count('AttackStart')).toBe(2); // the one re-engage, then calm
    });
});

describe('kills, retargeting, selection', () => {
    it('a kill is handled on the next tick, not inside the hit', () => {
        mob(-1, 1050);
        mob(-2, 1180);
        ap.tick(t0);
        serve(t0);
        state.world.npcs.get(-1).setHp(0);
        targeting.clearTarget(); // what CombatHit(isDead) does
        const sent = net.sent.length;
        ap.onHit(1, -1, t0 + 1000);
        expect(net.sent.length).toBe(sent); // nothing is sent from inside the hit
        ap.tick(t0 + 1100);
        expect(attackTargets()).toEqual([-1, -2]); // the next monster, one tick later
    });

    it('a despawned target is replaced', () => {
        mob(-1, 1050);
        mob(-2, 1180);
        ap.tick(t0);
        serve(t0);
        state.world.removeNpc(-1);
        targeting.clearTarget(); // what NpcDespawn does
        ap.tick(t0 + 400);
        expect(attackTargets()).toEqual([-1, -2]);
    });

    it('the watchdog retries once, then blacklists a silently refused target', () => {
        mob(-1, 1050);
        ap.tick(t0);
        ap.tick(t0 + 2400);
        expect(count('AttackStart')).toBe(1); // still inside the acknowledgement window
        ap.tick(t0 + 2600);
        expect(count('AttackStart')).toBe(2); // one retry
        ap.tick(t0 + 5000);
        expect(count('AttackStart')).toBe(2);
        ap.tick(t0 + 5200);
        expect(count('AttackStart')).toBe(2); // no third try: the target is blacklisted
        expect(count('AttackStop')).toBe(1); // the dead intent is cleared
        expect(state.targeting.hasTarget()).toBe(false);
        expect(ap.targetId()).toBeNull();
        for (let t = t0 + 5400; t < t0 + 10000; t += 200) ap.tick(t);
        expect(count('AttackStart')).toBe(2); // no endless loop while it is blacklisted
        ap.tick(t0 + 10400);
        expect(count('AttackStart')).toBe(3); // the blacklist expired (ids are reused when a monster respawns)
    });

    it('the watchdog waits while the character walks up to the target', () => {
        mob(-1, 1190);
        ap.tick(t0);
        state.selfPlayer.setMove({ x: 1000, y: 1000 }, { x: 1100, y: 1000 }, t0, t0 + 20000); // the server's pursuit
        for (let i = 1; i < 40; i++) ap.tick(t0 + i * 200);
        expect(count('AttackStart')).toBe(1); // a walking character is not a rejected attack
    });

    it('a failed send does not mark the target engaged', () => {
        const silent = new FakeNet();
        silent.accept = false; // an open socket whose sends fail, until it is set again
        build(silent);
        mob(-1, 1050);
        ap.tick(t0);
        expect(silent.attempts).toEqual(['AttackStart']);
        expect(ap.targetId()).toBeNull();
        expect(ap.ownsAttack()).toBe(false);
        expect(state.targeting.isAttacking(-1)).toBe(false); // the anchor must not claim an attack the server never got
        silent.accept = true;
        ap.tick(t0 + 300);
        expect(ap.ownsAttack()).toBe(true);
        expect(silent.attempts).toEqual(['AttackStart', 'AttackStart']); // retried, and this time it counts
    });

    it('selecting another monster makes it the target (the player\'s choice beats the nearest)', () => {
        mob(-1, 1050);
        mob(-2, 1190);
        ap.tick(t0);
        serve(t0);
        targeting.selectTarget(-2); // a tap on the farther one: sends AttackStop, selects only
        ap.tick(t0 + 400);
        expect(attackTargets()).toEqual([-1, -2]);
        expect(state.targeting.targetId).toBe(-2);
    });

    it('a selected monster out of reach is ignored', () => {
        mob(-1, 1050);
        mob(-2, 1500);
        targeting.selectTarget(-2);
        ap.tick(t0);
        expect(attackTargets()).toEqual([-1]);
    });

    it('a monster that hit us is preferred over a nearer one, until the grudge expires', () => {
        mob(-1, 1050);
        mob(-2, 1180);
        ap.onHit(-2, 1, t0);
        ap.tick(t0 + 100);
        expect(attackTargets()).toEqual([-2]); // retaliation

        build();
        mob(-1, 1050);
        mob(-2, 1180);
        ap.onHit(-2, 1, t0);
        ap.tick(t0 + 9000);
        expect(attackTargets()).toEqual([-1]); // the grudge has expired
    });

    it('hits that are not from an NPC on us are not remembered', () => {
        mob(-1, 1050);
        mob(-2, 1180);
        ap.onHit(-2, 77, t0); // someone else was hit
        ap.onHit(42, 1, t0); // a player hit us
        ap.tick(t0 + 100);
        expect(attackTargets()).toEqual([-1]);
    });

    it('keeps the current target over a nearer newcomer (no flip-flopping)', () => {
        mob(-1, 1150);
        ap.tick(t0);
        serve(t0);
        mob(-2, 1020);
        run(t0 + 200, t0 + 6000);
        expect(attackTargets()).toEqual([-1]);
    });
});

describe('the stick and the hands', () => {
    it('a stick walk mid-fight resumes with the same target after the debounce', () => {
        mob(-1, 1100);
        ap.tick(t0);
        serve(t0);
        ap.setManualInput(true, t0 + 1000);
        run(t0 + 1000, t0 + 3000);
        expect(count('AttackStop')).toBe(0); // the stick's own MoveDir cancels the attack: nothing to send
        ap.setManualInput(false, t0 + 3000);
        ap.tick(t0 + 3200);
        expect(count('AttackStart')).toBe(1); // inside the debounce
        ap.tick(t0 + 3300);
        expect(attackTargets()).toEqual([-1, -1]); // the same monster again
    });

    it('the target is dropped when the stick walk took it out of reach', () => {
        mob(-1, 1100);
        ap.tick(t0);
        serve(t0);
        ap.setManualInput(true, t0 + 1000);
        state.selfPlayer.stopAt({ x: 1500, y: 1000 }); // walked 400 px away
        ap.setManualInput(false, t0 + 2000);
        run(t0 + 2000, t0 + 4000);
        expect(count('AttackStart')).toBe(1); // 350 px is the limit for a fight carried over
    });

    it('cancels beyond 350 px and stops an attack it owns, without chasing', () => {
        mob(-1, 1100);
        ap.tick(t0);
        serve(t0);
        state.world.npcs.get(-1).stopAt({ x: 1400, y: 1000 }); // 400 px away now
        ap.tick(t0 + 400);
        expect(net.types().at(-1)).toBe('AttackStop');
        expect(ap.ownsAttack()).toBe(false);
        expect(state.targeting.hasTarget()).toBe(true); // the selection stays
        expect(count('AttackStart')).toBe(1); // and it does not chase
    });

    it('a fight the player started is adopted and never range-cancelled', () => {
        mob(-1, 1100);
        targeting.setTarget(-1); // a right-click
        net.sent.length = 0;
        ap.tick(t0);
        expect(net.types()).toEqual([]); // adopted, not re-sent
        expect(ap.ownsAttack()).toBe(false);
        expect(ap.targetId()).toBe(-1);
        state.world.npcs.get(-1).stopAt({ x: 1500, y: 1000 });
        swing(t0 + 100);
        ap.tick(t0 + 400);
        expect(net.types()).toEqual([]); // 400 px away, but the player's fight is the player's
    });

    it('a manual attack on a player is respected', () => {
        state.world.getOrCreatePlayer(42, 'Bob').stopAt({ x: 1300, y: 1000 });
        mob(-1, 1100);
        targeting.setTarget(42, true); // PvP by hand
        net.sent.length = 0;
        swing(t0);
        run(t0, t0 + 3000);
        expect(net.types()).toEqual([]); // it never takes over a fight with a player
        expect(state.autopilot.reason).toBe('manual attack');
        run(t0 + 8000, t0 + 9000); // a stale anchor (the server never swung) stops mattering after a while
        expect(count('AttackStart')).toBeGreaterThanOrEqual(1);
    });

    it('a ground-click walk cancels the fight and the autopilot waits for it', () => {
        mob(-1, 1100);
        ap.tick(t0);
        serve(t0);
        targeting.beginManualMove(); // a ground right-click: the server cancels the attack with the move
        ap.tick(t0 + 300);
        expect(count('AttackStart')).toBe(1); // the walk is under way (or about to be): hands off
        expect(state.autopilot.reason).toBe('moving');
        ap.tick(t0 + 1500);
        expect(count('AttackStart')).toBe(2); // the walk is over: the fight resumes
    });

    it('an interaction approach pauses it until the character stops', () => {
        mob(-1, 1100);
        const me = state.selfPlayer;
        targeting.setInteract(INTERACT_NPC, -9);
        me.setMove({ x: 1000, y: 1000 }, { x: 1000, y: 1500 }, t0, t0 + 5000);
        run(t0, t0 + 2000);
        expect(net.types()).toEqual([]); // walking to a shopkeeper is not interrupted
        expect(state.autopilot.status).toBe(Status.PAUSED);
        me.stopAt({ x: 1000, y: 1500 });
        state.world.npcs.get(-1).stopAt({ x: 1000, y: 1600 });
        ap.tick(t0 + 2200);
        expect(count('AttackStart')).toBe(1); // arrived: the open dialogue does not matter, it fights
    });

    it('tapping something to interact with holds the autopilot back until the walk starts', () => {
        mob(-1, 1100);
        targeting.setInteract(INTERACT_ITEM, 9); // the tap: the MoveStart is a round trip away
        ap.tick(t0 + 300);
        ap.tick(t0 + 700);
        expect(net.types()).toEqual([]); // an AttackStart now would cancel the pickup the player just asked for
        ap.tick(t0 + 2600);
        expect(count('AttackStart')).toBe(1); // the hold is short: standing next to the loot, the fight goes on
    });

    it('a gather channel pauses it', () => {
        mob(-1, 1100);
        state.selfPlayer.setChannel(t0, t0 + 3000);
        run(t0, t0 + 2800);
        expect(net.types()).toEqual([]);
        expect(state.autopilot.reason).toBe('gathering');
        ap.tick(t0 + 3400);
        expect(count('AttackStart')).toBe(1);
    });

    it('a gather that a walk cancelled does not keep it paused', () => {
        mob(-1, 1100);
        state.selfPlayer.setChannel(t0, t0 + 20000); // its end time lingers on the model
        targeting.beginManualMove();
        ap.tick(t0 + 1500);
        expect(count('AttackStart')).toBe(1);
    });

    it('a hand cast pauses it and the attack comes back after the cast', () => {
        mob(-1, 1100);
        ap.tick(t0);
        serve(t0);
        // The player presses a 1.5 s skill: the server drops the attack, the cast runs t0+1000 .. t0+2500.
        ap.onOwnCastStarted(2, t0 + 1000, t0 + 2500, t0 + 1000);
        run(t0 + 1000, t0 + 2600);
        expect(count('AttackStart')).toBe(1); // not while casting (and 150 ms after)
        expect(state.autopilot.reason).toBe('casting');
        run(t0 + 2800, t0 + 9000);
        expect(count('AttackStart')).toBe(2); // re-engaged once, after castEnd + margin
    });

    it('an instant hand cast also gets the attack back', () => {
        mob(-1, 1100);
        ap.tick(t0);
        serve(t0);
        ap.onOwnCastStarted(2, t0 + 1000, t0 + 1000, t0 + 1000);
        run(t0 + 1000, t0 + 6000);
        expect(count('AttackStart')).toBe(2);
    });
});

describe('mode switching', () => {
    it('switching the mode off stops an attack it started, at once, not on the next tick', () => {
        mob(-1, 1100);
        ap.tick(t0);
        state.controls.setAutoMode(AutoMode.OFF);
        expect(net.types()).toEqual(['AttackStart', 'AttackStop']);
        expect(state.autopilot.status).toBe(Status.IDLE);
    });

    it('...but leaves a fight the player started alone', () => {
        mob(-1, 1100);
        targeting.setTarget(-1);
        ap.tick(t0);
        net.sent.length = 0;
        state.controls.setAutoMode(AutoMode.OFF);
        expect(net.types()).toEqual([]); // no AttackStop for a manual fight
    });

    it('changing the control scheme does not interrupt an owned attack', () => {
        mob(-1, 1100);
        ap.tick(t0);
        expect(net.types()).toEqual(['AttackStart']);
        state.controls.setScheme(SCHEME_MOUSE);
        expect(ap.mode()).toBe(AutoMode.ATTACK);
        expect(state.controls.autoMode).toBe(AutoMode.ATTACK);
        ap.tick(t0 + 500);
        state.controls.setScheme(SCHEME_JOYSTICK);
        ap.tick(t0 + 900);
        expect(net.types()).toEqual(['AttackStart']); // no AttackStop, no second AttackStart
    });

    it('switching to Auto-battle ends an owned fight and it goes quiet and silent', () => {
        mob(-1, 1100);
        ap.tick(t0);
        state.controls.setAutoMode(AutoMode.BATTLE);
        expect(net.types()).toEqual(['AttackStart', 'AttackStop']); // stopped at once
        expect(ap.mode()).toBe(AutoMode.OFF);
        net.sent.length = 0;
        run(t0 + 500, t0 + 6000);
        expect(net.types()).toEqual([]);
        expect(state.autopilot.text()).toBe(''); // the badge belongs to Auto-battle's link now
    });

    it('Auto-battle in the mouse scheme is not its business either', () => {
        state.controls.setScheme(SCHEME_MOUSE);
        state.controls.setAutoMode(AutoMode.BATTLE);
        mob(-1, 1100);
        run(t0, t0 + 3000);
        expect(net.types()).toEqual([]);
        expect(ap.mode()).toBe(AutoMode.OFF);
    });

    it('clears only its own status', () => {
        mob(-1, 1100);
        ap.tick(t0);
        expect(state.autopilot.mode).toBe(AutoMode.ATTACK);
        state.controls.setAutoMode(AutoMode.OFF);
        expect(state.autopilot.text()).toBe('');
        state.controls.setAutoMode(AutoMode.ATTACK);
        state.autopilot.setStatus(AutoMode.BATTLE, Status.STOPPED, 'died');
        state.controls.setAutoMode(AutoMode.OFF);
        expect(state.autopilot.text()).toBe('Auto-battle stopped: died');
    });
});

describe('events that need no hook of their own', () => {
    it('a map change drops the fight through the selection and engages afresh', () => {
        mob(-1, 1100);
        ap.tick(t0);
        serve(t0);
        expect(ap.ownsAttack()).toBe(true);
        targeting.clearTarget(); // what MapChanged does (the handler's AttackStop)
        state.world.removeNpc(-1);
        state.selfPlayer.stopAt({ x: 5000, y: 5000 });
        mob(-2, 5050, 5000);
        ap.tick(t0 + 400);
        expect(attackTargets()).toEqual([-1, -2]);
        expect(count('AttackStop')).toBe(1); // the only AttackStop is the handler's own clearTarget
        expect(ap.targetId()).toBe(-2);
    });

    it('dying and respawning far away ends the fight by range', () => {
        mob(-1, 1100);
        ap.tick(t0);
        serve(t0);
        ap.onHit(-1, 1, t0 + 500); // the blow that kills us: all the client hears is a hit on itself
        state.selfPlayer.stopAt({ x: 3000, y: 3000 }); // the free respawn
        ap.tick(t0 + 1000);
        expect(net.types().at(-1)).toBe('AttackStop'); // stopped, not left to chase
        expect(ap.ownsAttack()).toBe(false);
        expect(ap.targetId()).toBeNull();
        mob(-2, 3100, 3000);
        ap.tick(t0 + 1300);
        expect(attackTargets()).toEqual([-1, -2]); // and it fights again around the respawn point
    });

    it('a closed socket stops it quietly and the next world entry wipes it', () => {
        mob(-1, 1100);
        ap.tick(t0);
        serve(t0);
        expect(ap.ownsAttack()).toBe(true);
        net.open = false;
        net.sent.length = 0;
        const tried = net.attempts.length;
        run(t0 + 500, t0 + 20000);
        expect(net.attempts.length).toBe(tried); // nothing is even tried while the socket is down
        net.open = true;
        state.beginSession(2); // the reconnect enters the world again
        expect(ap.targetId()).toBeNull();
        expect(ap.ownsAttack()).toBe(false);
        expect(state.autopilot.text()).toBe('');
        state.selfPlayer.stopAt({ x: 1000, y: 1000 });
        mob(-1, 1100);
        ap.tick(t0 + 21000);
        expect(attackTargets()).toEqual([-1]); // a fresh engage, not held back by the old throttle
    });

    it('a new session clears the fight and the memory', () => {
        mob(-1, 1100);
        ap.tick(t0);
        state.beginSession(2);
        expect(ap.targetId()).toBeNull();
        expect(ap.ownsAttack()).toBe(false);
    });
});

describe('state event wiring', () => {
    it('own_cast_started / own_cast_interrupted / combat_hit reach it through GameState', () => {
        mob(-1, 1100);
        mob(-2, 1180);
        state.emit('combat_hit', -2, 1); // a monster hit us
        ap.tick(t0);
        serve(t0);
        expect(attackTargets()).toEqual([-2]); // retaliation, via the event
        // A hand-cast Bolt: the cast runs to t0+1000 on the server clock.
        state.emit('own_cast_started', 2, t0 - 500, t0 + 1000);
        env.clock.t = t0;
        run(t0 + 200, t0 + 900);
        expect(state.autopilot.reason).toBe('casting');
        env.clock.t = t0 + 1000;
        state.emit('own_cast_interrupted', 2, 'no_mana'); // refused / cut short: the 150 ms margin starts now
        ap.tick(t0 + 1100);
        expect(state.autopilot.reason).toBe('casting');
        ap.tick(t0 + 1200);
        expect(state.autopilot.reason).not.toBe('casting');
    });

    it('dispose unsubscribes', () => {
        ap.dispose();
        mob(-1, 1100);
        state.emit('combat_hit', -1, 1);
        state.controls.setAutoMode(AutoMode.OFF);
        expect(net.types()).toEqual([]);
    });
});
