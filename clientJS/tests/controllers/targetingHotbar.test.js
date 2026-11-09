// Port of clientGodot/tests/test_controllers.gd: the targeting + hotbar controllers (what a click / keypress does to the
// state and which packets it sends).
import { describe, it, expect, beforeEach } from 'vitest';
import { TargetingController } from '../../src/app/controllers/targetingController.js';
import { HotbarController, slotForKey } from '../../src/app/controllers/hotbarController.js';
import { GameCommands } from '../../src/net/commands.js';
import { INTERACT_NPC, INTERACT_ITEM } from '../../src/model/targetingState.js';
import { makeEnv, FakeNet, fakeClock } from './harness.js';

let env;
let targeting;
let hotbar;

function setup(opts) {
    env = makeEnv({ catalog: false, ...opts });
    env.state.hotbar.setCatalog([
        { templateId: 1, name: 'Slash', requiresTarget: true },
        { templateId: 2, name: 'Heal' },
        { templateId: 3, name: 'Blink', isGroundTargeted: true, radius: 80 },
    ]);
    targeting = new TargetingController(env.state, env.commands);
    hotbar = new HotbarController(env.state, env.commands, env.clock);
}

beforeEach(() => setup());

describe('targeting controller', () => {
    it('right-click target sends AttackStart once', () => {
        targeting.setTarget(-3);
        expect(env.net.types()).toEqual(['AttackStart']);
        expect(env.state.targeting.isAttacking(-3)).toBe(true);
        targeting.setTarget(-3);
        expect(env.net.types()).toEqual(['AttackStart']); // re-clicking the same attacked target is a no-op
    });

    it('a force flag is remembered even when the click is deduped', () => {
        targeting.setTarget(-3, false);
        targeting.setTarget(-3, true);
        expect(env.state.targeting.targetForce).toBe(true); // a later hotbar cast must see the new force value
        expect(env.net.sent.length).toBe(1);
    });

    it('switching target sends a fresh AttackStart', () => {
        targeting.setTarget(-3);
        targeting.setTarget(-4, true);
        expect(env.net.types()).toEqual(['AttackStart', 'AttackStart']);
        expect(env.net.last().payload).toEqual({ targetId: -4, force: true });
        expect(env.state.targeting.targetId).toBe(-4);
    });

    it('left-click select never starts an auto-attack', () => {
        targeting.selectTarget(-3);
        expect(env.state.targeting.targetId).toBe(-3);
        expect(env.state.targeting.isAttacking(-3)).toBe(false);
        targeting.selectTarget(-3);
        expect(env.net.types()).toEqual([]);
    });

    it('selecting a new target stops the running attack', () => {
        targeting.setTarget(-3);
        env.net.sent.length = 0;
        targeting.selectTarget(-4);
        expect(env.net.types()).toEqual(['AttackStop']);
        expect(env.state.targeting.targetId).toBe(-4);
        expect(env.state.targeting.isAttacking(-4)).toBe(false);
    });

    it('a right-click after a select-only still attacks (select must not trip the dedup)', () => {
        targeting.selectTarget(-3);
        targeting.setTarget(-3);
        expect(env.net.types()).toEqual(['AttackStart']);
    });

    it('clearTarget stops the attack and the gather; with no target only the defensive gather stop', () => {
        targeting.setTarget(-3);
        env.net.sent.length = 0;
        targeting.clearTarget();
        expect(env.net.types()).toEqual(['AttackStop', 'GatherStop']);
        expect(env.state.targeting.hasTarget()).toBe(false);
        targeting.clearTarget();
        expect(env.net.types()).toEqual(['AttackStop', 'GatherStop', 'GatherStop']);
    });

    it('combat and interaction targets are mutually exclusive', () => {
        targeting.setInteract(INTERACT_NPC, -7);
        expect(env.state.targeting.hasInteract()).toBe(true);
        targeting.setTarget(-3);
        expect(env.state.targeting.hasInteract()).toBe(false);
        targeting.setInteract(INTERACT_ITEM, 9);
        targeting.selectTarget(-4);
        expect(env.state.targeting.hasInteract()).toBe(false);
    });

    it('an own cast that stopped lets the attack restart', () => {
        targeting.setTarget(-3);
        targeting.onOwnCastStopped();
        expect(env.state.targeting.hasTarget()).toBe(true);
        targeting.setTarget(-3);
        expect(env.net.types()).toEqual(['AttackStart', 'AttackStart']);
    });

    it('setTarget reports whether the attack could be sent, and claims nothing when it could not', () => {
        expect(targeting.setTarget(-3)).toBe(true);
        expect(targeting.setTarget(-3)).toBe(true); // deduped, but the attack is on
        expect(env.net.types()).toEqual(['AttackStart']);

        const dead = new FakeNet();
        dead.open = false;
        const offline = new TargetingController(env.state, new GameCommands(dead, fakeClock()));
        env.state.targeting.clearTarget();
        expect(offline.setTarget(-5)).toBe(false);
        expect(env.state.targeting.hasTarget()).toBe(true); // the monster is still selected
        expect(env.state.targeting.isAttacking(-5)).toBe(false); // ...but no attack is claimed
    });

    it('resend skips the dedup', () => {
        targeting.setTarget(-3);
        targeting.setTarget(-3, false, true);
        expect(env.net.types()).toEqual(['AttackStart', 'AttackStart']);
        expect(env.state.targeting.isAttacking(-3)).toBe(true);
    });

    it('stopAttack keeps the selection and forgets the anchor', () => {
        targeting.setTarget(-3);
        env.net.sent.length = 0;
        expect(targeting.stopAttack()).toBe(true);
        expect(env.net.types()).toEqual(['AttackStop']); // no GatherStop, no deselect
        expect(env.state.targeting.targetId).toBe(-3);
        expect(env.state.targeting.isAttacking(-3)).toBe(false);
        targeting.setTarget(-3);
        expect(env.net.types()).toEqual(['AttackStop', 'AttackStart']);
    });

    it('beginManualMove is the shared pre-move cleanup', () => {
        targeting.selectTarget(-3);
        targeting.setInteract(INTERACT_ITEM, 9);
        env.state.targeting.attackTargetId = -3;
        let fired = 0;
        targeting.on('manual_move_started', () => fired++);
        targeting.beginManualMove();
        expect(env.net.types()).toEqual(['GatherStop']); // defensive, like the server's own cancels
        expect(env.state.targeting.hasInteract()).toBe(false);
        expect(env.state.targeting.attackTargetId).toBeNull(); // the move cancels the attack: no stale anchor
        expect(env.state.targeting.targetId).toBe(-3); // walking away does not deselect
        expect(fired).toBe(1);
    });
});

