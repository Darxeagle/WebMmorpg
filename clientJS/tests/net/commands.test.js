// Port of clientGodot/tests/test_net.gd (command shapes, router, null stripping).
import { describe, it, expect, beforeEach } from 'vitest';
import { Clock } from '../../src/net/clock.js';
import { GameCommands, MAX_CHAT_LENGTH } from '../../src/net/commands.js';
import { NetworkClient } from '../../src/net/networkClient.js';
import { stripNulls, id, int, point, frameFits } from '../../src/net/wire.js';

const SERVER_MS = 1_800_000_000_000;

function fakeNet() {
    return {
        sent: [],
        open: true,
        isOpen() { return this.open; },
        send(obj) { if (!this.open) return false; this.sent.push(obj); return true; },
        last() { return this.sent[this.sent.length - 1]; },
    };
}

describe('GameCommands', () => {
    let net;
    let cmd;
    beforeEach(() => {
        net = fakeNet();
        cmd = new GameCommands(net, new Clock({ now: () => SERVER_MS }));
    });

    it('MoveRequest rounds the destination and carries targetId null and an epoch clientTime', () => {
        cmd.moveTo(100.4, 200.6);
        const p = net.last();
        expect(p.type).toBe('MoveRequest');
        expect(p.payload.dest).toEqual({ x: 100, y: 201, z: 0 });
        expect(p.payload.targetId).toBeNull();
        expect(p.clientTime).toBe(SERVER_MS);
    });

    it('serializes integers without a decimal point and never NaN', () => {
        cmd.moveTo(10, 20);
        cmd.attackStart(-5, true);
        cmd.buyItem(-3, 7, 1);
        cmd.moveTo(NaN, Infinity);
        expect(JSON.stringify(net.sent[0].payload)).toContain('"x":10');
        expect(JSON.stringify(net.sent[0].payload)).not.toContain('10.0');
        expect(JSON.stringify(net.sent[1].payload)).toContain('"targetId":-5');
        expect(JSON.stringify(net.sent[2].payload)).toContain('"merchantId":-3');
        expect(String(net.sent[0].clientTime)).not.toContain('.');
        expect(JSON.stringify(net.sent[3])).not.toMatch(/NaN|null.*Infinity|Infinity/);
        expect(net.sent[3].payload.dest).toEqual({ x: 0, y: 0, z: 0 });
    });

    it('rounds halves away from zero like Godot roundf and never yields -0', () => {
        expect(int(2.5)).toBe(3);
        expect(int(-2.5)).toBe(-3);
        expect(Object.is(int(-0.2), 0)).toBe(true);
        expect(point(-0.4, 0.4)).toEqual({ x: 0, y: 0, z: 0 });
        expect(Object.is(point(-0.4, 0).x, 0)).toBe(true);
        expect(id(5.9)).toBe(5);
        expect(id(-5.9)).toBe(-5);
        expect(id('7')).toBe(7);
        expect(id(undefined)).toBe(0);
    });

    it('attack commands', () => {
        cmd.attackStart(-9, true);
        expect(net.last().type).toBe('AttackStart');
        expect(net.last().payload).toEqual({ targetId: -9, force: true });
        cmd.attackStart(4);
        expect(net.last().payload).toEqual({ targetId: 4, force: false });
        cmd.attackStop();
        expect(net.last().type).toBe('AttackStop');
        expect('payload' in net.last()).toBe(false);
    });

    it('gather and pickup', () => {
        cmd.gatherStart(12);
        expect(net.last().payload).toEqual({ objectId: 12 });
        cmd.gatherStop();
        expect(net.last().type).toBe('GatherStop');
        cmd.pickupItem(77);
        expect(net.last().type).toBe('PickupItem');
        expect(net.last().payload).toEqual({ objectId: 77 });
    });

    it('inventory commands', () => {
        cmd.equipItem(5);
        expect(net.last().type).toBe('EquipItem');
        expect(net.last().payload).toEqual({ objectId: 5 });
        cmd.unequipItem('Weapon');
        expect(net.last().type).toBe('UnequipItem');
        expect(net.last().payload).toEqual({ slot: 'Weapon' });
    });

    it('UseItem sends the bag item\'s object id as an int', () => {
        cmd.useItem(41);
        expect(net.last().type).toBe('UseItem');
        expect(net.last().payload).toEqual({ objectId: 41 });
        cmd.useItem(41.0);
        expect(net.last().payload).toEqual({ objectId: 41 });
    });

    it('shop commands', () => {
        cmd.openShop(-4);
        expect(net.last().payload).toEqual({ merchantId: -4 });
        cmd.buyItem(-4, 3, 2);
        expect(net.last().payload).toEqual({ merchantId: -4, templateId: 3, count: 2 });
        cmd.sellItem(-4, 90, 1);
        expect(net.last().payload).toEqual({ merchantId: -4, objectId: 90, count: 1 });
    });

    it('crafting commands', () => {
        cmd.openCraft(-9);
        expect(net.last().type).toBe('OpenCraft');
        expect(net.last().payload).toEqual({ npcId: -9 });
        cmd.craftItem(-9, 3.0);
        expect(net.last().type).toBe('CraftItem');
        expect(JSON.stringify(net.last().payload)).toBe('{"npcId":-9,"recipeId":3}');
    });

    it('TalkToNpc only includes a quest id when given (0 is a quest id)', () => {
        cmd.talkToNpc(-2);
        expect(net.last().payload).toEqual({ npcId: -2 });
        cmd.talkToNpc(-2, 14);
        expect(net.last().payload).toEqual({ npcId: -2, questId: 14 });
        cmd.talkToNpc(-2, 0);
        expect('questId' in net.last().payload).toBe(true);
        cmd.talkToNpc(-2, null);
        expect('questId' in net.last().payload).toBe(false);
    });

    it('quest commands', () => {
        cmd.interactNpc(-1);
        expect(net.last().type).toBe('InteractNpc');
        expect(net.last().payload).toEqual({ npcId: -1 });
        cmd.acceptQuest(-1, 3);
        expect(net.last().payload).toEqual({ npcId: -1, questId: 3 });
        cmd.turnInQuest(-1, 3);
        expect(net.last().type).toBe('TurnInQuest');
        cmd.cancelQuest(3);
        expect(net.last().payload).toEqual({ questId: 3 });
    });

    it('AcceptAutoQuest carries only the quest id (no NPC), as a whole number', () => {
        expect(cmd.acceptAutoQuest(90)).toBe(true);
        expect(net.last().type).toBe('AcceptAutoQuest');
        expect(net.last().payload).toEqual({ questId: 90 });
        cmd.acceptAutoQuest(0);
        expect(net.last().payload).toEqual({ questId: 0 }); // 0 is a real quest id
    });

    it('CastSkillStart variants', () => {
        cmd.castSkillStart(2, -6, null, true);
        expect(net.last().payload).toEqual({ skillId: 2, targetId: -6, pos: null, force: true });
        cmd.castSkillStart(5, null, { x: 300.2, y: 400.7 });
        expect(net.last().payload).toEqual({ skillId: 5, targetId: null, pos: { x: 300, y: 401, z: 0 }, force: false });
        cmd.castSkillStart(1);
        expect(net.last().payload).toEqual({ skillId: 1, targetId: null, pos: null, force: false });
        cmd.castSkillStart(1, 0);
        expect(net.last().payload.targetId).toBe(0);
        cmd.castSkillStop();
        expect(net.last().type).toBe('CastSkillStop');
    });

    it('MoveDir and StopMove shapes', () => {
        cmd.moveDir(135);
        expect(net.last().type).toBe('MoveDir');
        expect(net.last().payload).toEqual({ dir: 135 });
        const text = JSON.stringify(net.last());
        expect(text).toContain('"payload":{"dir":135}');
        expect(text).not.toContain('135.');
        expect(net.last().clientTime).toBe(SERVER_MS);
        cmd.stopMove();
        expect(net.last().type).toBe('StopMove');
        expect('payload' in net.last()).toBe(false);
        expect(JSON.parse(JSON.stringify(net.last())).type).toBe('StopMove');
    });

    it('MoveDir stays inside the server 0..359 range', () => {
        cmd.moveDir(360);
        expect(net.last().payload.dir).toBe(0);
        cmd.moveDir(-90);
        expect(net.last().payload.dir).toBe(270);
        cmd.moveDir(719);
        expect(net.last().payload.dir).toBe(359);
        cmd.moveDir(89.6);
        expect(net.last().payload.dir).toBe(90);
        cmd.moveDir(-0.2);
        expect(Object.is(net.last().payload.dir, 0)).toBe(true);
    });

    it('SetAutoBattle shape, ints and the clientTime the reply acks', () => {
        cmd.setAutoBattle(true, [2, 4]);
        expect(net.last().type).toBe('SetAutoBattle');
        expect(net.last().payload).toEqual({ enabled: true, skills: [2, 4] });
        expect(JSON.stringify(net.last())).toContain('"payload":{"enabled":true,"skills":[2,4]}');
        expect(net.last().clientTime).toBe(SERVER_MS);
        cmd.setAutoBattle(false);
        expect(net.last().payload).toEqual({ enabled: false, skills: [] });
        cmd.setAutoBattle(true, [3.0, '5', 6.4]);
        expect(JSON.stringify(net.last().payload)).toContain('[3,5,6]');
    });

    it('chat and Spawned', () => {
        cmd.sendChatMessage('hello');
        expect(net.last().type).toBe('ChatMessage');
        expect(net.last().payload).toEqual({ text: 'hello' });
        cmd.spawned();
        expect(net.last()).toEqual({ type: 'Spawned' });
    });

    it('chat text is cut to the server limit so the frame stays small', () => {
        cmd.sendChatMessage('x'.repeat(5000));
        expect(net.last().payload.text.length).toBe(MAX_CHAT_LENGTH);
        expect(frameFits(JSON.stringify(net.last()))).toBe(true);
    });

    it('the extra packets the server accepts', () => {
        cmd.inspectItem(9);
        expect(net.last()).toMatchObject({ type: 'InspectItem', payload: { objectId: 9 } });
        cmd.interactFixture(10);
        expect(net.last()).toMatchObject({ type: 'InteractFixture', payload: { objectId: 10 } });
        cmd.interactMachinery(11);
        expect(net.last()).toMatchObject({ type: 'InteractMachinery', payload: { objectId: 11 } });
    });

    it('a closed socket is a silent no-op', () => {
        const real = new NetworkClient({ WebSocketImpl: class {} }); // never connected
        const c = new GameCommands(real, new Clock());
        expect(c.attackStop()).toBe(false);
        expect(c.moveDir(90)).toBe(false);
        expect(c.stopMove()).toBe(false);
        expect(c.setAutoBattle(true, [1])).toBe(false);
        expect(c.spawned()).toBe(false);
        expect(c.isOpen()).toBe(false);
        expect(cmd.isOpen()).toBe(true);
    });
});

