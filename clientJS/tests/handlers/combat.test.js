import { describe, it, expect } from 'vitest';
import { makeHarness } from './harness.js';

const skills = () => [
    { templateId: 2, skillId: 'fireball', name: 'Fireball', class: 'Magic', cooldownMs: 5000 },
    { templateId: 20, skillId: 'auto_attack_melee', name: 'Attack', class: 'Combat', cooldownMs: 400 },
];

describe('combat handlers', () => {
    it('CombatHit updates hp, stamps the hit, clears a dead target and reports the hit', () => {
        const h = makeHarness();
        h.spawnNpc(-3);
        h.state.targeting.setTarget(-3, true, false);
        h.send('CombatHit', { attackerId: 1, targetId: -3, targetHp: 20, isDead: false });
        expect(h.state.world.npcs.get(-3).hp).toBe(20);
        expect(h.state.world.npcs.get(-3).lastHitMs).toBe(h.clock.t);
        expect(h.state.targeting.hasTarget()).toBe(true);
        h.send('CombatHit', { attackerId: 1, targetId: -3, targetHp: 0, isDead: true });
        expect(h.state.targeting.hasTarget()).toBe(false);
        expect(h.events).toEqual([['combat_hit', 1, -3], ['combat_hit', 1, -3]]);
    });

    it('CombatHit on self updates the player; the attacker does not flinch', () => {
        const h = makeHarness();
        h.send('CombatHit', { attackerId: -3, targetId: 1, targetHp: 55, isDead: false });
        expect(h.state.selfPlayer.hp).toBe(55);
        expect(h.state.selfPlayer.lastHitMs).toBe(h.clock.t);
        expect(h.events).toEqual([['combat_hit', -3, 1]]);
    });

    it('CombatHit without targetHp keeps the current hp', () => {
        const h = makeHarness();
        h.spawnNpc(-3);
        h.send('CombatHit', { attackerId: 1, targetId: -3, damage: 5 });
        expect(h.state.world.npcs.get(-3).hp).toBe(50);
    });

    it('CastStarted sets the bar on the caster and our own cooldown only for us', () => {
        const h = makeHarness();
        h.state.hotbar.setCatalog([{ templateId: 2, name: 'Bolt', cooldownMs: 5000 }]);
        h.spawnNpc(-3);
        h.send('CastStarted', { casterId: -3, skillId: 2, castStart: 1000, castEnd: 1800 });
        expect(h.state.world.npcs.get(-3).castStart).toBe(1000);
        expect(h.state.hotbar.cooldownStart.has(2)).toBe(false);
        expect(h.events).toEqual([]);
        h.send('CastStarted', { casterId: 1, skillId: 2, castStart: 2000, castEnd: 2600 });
        expect(h.state.hotbar.cooldownStart.get(2)).toEqual({ castStart: 2000, cooldownMs: 5000 });
        expect(h.events).toEqual([['own_cast_started', 2, 2000, 2600]]);
    });

    it('CastStarted keeps the skill and its class, resolved from the catalog', () => {
        const h = makeHarness();
        h.state.hotbar.setCatalog(skills());
        h.spawnNpc(-3);
        h.spawnNpc(-4);
        const caster = h.state.world.npcs.get(-3);
        h.send('CastStarted', { casterId: -3, skillId: 20, castStart: 1000, castEnd: 1400, targetId: -4 });
        expect([caster.castSkillId, caster.castClass]).toEqual(['auto_attack_melee', 'Combat']);
        h.send('CastStarted', { casterId: -3, skillId: 2, castStart: 2000, castEnd: 3000 });
        expect([caster.castSkillId, caster.castClass]).toEqual(['fireball', 'Magic']);
        h.send('CastStarted', { casterId: -3, skillId: 99, castStart: 4000, castEnd: 4400, targetId: null });
        expect([caster.castSkillId, caster.castClass]).toEqual(['', '']);
    });

    it('CastStarted turns the caster toward its target (an NPC and the local player)', () => {
        const h = makeHarness();
        h.spawnNpc(-3);
        h.send('NpcSpawn', { objectId: -4, name: 'Far', hp: 5, maxHp: 5, kind: 'Monster', pos: { x: 100, y: 400 } });
        const caster = h.state.world.npcs.get(-3);
        expect(caster.facingDir).toEqual({ x: 0, y: 0 });
        h.send('CastStarted', { casterId: -3, skillId: 2, castStart: 1000, castEnd: 1400, targetId: -4 });
        expect(caster.facingDir).toEqual({ x: 0, y: 300 });
        h.state.selfPlayer.stopAt({ x: -200, y: 100 });
        h.send('CastStarted', { casterId: -3, skillId: 2, castStart: 2000, castEnd: 2400, targetId: 1 });
        expect(caster.facingDir).toEqual({ x: -300, y: 0 });
    });

    it('CastStarted turns toward a moving target at its interpolated position', () => {
        const h = makeHarness();
        h.spawnNpc(-3, 'Monster', { x: 0, y: 0 });
        h.send('PlayerSpawn', { objectId: 5, name: 'R', isMoving: true, start: { x: 0, y: 100 }, dest: { x: 200, y: 100 },
            startTime: h.clock.t - 500, arrivalTime: h.clock.t + 500 });
        h.send('CastStarted', { casterId: -3, skillId: 2, castStart: 1, castEnd: 2, targetId: 5 });
        expect(h.state.world.npcs.get(-3).facingDir).toEqual({ x: 100, y: 100 });
    });

    it('CastStarted turns toward the ground point of a ground skill and keeps the heading on a self cast', () => {
        const h = makeHarness();
        h.spawnNpc(-3);
        const caster = h.state.world.npcs.get(-3);
        h.send('CastStarted', { casterId: -3, skillId: 2, castStart: 1000, castEnd: 2000, pos: { x: 400, y: 100, z: 0 } });
        expect(caster.facingDir).toEqual({ x: 300, y: 0 });
        h.send('CastStarted', { casterId: -3, skillId: 2, castStart: 3000, castEnd: 4000 });
        expect(caster.facingDir).toEqual({ x: 300, y: 0 });
        h.send('CastStarted', { casterId: -3, skillId: 2, castStart: 5000, castEnd: 6000, targetId: -77, pos: { x: 100, y: -200 } });
        expect(caster.facingDir).toEqual({ x: 0, y: -300 });
    });

    it('CastInterrupted forgets the cast', () => {
        const h = makeHarness();
        h.state.hotbar.setCatalog(skills());
        h.spawnNpc(-3);
        h.send('CastStarted', { casterId: -3, skillId: 2, castStart: 1000, castEnd: 2000, targetId: 1 });
        h.send('CastInterrupted', { casterId: -3, skillId: 2, reason: 'interrupted' });
        const caster = h.state.world.npcs.get(-3);
        expect([caster.castStart, caster.castSkillId, caster.castClass]).toEqual([-1, '', '']);
    });

    it('CastInterrupted clears the bar and flashes for self', () => {
        const h = makeHarness();
        const flashes = [];
        h.state.hotbar.on('flash_requested', (t) => flashes.push(t));
        h.state.hotbar.setCatalog([{ templateId: 2, name: 'Bolt', class: 'Magic' }, { templateId: 1, name: 'Attack', class: 'Combat' }]);
        h.state.targeting.setTarget(-3, true, false);
        h.state.selfPlayer.setCast(1, 2);

        h.send('CastInterrupted', { casterId: 1, skillId: 2, reason: 'cooldown' });
        expect(h.state.selfPlayer.castStart).toBe(-1);
        expect(flashes).toEqual(['Skill on cooldown']);
        expect(h.state.targeting.hasTarget()).toBe(true);
        expect(h.state.targeting.isAttacking(-3)).toBe(false);

        h.send('CastInterrupted', { casterId: 1, skillId: 1, reason: 'cooldown' });
        expect(flashes.length).toBe(1); // auto-attack cooldown interrupts are never flashed

        h.send('CastInterrupted', { casterId: 1, skillId: 2, reason: 'no_mana' });
        expect(flashes[1]).toBe('Not enough mana');
        expect(h.events).toEqual([['own_cast_interrupted', 2, 'cooldown'], ['own_cast_interrupted', 1, 'cooldown'],
            ['own_cast_interrupted', 2, 'no_mana']]);
    });

    it('CastInterrupted for a skill the catalog does not know still flashes the cooldown', () => {
        const h = makeHarness();
        const flashes = [];
        h.state.hotbar.on('flash_requested', (t) => flashes.push(t));
        h.send('CastInterrupted', { casterId: 1, skillId: 77, reason: 'cooldown' });
        expect(flashes).toEqual(['Skill on cooldown']);
    });

    it("CastInterrupted for someone else leaves our state alone", () => {
        const h = makeHarness();
        h.spawnNpc(-3);
        h.state.world.npcs.get(-3).setCast(1, 2);
        h.state.targeting.setTarget(-3, true, false);
        h.send('CastInterrupted', { casterId: -3, skillId: 2, reason: 'cooldown' });
        expect(h.state.world.npcs.get(-3).castStart).toBe(-1);
        expect(h.state.targeting.isAttacking(-3)).toBe(true);
        expect(h.events).toEqual([]);
    });

    it('GatherStart sets the channel on the actor and turns toward the node', () => {
        const h = makeHarness();
        h.send('GatherStart', { actorId: 1, objectId: 6, durationMs: 3000 });
        expect([h.state.selfPlayer.channelStart, h.state.selfPlayer.channelEnd]).toEqual([h.clock.t, h.clock.t + 3000]);
        h.send('ResourceNodeSpawn', { objectId: 6, templateId: 1, name: 'Oak', available: true, pos: { x: 500, y: 300 } });
        h.state.selfPlayer.stopAt({ x: 200, y: 300 });
        h.send('GatherStart', { actorId: 1, objectId: 6, durationMs: 3000 });
        expect(h.state.selfPlayer.facingDir).toEqual({ x: 300, y: 0 });
        h.send('GatherStart', { actorId: 1, objectId: 77, durationMs: 3000 });
        expect(h.state.selfPlayer.facingDir).toEqual({ x: 300, y: 0 });
    });

    it('buffs for self and for others', () => {
        const h = makeHarness();
        h.spawnNpc(-3);
        h.send('BuffApplied', { actorId: 1, buffId: 'rage', stacks: 2, appliedAt: 0, expiresAt: 5000, statusEffect: null, power: null });
        expect(h.state.buffs.list().length).toBe(1);
        expect(h.state.buffs.list()[0].power).toBe(1);
        expect(h.state.buffs.list()[0].statusEffect).toBe('');

        h.send('BuffApplied', { actorId: -3, buffId: 'frost', stacks: 1, appliedAt: 0, expiresAt: 5000, statusEffect: 'Root', power: 1 });
        expect(h.state.buffs.list().length).toBe(1); // an NPC's buff must not land on our bar
        expect(h.state.world.actorBuffs.get(-3).list()[0].statusEffect).toBe('Root');

        h.send('BuffExpired', { actorId: -3, buffId: 'frost' });
        expect(h.state.world.actorBuffs.get(-3).isEmpty()).toBe(true);
        h.send('BuffExpired', { actorId: 1, buffId: 'rage' });
        expect(h.state.buffs.isEmpty()).toBe(true);
        h.send('BuffExpired', { actorId: 555, buffId: 'x' }); // nobody: no crash
    });

    it('FlagStateChanged', () => {
        const h = makeHarness();
        h.send('PlayerSpawn', { objectId: 42, name: 'Bob', pos: { x: 0, y: 0 } });
        h.send('FlagStateChanged', { actorId: 42, isFlagged: true, isPk: false, flagExpiresAt: 777 });
        expect(h.state.world.otherPlayers.get(42).isFlagged).toBe(true);
        expect(h.state.world.otherPlayers.get(42).flagExpiresAt).toBe(777);
        h.send('FlagStateChanged', { actorId: 1, isFlagged: false, isPk: true });
        expect(h.state.selfPlayer.isPk).toBe(true);
        h.send('FlagStateChanged', { actorId: 999, isFlagged: true, isPk: true }); // stale: no crash, nobody created
        expect(h.state.world.otherPlayers.has(999)).toBe(false);
    });

    it('projectiles, skillshots, ground indicators and bursts', () => {
        const h = makeHarness();
        h.send('ProjectileLaunch', { projectileId: 3, attackerId: 1, targetId: -3, origin: { x: 0, y: 0 }, launchTime: 0, speed: 100 });
        expect(h.state.world.projectiles.has(3)).toBe(true);
        h.send('ProjectileEnd', { projectileId: 3, hit: true });
        expect(h.state.world.projectiles.size).toBe(0);

        h.send('SkillshotLaunch', { skillshotId: 4, casterId: 1, origin: { x: 0, y: 0 }, aimPoint: { x: 5, y: 0 }, launchTime: 0, speed: 100 });
        expect(h.state.world.skillshots.has(4)).toBe(true);
        h.send('SkillshotEnd', { skillshotId: 4, hit: false });
        expect(h.state.world.skillshots.size).toBe(0);

        const seen = [];
        h.state.world.on('ground_indicator_added', (d) => seen.push(d));
        h.state.world.on('effect_burst_added', (d) => seen.push(d));
        h.send('GroundTargetIndicator', { casterId: 1, skillId: 2, pos: { x: 7, y: 8 }, radius: 60, expiresAt: 9999 });
        h.send('SkillEffectShown', { pos: { x: 1, y: 2 }, radius: 30, color: '#ff0000', expiresAt: 5, durationMs: 400 });
        expect(seen).toEqual([{ x: 7, y: 8, radius: 60, expiresAt: 9999 },
            { x: 1, y: 2, radius: 30, color: '#ff0000', expiresAt: 5, durationMs: 400 }]);
    });

    it('a projectile with null colours (explicit nulls on the wire) takes the defaults', () => {
        const h = makeHarness();
        h.send('ProjectileLaunch', { projectileId: 3, attackerId: 1, targetId: -3, origin: { x: 0, y: 0 }, launchTime: 0, speed: 100,
            radius: null, color: null, outlineColor: null });
        const p = h.state.world.projectiles.get(3);
        expect([p.radius, p.color, p.hasOutline]).toEqual([4, '#ffe066', false]);
    });
});
