/**
 * Offline unit tests for WorldModel (no server needed): the use-item and skill-unlock packets.
 * Run with: cd headlessClient && npm test   (the live integration suite runs in the same command)
 */
import { describe, it, expect } from 'vitest';
import { WorldModel } from '../src/worldModel.js';
import { commands } from '../src/commands.js';

const feed = (w, type, payload) => w.apply({ type, payload });

describe('useItem command', () => {
  it('builds the UseItem packet', () => {
    expect(commands.useItem(42)).toEqual({ type: 'UseItem', payload: { objectId: 42 } });
  });
});

describe('WorldModel: LearnedSkills and the skill bar', () => {
  const catalog = [
    { templateId: 1, skillId: 'heroic_strike', unlockLevel: 0 },
    { templateId: 2, skillId: 'whirlwind_slash', unlockLevel: 5 },
    { templateId: 3, skillId: 'fireball', unlockLevel: -1 },
    { templateId: 9, skillId: 'auto_attack_melee', unlockLevel: 0 },
  ];

  it('leaves the catalog unmarked until LearnedSkills is known', () => {
    const w = new WorldModel();
    feed(w, 'SkillCatalog', catalog);
    expect(w.snapshot().self.skillCatalog[0].status).toBeUndefined();
  });

  it('marks learned and locked skills, and replaces the learned list wholesale', () => {
    const w = new WorldModel();
    feed(w, 'SkillCatalog', catalog);
    feed(w, 'LearnedSkills', { skills: [1] });
    let bar = w.snapshot().self.skillCatalog;
    expect(bar[0].status).toBe('learned');
    expect(bar[1]).toMatchObject({ status: 'locked', lockedReason: 'Lv 5' });
    expect(bar[2]).toMatchObject({ status: 'locked', lockedReason: 'quest grant only' });
    expect(bar[3].status).toBeUndefined(); // auto-attack: never in the learned list, never gated

    feed(w, 'LearnedSkills', { skills: [1, 2] });
    expect(w.snapshot().self.learnedSkills.skills).toEqual([1, 2]);
    bar = w.snapshot().self.skillCatalog;
    expect(bar[1].status).toBe('learned');
    // the stored catalog itself is never mutated by the derived marks
    expect(w.self.skillCatalog[1].status).toBeUndefined();
  });
});

describe('crafting commands', () => {
  it('builds the OpenCraft and CraftItem packets', () => {
    expect(commands.openCraft(-12)).toEqual({ type: 'OpenCraft', payload: { npcId: -12 } });
    expect(commands.craftItem(-12, 3)).toEqual({ type: 'CraftItem', payload: { npcId: -12, recipeId: 3 } });
  });
});

describe('WorldModel: crafting, discovery log and achievement log slices', () => {
  it('stores CraftOpen, DiscoveryLog and AchievementLog on self and replaces each wholesale', () => {
    const w = new WorldModel();
    const recipe = (canCraft) => ({ recipeId: 1, name: 'Plank', canCraft, ingredients: [{ templateId: 5, name: 'Log', need: 2, have: canCraft ? 2 : 0 }] });
    feed(w, 'CraftOpen', { npcId: -3, npcName: 'Smith', recipes: [recipe(false)] });
    feed(w, 'DiscoveryLog', { entries: [{ id: 1, name: 'Old Mill', discovered: false }] });
    feed(w, 'AchievementLog', { entries: [{ id: 1, name: 'First Blood', unlocked: false }] });
    let self = w.snapshot().self;
    expect(self.craftOpen.recipes[0].canCraft).toBe(false);
    expect(self.discoveryLog.entries[0].discovered).toBe(false);
    expect(self.achievementLog.entries[0].unlocked).toBe(false);

    feed(w, 'CraftOpen', { npcId: -3, npcName: 'Smith', recipes: [recipe(true)] });
    feed(w, 'DiscoveryLog', { entries: [{ id: 1, name: 'Old Mill', discovered: true }, { id: 2, name: 'Bridge', discovered: false }] });
    feed(w, 'AchievementLog', { entries: [{ id: 1, name: 'First Blood', unlocked: true }] });
    self = w.snapshot().self;
    expect(self.craftOpen.recipes[0].ingredients[0].have).toBe(2);
    expect(self.discoveryLog.entries).toHaveLength(2);
    expect(self.achievementLog.entries[0].unlocked).toBe(true);
    expect(w.snapshot().lastEvents).toEqual([]); // slices are state, not events
  });

  it('keeps DiscoveryUnlocked and AchievementUnlocked as events', () => {
    const w = new WorldModel();
    feed(w, 'DiscoveryUnlocked', { id: 1, name: 'Old Mill', xp: 20 });
    feed(w, 'AchievementUnlocked', { id: 1, name: 'First Blood', title: null });
    const snap = w.snapshot();
    expect(snap.lastEvents.map((e) => e.type)).toEqual(['DiscoveryUnlocked', 'AchievementUnlocked']);
    expect(snap.self.discoveryLog).toBeUndefined();
    expect(snap.self.achievementLog).toBeUndefined();
  });
});

