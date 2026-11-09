// Port of the decision-table half of clientGodot/tests/test_world_clicks.gd: what a mouse click or a finger tap on the
// world does (the hit-test-by-radius half is legacy there and not ported: the picker resolves the hit).
import { describe, it, expect, beforeEach } from 'vitest';
import { TargetingController } from '../../src/app/controllers/targetingController.js';
import { HotbarController } from '../../src/app/controllers/hotbarController.js';
import { WorldClickController, BUTTON_LEFT, BUTTON_RIGHT } from '../../src/app/controllers/worldClickController.js';
import { INTERACT_NPC, INTERACT_ITEM, INTERACT_RESOURCE } from '../../src/model/targetingState.js';
import { makeEnv, addNpc } from './harness.js';

let env;
let hotbar;
let clicks;
const L = BUTTON_LEFT;
const R = BUTTON_RIGHT;
const hit = (kind, id) => ({ kind, id });
const npc = (id) => hit('npc', id);

beforeEach(() => {
    env = makeEnv({ catalog: false });
    const targeting = new TargetingController(env.state, env.commands);
    hotbar = new HotbarController(env.state, env.commands, env.clock);
    clicks = new WorldClickController(env.state, env.commands, targeting, hotbar);
});

describe('left click (select only)', () => {
    it('selects an NPC without sending anything', () => {
        addNpc(env.state, -1, { x: 100, y: 100 }, 'Civilian');
        clicks.handleClickOn(L, npc(-1), null);
        expect(env.state.targeting.targetId).toBe(-1);
        expect(env.net.types()).toEqual([]);
    });

    it('on the ground, the sky, loot or a node clears the selection and never interacts', () => {
        addNpc(env.state, -1, { x: 100, y: 100 }, 'Civilian');
        clicks.handleClickOn(L, npc(-1), null);
        clicks.handleClickOn(L, null, { x: 5000, y: 5000 });
        expect(env.state.targeting.hasTarget()).toBe(false);
        clicks.handleClickOn(L, npc(-1), null);
        clicks.handleClickOn(L, hit('item', 9), null);
        expect(env.state.targeting.hasTarget()).toBe(false);
        clicks.handleClickOn(L, npc(-1), null);
        clicks.handleClickOn(L, hit('node', 5), null);
        expect(env.state.targeting.hasTarget()).toBe(false);
        expect(env.net.types()).not.toContain('PickupItem');
        expect(env.net.types()).not.toContain('GatherStart');
    });

    it('a left click on empty space still deselects (no ground point either)', () => {
        addNpc(env.state, -1, { x: 100, y: 100 }, 'Civilian');
        clicks.handleClickOn(L, npc(-1), null);
        clicks.handleClickOn(L, {}, null);
        expect(env.state.targeting.hasTarget()).toBe(false);
    });

    it('selects a player', () => {
        env.state.world.getOrCreatePlayer(42, 'Bob').stopAt({ x: 500, y: 500 });
        clicks.handleClickOn(L, hit('player', 42), null);
        expect(env.state.targeting.targetId).toBe(42);
    });

    it('accepts the string buttons too', () => {
        addNpc(env.state, -1, { x: 100, y: 100 }, 'Monster');
        clicks.handleClickOn('left', npc(-1), null);
        expect(env.state.targeting.targetId).toBe(-1);
        clicks.handleClickOn('right', npc(-1), null);
        expect(env.net.last().type).toBe('AttackStart');
    });
});

