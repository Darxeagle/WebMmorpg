import { describe, it, expect } from 'vitest';
import { PlayerModel } from '../../src/model/playerModel.js';
import { NpcModel } from '../../src/model/npcModel.js';
import { ActorModel } from '../../src/model/actorModel.js';

describe('ActorModel movement', () => {
    it('stands still without a move', () => {
        const p = new PlayerModel(7, 'Ann');
        p.stopAt({ x: 10, y: 20 });
        expect(p.positionAt(5000)).toEqual({ x: 10, y: 20 });
    });

    it('interpolates between the move endpoints', () => {
        const p = new PlayerModel(7);
        p.setMove({ x: 0, y: 0 }, { x: 100, y: 0 }, 1000, 2000);
        expect(p.positionAt(1000)).toEqual({ x: 0, y: 0 });
        expect(p.positionAt(1500)).toEqual({ x: 50, y: 0 });
        expect(p.positionAt(2000)).toEqual({ x: 100, y: 0 });
    });

    it('clamps outside the move window', () => {
        const p = new PlayerModel(7);
        p.setMove({ x: 0, y: 0 }, { x: 100, y: 0 }, 1000, 2000);
        expect(p.positionAt(0)).toEqual({ x: 0, y: 0 });
        expect(p.positionAt(9999)).toEqual({ x: 100, y: 0 });
    });

    it('a zero-duration leg is at its destination, never NaN', () => {
        const p = new PlayerModel(7);
        p.setMove({ x: 0, y: 0 }, { x: 100, y: 0 }, 1000, 1000);
        expect(p.positionAt(1000)).toEqual({ x: 100, y: 0 });
        expect(p.positionAt(0)).toEqual({ x: 100, y: 0 });
        p.setMove({ x: 0, y: 0 }, { x: 100, y: 0 }, 2000, 1000); // negative duration
        expect(Number.isNaN(p.positionAt(1500).x)).toBe(false);
        expect(p.positionAt(1500)).toEqual({ x: 100, y: 0 });
    });

    it('reuses the out object and returns it', () => {
        const p = new PlayerModel(7);
        p.setMove({ x: 0, y: 0 }, { x: 10, y: 20 }, 0, 10);
        const out = { x: 0, y: 0 };
        expect(p.positionAt(5, out)).toBe(out);
        expect(out).toEqual({ x: 5, y: 10 });
    });

    it('facingDir is the last real heading', () => {
        const p = new PlayerModel(7);
        expect(p.facingDir).toEqual({ x: 0, y: 0 });
        p.setMove({ x: 10, y: 10 }, { x: 10, y: 60 }, 0, 1);
        expect(p.facingDir).toEqual({ x: 0, y: 50 });
        p.setMove({ x: 10, y: 60 }, { x: 10, y: 60 }, 0, 1);
        expect(p.facingDir).toEqual({ x: 0, y: 50 });
        p.stopAt({ x: 10, y: 60 });
        expect(p.facingDir).toEqual({ x: 0, y: 50 });
        p.setMove({ x: 10, y: 60 }, { x: -20, y: 40 }, 0, 1);
        expect(p.facingDir).toEqual({ x: -30, y: -20 });
    });

    it('keeps what its animation needs from the combat packets', () => {
        const p = new PlayerModel(7);
        expect([p.castSkillId, p.castClass, p.lastHitMs]).toEqual(['', '', -1]);
        p.setCast(1000, 1400);
        p.setCastInfo('auto_attack_melee', 'Combat');
        expect([p.castSkillId, p.castClass]).toEqual(['auto_attack_melee', 'Combat']);
        p.clearCast();
        expect([p.castStart, p.castSkillId, p.castClass]).toEqual([-1, '', '']);
        p.noteHit(123456);
        expect(p.lastHitMs).toBe(123456);
    });

    it('faceToward turns to look at a point', () => {
        const p = new PlayerModel(7);
        p.faceToward({ x: 100, y: 100 }, { x: 100, y: 300 });
        expect(p.facingDir).toEqual({ x: 0, y: 200 });
        p.faceToward({ x: 100, y: 100 }, { x: 100.5, y: 100.5 });
        expect(p.facingDir).toEqual({ x: 0, y: 200 });
        p.faceToward({ x: 100, y: 100 }, { x: 40, y: 100 });
        expect(p.facingDir).toEqual({ x: -60, y: 0 });
    });

    it('legSpeedPxS is the leg length over its duration', () => {
        const p = new PlayerModel(7);
        expect(p.legSpeedPxS()).toBe(0);
        p.setMove({ x: 0, y: 0 }, { x: 300, y: 400 }, 1000, 6000);
        expect(p.legSpeedPxS()).toBeCloseTo(100, 4);
        p.setMove({ x: 0, y: 0 }, { x: 300, y: 400 }, 1000, 1000);
        expect(p.legSpeedPxS()).toBe(0);
    });

    it('finalDest falls back to dest', () => {
        const p = new ActorModel(1);
        p.setMove({ x: 0, y: 0 }, { x: 10, y: 0 }, 0, 1);
        expect(p.moveFinalDest).toEqual({ x: 10, y: 0 });
        p.setMove({ x: 0, y: 0 }, { x: 10, y: 0 }, 0, 1, { x: 99, y: 99 });
        expect(p.moveFinalDest).toEqual({ x: 99, y: 99 });
    });

    it('stopAt ends the move and snaps the position', () => {
        const p = new PlayerModel(7);
        p.setMove({ x: 0, y: 0 }, { x: 10, y: 0 }, 0, 1);
        p.stopAt({ x: 3, y: 4 });
        expect(p.isMoving).toBe(false);
        expect(p.positionAt(123456)).toEqual({ x: 3, y: 4 });
    });

    it('does not alias the vectors it was given', () => {
        const p = new PlayerModel(7);
        const s = { x: 1, y: 1 };
        p.setMove(s, { x: 2, y: 2 }, 0, 1);
        s.x = 50;
        expect(p.moveStart.x).toBe(1);
    });
});