describe('WorldModel: item use', () => {
  it('lists usable inventory items and records ItemUsed / ItemUseRejected / SkillLearned as events', () => {
    const w = new WorldModel();
    feed(w, 'Inventory', { items: [
      { objectId: 7, name: 'Potion', count: 3, use: { healHp: 50, healPct: 0, cooldownMs: 1000, cooldownGroup: 'potion' } },
      { objectId: 8, name: 'Sword', count: 1, use: null },
    ] });
    expect(w.snapshot().self.usableItems).toEqual([
      { objectId: 7, name: 'Potion', count: 3, use: { healHp: 50, healPct: 0, cooldownMs: 1000, cooldownGroup: 'potion' } },
    ]);

    feed(w, 'ItemUseRejected', { objectId: 7, reason: 'fullHp' });
    feed(w, 'ItemUsed', { objectId: 7, templateId: 3, name: 'Potion', cooldownMs: 1000, cooldownGroup: 'potion' });
    feed(w, 'SkillLearned', { skillId: 2, name: 'Whirlwind', source: 'level', level: 5 });
    expect(w.snapshot().lastEvents.map((e) => e.type)).toEqual(['ItemUseRejected', 'ItemUsed', 'SkillLearned']);
  });

  it('ActorHealed sets the actor hp/maxHp and does not flood lastEvents', () => {
    const w = new WorldModel();
    feed(w, 'PlayerSpawn', { objectId: 5, hp: 10, maxHp: 100 });
    feed(w, 'ActorHealed', { objectId: 5, amount: 40, hp: 50, maxHp: 120 });
    expect(w.entities.get(5)).toMatchObject({ hp: 50, maxHp: 120 });
    feed(w, 'ActorHealed', { objectId: 999, amount: 1, hp: 1, maxHp: 1 }); // unknown actor: ignored
    expect(w.snapshot().lastEvents).toEqual([]);
  });
});

describe('chat and interactNpc commands', () => {
  it('builds ChatMessage (cut at 200 characters) and InteractNpc', () => {
    expect(commands.chat('hi')).toEqual({ type: 'ChatMessage', payload: { text: 'hi' } });
    expect(commands.chat('x'.repeat(300)).payload.text).toHaveLength(200);
    expect(commands.interactNpc(-4)).toEqual({ type: 'InteractNpc', payload: { npcId: -4 } });
  });
});

describe('WorldModel: own state, exp, chat, corpses', () => {
  it('copies hp, maxHp, level and pos of the own entity into self, and keeps ExpUpdate / BuffCatalog as slices', () => {
    const w = new WorldModel();
    w.self.characterId = 7;
    expect(w.snapshot().self.hp).toBeUndefined();
    feed(w, 'PlayerSpawn', { objectId: 7, hp: 80, maxHp: 100, level: 3, pos: { x: 1, y: 2, z: 0 } });
    feed(w, 'ExpUpdate', { level: 3, exp: 10, expToNext: 100, maxLevel: 15 });
    feed(w, 'BuffCatalog', [{ buffId: 'root', name: 'Root', tooltipLines: null }]);
    const self = w.snapshot().self;
    expect(self).toMatchObject({ hp: 80, maxHp: 100, level: 3, pos: { x: 1, y: 2, z: 0 }, exp: { exp: 10, expToNext: 100 } });
    expect(self.buffCatalog[0].buffId).toBe('root');
    feed(w, 'ActorHealed', { objectId: 7, amount: 5, hp: 85, maxHp: 100 });
    expect(w.snapshot().self.hp).toBe(85);
    expect(w.snapshot().lastEvents).toEqual([]);
  });

  it('keeps nearby chat in its own log, not in lastEvents', () => {
    const w = new WorldModel();
    feed(w, 'ChatReceived', { senderId: 2, senderName: 'Ann', text: 'hello' });
    const snap = w.snapshot();
    expect(snap.chat).toMatchObject([{ senderId: 2, senderName: 'Ann', text: 'hello' }]);
    expect(snap.lastEvents).toEqual([]);
    for (let i = 0; i < 80; i++) feed(w, 'ChatReceived', { senderId: 2, senderName: 'Ann', text: `m${i}` });
    expect(w.snapshot().chat).toHaveLength(50);
  });

  it('marks an NPC at 0 hp as a corpse, only in the snapshot', () => {
    const w = new WorldModel();
    feed(w, 'NpcSpawn', { objectId: -1, name: 'Wolf', hp: 0, maxHp: 30 });
    feed(w, 'NpcSpawn', { objectId: -2, name: 'Wolf', hp: 30, maxHp: 30 });
    const ents = w.snapshot().entities;
    expect(ents[-1].corpse).toBe(true);
    expect(ents[-2].corpse).toBeUndefined();
    expect(w.entities.get(-1).corpse).toBeUndefined();
    feed(w, 'NpcSpawn', { objectId: -1, name: 'Wolf', hp: 30, maxHp: 30 }); // the respawn
    expect(w.snapshot().entities[-1].corpse).toBeUndefined();
  });
});