describe('right click (act)', () => {
    it('on a monster starts an attack, ignoring the force modifier', () => {
        addNpc(env.state, -1, { x: 100, y: 100 });
        clicks.handleClickOn(R, npc(-1), null, false);
        expect(env.net.last().type).toBe('AttackStart');
        expect(env.net.last().payload).toEqual({ targetId: -1, force: false });
        env.net.sent.length = 0;
        env.state.targeting.clearTarget();
        clicks.handleClickOn(R, npc(-1), null, true);
        expect(env.net.last().payload.force).toBe(false); // force is a Civilian/Merchant/Guard/player gesture
    });

    it('on peaceful NPCs interacts through the server and drops the combat target', () => {
        for (const kind of ['Civilian', 'Merchant', 'Guard']) {
            env.net.sent.length = 0;
            env.state.world.npcs.clear();
            addNpc(env.state, -7, { x: 100, y: 100 }, kind);
            clicks.handleClickOn(R, npc(-7), null, false);
            expect(env.net.types().at(-1), kind).toBe('InteractNpc');
            expect(env.net.last().payload, kind).toEqual({ npcId: -7 });
            expect(env.state.targeting.interactKind, kind).toBe(INTERACT_NPC);
            expect(env.state.targeting.hasTarget(), kind).toBe(false);
        }
    });

    it('force turns talk into an attack for Civilian / Merchant / Guard', () => {
        for (const kind of ['Civilian', 'Merchant', 'Guard']) {
            env.net.sent.length = 0;
            env.state.world.npcs.clear();
            env.state.targeting.clearTarget();
            addNpc(env.state, -7, { x: 100, y: 100 }, kind);
            clicks.handleClickOn(R, npc(-7), null, true);
            expect(env.net.last().type, kind).toBe('AttackStart');
            expect(env.net.last().payload, kind).toEqual({ targetId: -7, force: true });
        }
    });

    it('on an unknown NPC kind (or one that is gone) is inert', () => {
        addNpc(env.state, -7, { x: 100, y: 100 }, 'Scenery');
        clicks.handleClickOn(R, npc(-7), null);
        clicks.handleClickOn(R, npc(-99), null);
        expect(env.net.types()).toEqual([]);
    });

    it('on a player attacks with the force flag', () => {
        env.state.world.getOrCreatePlayer(42, 'Bob').stopAt({ x: 100, y: 100 });
        clicks.handleClickOn(R, hit('player', 42), null, true);
        expect(env.net.last().payload).toEqual({ targetId: 42, force: true });
    });

    it('on loot picks it up and rings it; on a node gathers and rings it', () => {
        clicks.handleClickOn(R, hit('item', 9), null);
        expect(env.net.last().type).toBe('PickupItem');
        expect(env.net.last().payload).toEqual({ objectId: 9 });
        expect(env.state.targeting.interactKind).toBe(INTERACT_ITEM);
        expect(env.state.targeting.interactId).toBe(9);
        clicks.handleClickOn(R, hit('node', 5), null);
        expect(env.net.last().type).toBe('GatherStart');
        expect(env.state.targeting.interactKind).toBe(INTERACT_RESOURCE);
    });

    it('on the ground moves and keeps the selection', () => {
        addNpc(env.state, -1, { x: 100, y: 100 });
        clicks.handleClickOn(L, npc(-1), null);
        env.net.sent.length = 0;
        clicks.handleClickOn(R, null, { x: 3000, y: 3000 });
        expect(env.net.types()).toEqual(['GatherStop', 'MoveRequest']);
        expect(env.net.last().payload.dest).toEqual({ x: 3000, y: 3000, z: 0 });
        expect(env.state.targeting.targetId).toBe(-1); // moving away must not drop the selection
    });

    it('on the ground clears the interact ring and forgets the attack anchor', () => {
        env.state.targeting.setInteract(INTERACT_NPC, -7);
        clicks.handleClickOn(R, null, { x: 3000, y: 3000 });
        expect(env.state.targeting.hasInteract()).toBe(false);

        addNpc(env.state, -1, { x: 100, y: 100 });
        clicks.handleClickOn(R, npc(-1), null);
        expect(env.state.targeting.isAttacking(-1)).toBe(true);
        clicks.handleClickOn(R, {}, { x: 321, y: 654 });
        expect(env.state.targeting.isAttacking(-1)).toBe(false);
        expect(env.state.targeting.targetId).toBe(-1);
    });

    it('on the sky (no hit, no ground) does nothing', () => {
        clicks.handleClickOn(R, null, null);
        expect(env.net.types()).toEqual([]);
    });

    it('on bare ground is ignored while the stick drives, but a monster still acts', () => {
        env.state.stickDriving = true;
        clicks.handleClickOn(R, {}, { x: 321, y: 654 });
        expect(env.net.types()).toEqual([]);
        addNpc(env.state, -1, { x: 100, y: 100 });
        clicks.handleClickOn(R, npc(-1), null);
        expect(env.net.last().type).toBe('AttackStart');
        env.net.sent.length = 0;
        env.state.stickDriving = false;
        clicks.handleClickOn(R, {}, { x: 321, y: 654 });
        expect(env.net.types()).toEqual(['GatherStop', 'MoveRequest']);
    });
});