describe('wire.stripNulls', () => {
    it('removes null fields recursively and in place', () => {
        const msg = { a: null, b: 1, c: { d: null, e: [{ f: null, g: 2 }, null] }, h: [1, 2] };
        const same = stripNulls(msg);
        expect(same).toBe(msg);
        expect('a' in msg).toBe(false);
        expect(msg.b).toBe(1);
        expect('d' in msg.c).toBe(false);
        expect('f' in msg.c.e[0]).toBe(false);
        expect(msg.c.e[0].g).toBe(2);
        expect(msg.c.e[1]).toBeNull(); // null array elements are left alone
        expect(msg.h).toEqual([1, 2]);
    });

    it('keeps false, 0 and empty strings', () => {
        const m = stripNulls({ a: false, b: 0, c: '', d: undefined });
        expect(m).toMatchObject({ a: false, b: 0, c: '' });
    });
});

describe('wire.frameFits', () => {
    it('accepts frames below 8192 bytes and refuses the rest (UTF-8 bytes, not characters)', () => {
        expect(frameFits('x'.repeat(8191))).toBe(true);
        expect(frameFits('x'.repeat(8192))).toBe(false);
        expect(frameFits('é'.repeat(4000))).toBe(true); // 8000 bytes
        expect(frameFits('é'.repeat(4096))).toBe(false); // 8192 bytes
    });
});