describe('hotbar controller', () => {
    it('a target skill needs a target', () => {
        const flashes = [];
        env.state.hotbar.on('flash_requested', (t) => flashes.push(t));
        hotbar.press(1);
        expect(flashes).toEqual(['No target']);
        expect(env.net.types()).toEqual([]);
    });

    it('a target skill uses the selection and its force', () => {
        targeting.setTarget(-3, true);
        env.net.sent.length = 0;
        hotbar.press(1);
        expect(env.net.last().payload).toEqual({ skillId: 1, targetId: -3, pos: null, force: true });
        targeting.selectTarget(-4); // left-click select resets force
        env.net.sent.length = 0;
        hotbar.press(1, true); // ...but a modifier held on the hotbar press still forces
        expect(env.net.last().payload.force).toBe(true);
        hotbar.press(1, false);
        expect(env.net.last().payload.force).toBe(false);
    });

    it('a self skill casts immediately', () => {
        hotbar.press(2);
        expect(env.net.last().payload).toEqual({ skillId: 2, targetId: null, pos: null, force: false });
    });

    it('an unknown slot is ignored', () => {
        hotbar.press(9);
        expect(env.net.types()).toEqual([]);
    });

    it('a ground skill arms, previews, then confirms at the world point', () => {
        hotbar.press(3);
        expect(hotbar.isAiming()).toBe(true);
        expect(env.net.types()).toEqual([]); // arming sends nothing
        hotbar.updateAim({ x: 200, y: 300 });
        expect(hotbar.preview).toEqual({ x: 200, y: 300, radius: 80 });
        hotbar.confirmAim({ x: 210.2, y: 310.8 });
        expect(hotbar.isAiming()).toBe(false);
        expect(hotbar.preview).toBeNull();
        expect(env.net.last().payload).toEqual({ skillId: 3, targetId: null, pos: { x: 210, y: 311, z: 0 }, force: false });
    });

    it('an aim can be cancelled without sending', () => {
        hotbar.press(3);
        hotbar.cancelAim();
        expect(hotbar.isAiming()).toBe(false);
        hotbar.confirmAim({ x: 1, y: 1 });
        expect(env.net.types()).toEqual([]);
    });

    it('activating another slot cancels a pending aim', () => {
        hotbar.press(3);
        hotbar.press(2);
        expect(hotbar.isAiming()).toBe(false);
        expect(env.net.types()).toEqual(['CastSkillStart']);
    });

    it('aim_changed fires on arm, update and cancel', () => {
        let n = 0;
        hotbar.on('aim_changed', () => n++);
        hotbar.press(3);
        expect(n).toBe(1);
        hotbar.updateAim({ x: 1, y: 1 });
        expect(n).toBe(2);
        hotbar.cancelAim();
        expect(n).toBe(3);
        hotbar.cancelAim(); // nothing to cancel
        expect(n).toBe(3);
    });

    it('isManualSkill: swings, monster skills and unknown ids are not the player\'s', () => {
        env = makeEnv();
        expect(env.state.hotbar.isManualSkill(1)).toBe(false); // Combat
        expect(env.state.hotbar.isManualSkill(9)).toBe(false); // Monster
        expect(env.state.hotbar.isManualSkill(77)).toBe(false); // unknown
        expect(env.state.hotbar.isManualSkill(2)).toBe(true);
        hotbar = new HotbarController(env.state, env.commands, env.clock);
        expect(hotbar.isManualSkill(4)).toBe(true);
    });

    it('key mapping: 1-9 then 0 for the 10th slot, numpad digits the same', () => {
        expect(slotForKey('1')).toBe(0);
        expect(slotForKey('9')).toBe(8);
        expect(slotForKey('0')).toBe(9);
        expect(slotForKey('Digit5')).toBe(4);
        expect(slotForKey('Numpad0')).toBe(9);
        expect(slotForKey('a')).toBe(-1);
        expect(slotForKey('12')).toBe(-1);
        expect(hotbar.templateForKey('3')).toBe(3); // setup() catalog: ids 1, 2, 3 in slots 0, 1, 2
        expect(hotbar.templateForKey('4')).toBe(0); // an empty slot
        expect(hotbar.templateForKey('a')).toBe(0);
        expect(hotbar.keyLabelFor(2)).toBe('2');
        expect(hotbar.keyLabelFor(77)).toBe('');
    });
});