describe('PlayerModel', () => {
    it('mana is unknown until the first update', () => {
        const p = new PlayerModel(7);
        expect(p.hasMana).toBe(false);
        p.setMana(30, 50);
        expect([p.hasMana, p.mp, p.maxMp]).toEqual([true, 30, 50]);
    });

    it('applySpawn reads the public fields', () => {
        const p = new PlayerModel(7);
        p.applySpawn({ name: 'Bob', hp: 80, maxHp: 120, level: 4, isFlagged: true, isPk: false, flagExpiresAt: 99,
            isMoving: false, pos: { x: 5, y: 6, z: 0 } });
        expect([p.name, p.hp, p.maxHp, p.level, p.isFlagged, p.isPk, p.flagExpiresAt]).toEqual(['Bob', 80, 120, 4, true, false, 99]);
        expect(p.pos).toEqual({ x: 5, y: 6 });
    });

    it('applySpawn with a move in progress', () => {
        const p = new PlayerModel(7);
        p.applySpawn({ isMoving: true, start: { x: 0, y: 0 }, dest: { x: 100, y: 0 }, startTime: 0, arrivalTime: 1000 });
        expect(p.isMoving).toBe(true);
        expect(p.positionAt(500)).toEqual({ x: 50, y: 0 });
        expect(p.moveFinalDest).toEqual({ x: 100, y: 0 });
    });

    it('applySpawn keeps the name when the payload has none', () => {
        const p = new PlayerModel(7, 'Keep');
        p.applySpawn({ name: null, pos: { x: 1, y: 1 } });
        expect(p.name).toBe('Keep');
    });

    it("'changed' fires for the HUD fields", () => {
        const p = new PlayerModel(7);
        let n = 0;
        p.on('changed', () => n++);
        p.setGold(5);
        p.setHp(10);
        p.setExperience(2, 10, 200);
        expect(n).toBe(3);
        expect([p.gold, p.hp, p.level, p.exp, p.expToNext]).toEqual([5, 10, 2, 10, 200]);
    });

    it('setFlags updates the flags and keeps the old expiry when none is given', () => {
        const p = new PlayerModel(7);
        p.setFlags(true, false, 500);
        p.setFlags(false, true);
        expect([p.isFlagged, p.isPk, p.flagExpiresAt]).toEqual([false, true, 500]);
    });
});

describe('NpcModel', () => {
    it('fromSpawn maps every field', () => {
        const npc = NpcModel.fromSpawn({
            objectId: -4, name: 'Keltir', hp: 30, maxHp: 60, level: 3, templateId: 12, kind: 'Monster', canAggro: true,
            description: 'Mangy.', imageLink: '/art-cache/a.png', blobLink: '/art-cache/b.png',
            ringLink: '/art-cache/c.png', size: 90, questIndicator: 'GoldExclamation', pos: { x: 10, y: 20, z: 0 } });
        expect(npc.id).toBe(-4);
        expect([npc.kind, npc.canAggro, npc.size, npc.questIndicator, npc.templateId]).toEqual(['Monster', true, 90, 'GoldExclamation', 12]);
        expect([npc.hp, npc.maxHp, npc.level, npc.description]).toEqual([30, 60, 3, 'Mangy.']);
        expect(npc.pos).toEqual({ x: 10, y: 20 });
    });

    it('defaults for missing optional fields', () => {
        const npc = NpcModel.fromSpawn({ objectId: -1, name: 'X', hp: 1, maxHp: 1, pos: { x: 0, y: 0 } });
        expect([npc.size, npc.questIndicator, npc.imageLink, npc.description]).toEqual([72, '', '', '']);
    });

    it('nulls read as absent', () => {
        const npc = NpcModel.fromSpawn({ objectId: -1, size: null, imageLink: null, description: null, questIndicator: null,
            kind: null, pos: { x: 1, y: 2 } });
        expect([npc.size, npc.imageLink, npc.description, npc.questIndicator, npc.kind]).toEqual([72, '', '', '', '']);
    });

    it('a spawn in motion starts at the move start', () => {
        const npc = NpcModel.fromSpawn({ objectId: -1, name: 'X', hp: 1, maxHp: 1, isMoving: true,
            start: { x: 0, y: 0 }, dest: { x: 10, y: 0 }, startTime: 0, arrivalTime: 100 });
        expect(npc.isMoving).toBe(true);
        expect(npc.pos).toEqual({ x: 0, y: 0 });
    });

    it('only a Monster is a monster', () => {
        for (const kind of ['Civilian', 'Merchant', 'Guard', '']) {
            expect(NpcModel.fromSpawn({ objectId: -1, kind }).isMonster()).toBe(false);
        }
        expect(NpcModel.fromSpawn({ objectId: -1, kind: 'Monster' }).isMonster()).toBe(true);
    });
});