describe('an armed ground skill', () => {
    beforeEach(() => {
        env.state.hotbar.setCatalog([{ templateId: 3, name: 'Blink', isGroundTargeted: true, radius: 50 }]);
        addNpc(env.state, -1, { x: 100, y: 100 });
    });

    it('left confirms at the ground point and ignores what is under it; right cancels and never attacks', () => {
        hotbar.press(3);
        clicks.handleClickOn(R, npc(-1), { x: 100, y: 100 });
        expect(hotbar.isAiming()).toBe(false);
        expect(env.net.types()).toEqual([]);

        hotbar.press(3);
        clicks.handleClickOn(L, npc(-1), { x: 700, y: 800 });
        expect(env.net.last().type).toBe('CastSkillStart');
        expect(env.net.last().payload.pos).toEqual({ x: 700, y: 800, z: 0 });
        expect(env.state.targeting.hasTarget()).toBe(false);
    });

    it('over the sky waits, and right-click still cancels', () => {
        hotbar.press(3);
        clicks.handleClickOn(L, {}, null);
        expect(hotbar.isAiming()).toBe(true);
        expect(env.net.types()).toEqual([]);
        clicks.handleClickOn(R, {}, null);
        expect(hotbar.isAiming()).toBe(false);
    });
});

describe('taps (the touch twin of a click)', () => {
    it('a monster: the first tap selects, the second attacks, a third changes nothing', () => {
        addNpc(env.state, -1, { x: 100, y: 100 });
        clicks.handleTapOn(npc(-1), { x: 100, y: 100 });
        expect(env.state.targeting.targetId).toBe(-1);
        expect(env.net.types()).toEqual([]); // the first tap only selects
        clicks.handleTapOn(npc(-1), { x: 100, y: 100 });
        expect(env.net.last().type).toBe('AttackStart');
        expect(env.net.last().payload).toEqual({ targetId: -1, force: false });
        clicks.handleTapOn(npc(-1), { x: 100, y: 100 });
        expect(env.net.types()).toEqual(['AttackStart']);
    });

    it('another monster moves the selection instead of attacking', () => {
        addNpc(env.state, -1, { x: 100, y: 100 });
        addNpc(env.state, -2, { x: 400, y: 100 });
        clicks.handleTapOn(npc(-1), null);
        clicks.handleTapOn(npc(-1), null); // fighting -1
        env.net.sent.length = 0;
        clicks.handleTapOn(npc(-2), null);
        expect(env.state.targeting.targetId).toBe(-2);
        expect(env.net.types()).toEqual(['AttackStop']); // selectTarget stops the old swing, it does not start a new one
    });

    it('a peaceful NPC: select, then talk through the server; the ringed NPC counts as chosen', () => {
        addNpc(env.state, -7, { x: 100, y: 100 }, 'Merchant');
        clicks.handleTapOn(npc(-7), null);
        expect(env.state.targeting.targetId).toBe(-7); // the target panel shows who it is
        expect(env.net.types()).toEqual([]);
        clicks.handleTapOn(npc(-7), null);
        expect(env.net.last().type).toBe('InteractNpc');
        expect(env.state.targeting.interactKind).toBe(INTERACT_NPC);
        expect(env.state.targeting.hasTarget()).toBe(false);
        env.net.sent.length = 0;
        clicks.handleTapOn(npc(-7), null);
        expect(env.net.types()).toEqual(['GatherStop', 'InteractNpc']); // the defensive gather stop, then the talk again
    });

    it('a player: select, then attack without force', () => {
        env.state.world.getOrCreatePlayer(42, 'Bob').stopAt({ x: 500, y: 500 });
        clicks.handleTapOn(hit('player', 42), null);
        expect(env.state.targeting.targetId).toBe(42);
        expect(env.net.types()).toEqual([]);
        clicks.handleTapOn(hit('player', 42), null);
        expect(env.net.last().payload).toEqual({ targetId: 42, force: false });
    });

    it('loot: the first tap rings it, the second picks it up', () => {
        clicks.handleTapOn(hit('item', 9), null);
        expect(env.state.targeting.interactKind).toBe(INTERACT_ITEM);
        expect(env.state.targeting.interactId).toBe(9);
        expect(env.net.count('PickupItem')).toBe(0);
        clicks.handleTapOn(hit('item', 9), null);
        expect(env.net.last().type).toBe('PickupItem');
        expect(env.net.last().payload).toEqual({ objectId: 9 });
    });

    it('a resource node: ring, then gather', () => {
        clicks.handleTapOn(hit('node', 5), null);
        expect(env.state.targeting.interactKind).toBe(INTERACT_RESOURCE);
        expect(env.state.targeting.interactId).toBe(5);
        expect(env.net.types()).not.toContain('GatherStart');
        clicks.handleTapOn(hit('node', 5), null);
        expect(env.net.last().type).toBe('GatherStart');
        expect(env.net.last().payload).toEqual({ objectId: 5 });
    });

    it('a different ringed thing moves the ring without acting', () => {
        clicks.handleTapOn(hit('item', 9), null);
        clicks.handleTapOn(hit('item', 10), null);
        expect(env.state.targeting.interactId).toBe(10);
        expect(env.net.types()).not.toContain('PickupItem');
    });

    it('a tap on loot clears a selected monster (combat and interaction are exclusive)', () => {
        addNpc(env.state, -1, { x: 100, y: 100 });
        clicks.handleTapOn(npc(-1), null);
        clicks.handleTapOn(hit('item', 9), null);
        expect(env.state.targeting.hasTarget()).toBe(false);
    });

    it('a tap on the ground clears target and ring and never walks', () => {
        addNpc(env.state, -1, { x: 100, y: 100 });
        clicks.handleTapOn(npc(-1), null);
        env.net.sent.length = 0;
        clicks.handleTapOn({}, { x: 900, y: 900 });
        expect(env.state.targeting.hasTarget()).toBe(false);
        clicks.handleTapOn(null, { x: 900, y: 900 });
        clicks.handleTapOn(null, null); // the sky
        expect(env.net.types()).not.toContain('MoveRequest');

        clicks.handleTapOn(hit('item', 9), null);
        clicks.handleTapOn({}, { x: 900, y: 900 });
        expect(env.state.targeting.hasInteract()).toBe(false);
    });

    it('while aiming a tap confirms the cast at the tapped ground, selecting nothing; over the sky it waits', () => {
        env.state.hotbar.setCatalog([{ templateId: 3, name: 'Blink', isGroundTargeted: true, radius: 50 }]);
        addNpc(env.state, -1, { x: 100, y: 100 });
        hotbar.press(3);
        clicks.handleTapOn(npc(-1), { x: 700, y: 800 });
        expect(env.net.last().type).toBe('CastSkillStart');
        expect(env.net.last().payload.pos).toEqual({ x: 700, y: 800, z: 0 }); // the ground under the finger, not the monster
        expect(env.state.targeting.hasTarget()).toBe(false);
        expect(hotbar.isAiming()).toBe(false);

        env.net.sent.length = 0;
        hotbar.press(3);
        clicks.handleTapOn(null, null);
        expect(hotbar.isAiming()).toBe(true);
        expect(env.net.types()).toEqual([]);
    });
});