describe('hotbar controller, learned skills', () => {
    // Catalog (setup): 1 Slash (targeted), 2 Heal, 3 Blink (ground). Skill 2 unlocks at level 3, skill 1 is learned, skill 3 is grant-only.
    function learn(ids) {
        env.state.hotbar.setCatalog([
            { templateId: 1, name: 'Slash', requiresTarget: true, unlockLevel: 0 },
            { templateId: 2, name: 'Heal', unlockLevel: 3 },
            { templateId: 3, name: 'Blink', isGroundTargeted: true, radius: 80, unlockLevel: -1 },
            { templateId: 4, name: 'Dash', unlockLevel: 5 },
        ]);
        env.state.hotbar.setLearned(ids);
    }

    it('number keys count the displayed slots: a hidden skill takes no key, a locked slot keeps its own', () => {
        learn([1]);
        expect(env.state.hotbar.displayedSkills().map((s) => s.templateId)).toEqual([1, 2, 4]);
        expect(hotbar.templateForKey('Digit1')).toBe(1);
        expect(hotbar.templateForKey('Digit2')).toBe(2); // locked, but still slot 2
        expect(hotbar.templateForKey('Digit3')).toBe(4); // grant-only skill 3 is hidden: key 3 is Dash
        expect(hotbar.templateForKey('Digit4')).toBe(0);
        expect(hotbar.keyLabelFor(4)).toBe('3');
        expect(hotbar.keyLabelFor(3)).toBe(''); // hidden: no slot, no key
        learn([1, 3]);
        expect(hotbar.templateForKey('Digit3')).toBe(3); // now learned, in its templateId place
        expect(hotbar.templateForKey('Digit4')).toBe(4);
    });

    it('pressing a locked slot flashes the level it opens at and sends nothing', () => {
        learn([1]);
        const flashes = [];
        env.state.hotbar.on('flash_requested', (t) => flashes.push(t));
        hotbar.press(2);
        hotbar.press(4);
        expect(flashes).toEqual(['Откроется на уровне 3', 'Откроется на уровне 5']);
        expect(env.net.sent).toEqual([]);
    });

    it('pressing a hidden (grant-only, not learned) skill does nothing at all', () => {
        learn([1]);
        const flashes = [];
        env.state.hotbar.on('flash_requested', (t) => flashes.push(t));
        hotbar.press(3);
        expect(flashes).toEqual([]);
        expect(hotbar.isAiming()).toBe(false);
        expect(env.net.sent).toEqual([]);
    });

    it('a learned skill casts as before, including the ground aim', () => {
        learn([1, 2, 3]);
        hotbar.press(2);
        expect(env.net.types()).toEqual(['CastSkillStart']);
        hotbar.press(3);
        expect(hotbar.isAiming()).toBe(true);
    });

    it('no LearnedSkills ever received: today\'s behaviour, every catalog skill is usable', () => {
        env.state.hotbar.setCatalog([{ templateId: 2, name: 'Heal', unlockLevel: 3 }]);
        hotbar.press(2);
        expect(env.net.types()).toEqual(['CastSkillStart']);
    });
});

describe('hotbar controller, joystick scheme (aiming with a finger)', () => {
    beforeEach(() => {
        setup({ joystick: true, selfAt: { x: 500, y: 600 } });
    });

    it('arming a ground skill puts the reticle at the player\'s feet, with one redraw', () => {
        let changes = 0;
        hotbar.on('aim_changed', () => changes++);
        hotbar.press(3);
        expect(hotbar.isAiming()).toBe(true);
        expect(hotbar.preview).toEqual({ x: 500, y: 600, radius: 80 }); // a touch has no cursor: armed must be visible
        expect(changes).toBe(1);
        expect(env.net.types()).toEqual([]);
    });

    it('the feet are the INTERPOLATED position', () => {
        env.state.selfPlayer.setMove({ x: 500, y: 600 }, { x: 700, y: 600 }, 1_000_000 - 500, 1_000_000 + 500);
        hotbar.press(3);
        expect(hotbar.preview.x).toBeCloseTo(600);
    });

    it('pressing the armed slot again cancels the aim, a third press arms again', () => {
        hotbar.press(3);
        hotbar.press(3);
        expect(hotbar.isAiming()).toBe(false);
        expect(hotbar.preview).toBeNull();
        expect(env.net.types()).toEqual([]);
        hotbar.press(3);
        expect(hotbar.isAiming()).toBe(true);
    });

    it('another slot still replaces the armed one; a self skill casts and ends the aim', () => {
        env.state.hotbar.setCatalog([
            { templateId: 2, name: 'Heal' },
            { templateId: 3, name: 'Blink', isGroundTargeted: true, radius: 80 },
            { templateId: 4, name: 'Nova', isGroundTargeted: true, radius: 120 },
        ]);
        hotbar.press(3);
        hotbar.press(4);
        expect(hotbar.isAiming()).toBe(true);
        expect(hotbar.pendingSkill.templateId).toBe(4);
        expect(hotbar.preview.radius).toBe(120);
        hotbar.press(2);
        expect(hotbar.isAiming()).toBe(false);
        expect(env.net.types()).toEqual(['CastSkillStart']);
    });

    it('targeted and self skills behave as before (each press is a cast)', () => {
        hotbar.press(1);
        expect(env.net.types()).toEqual([]); // no target
        targeting.setTarget(-3);
        env.net.sent.length = 0;
        hotbar.press(1);
        hotbar.press(1);
        expect(env.net.types()).toEqual(['CastSkillStart', 'CastSkillStart']);
    });
});

describe('hotbar controller, mouse scheme', () => {
    it('arming leaves the reticle to the cursor; pressing the armed slot re-arms it', () => {
        hotbar.press(3);
        expect(hotbar.isAiming()).toBe(true);
        expect(hotbar.preview).toBeNull(); // nothing until the cursor moves
        hotbar.updateAim({ x: 10, y: 10 });
        hotbar.press(3);
        expect(hotbar.isAiming()).toBe(true);
        expect(hotbar.preview).toBeNull(); // re-armed from scratch
    });
});
