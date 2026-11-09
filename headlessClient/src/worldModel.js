const MAX_EVENTS = 100;
const MAX_PROJECTILES = 50;
const MAX_CHAT = 50;
const PROJECTILE_RETENTION_MS = 3000; // how long a resolved projectile/skillshot stays visible before pruning

// Packets whose payload IS the whole new value of some named slice of `self` — merged in as-is
// (whatever fields the server actually sends), rather than picking specific fields by name, so this
// stays correct even if a payload's exact shape shifts and so nothing the server sends is silently lost.
const SELF_SLICE_BY_TYPE = {
  Inventory: "inventory",
  GoldUpdate: "gold",
  ManaUpdate: "mana",
  QuestLog: "questLog",
  SkillCatalog: "skillCatalog",
  LearnedSkills: "learnedSkills", // {skills:[templateId]}: every player skill currently known; the server resends the WHOLE list on change, so replace, never merge
  ExpUpdate: "exp", // {level, exp, expToNext, maxLevel}: the experience bar (LevelUp stays an event)
  BuffCatalog: "buffCatalog", // [{buffId, name, tooltipLines}]: sent once at spawn; a slice, not an event, so the ring buffer cannot flush it
  NpcDialogue: "dialogue",
  ShopOpen: "shop",
  CraftOpen: "craftOpen", // {npcId, npcName, recipes:[{recipeId, name, resultItemName, minLevel, meetsLevel, canCraft, ingredients:[{name, need, have}]}]}: resent after every craft, replace
  DiscoveryLog: "discoveryLog", // the whole discovery log, resent on change (DiscoveryUnlocked is an event)
  AchievementLog: "achievementLog", // the whole achievement list, resent on change (AchievementUnlocked is an event)
  AutoBattleStatus: "autoBattle", // the server-side Auto-battle driver's last reported status (owner-only packet)
  SessionReplaced: "sessionReplaced", // {reason}: another connection took this character over; the server closes this socket next (AgentClient also stops auto-reconnecting)
};

// Packets that are a genuine state update to an EXISTING entity, and which payload field names it —
// verified against server/src/Network/GameEventBroadcaster.cs, NOT guessed. Earlier this used a blind
// `payload.objectId ?? payload.targetId ?? payload.actorId` fallback, which happened to also match
// AttackSwingStart/CombatStop/ProjectileLaunch/CastStarted (all of which carry a `targetId` that refers
// to an unrelated actor, not "this packet is that actor's own state") and silently mismerged swing-timing/
// projectile-origin fields onto the TARGET's entity record. Only list a type here once its exact
// merge-key has actually been checked against the server code that builds it.
const ENTITY_MERGE_KEY_BY_TYPE = {
  MoveStart: "objectId",
  MoveStop: "objectId",
  BuffApplied: "actorId",
  BuffExpired: "actorId",
};

// ProjectileLaunch/ProjectileEnd and SkillshotLaunch/SkillshotEnd are their own transient objects — keyed
// by their own id (projectileId/skillshotId), NOT by attacker/caster/target — so they get first-class
// tracking instead of being mismerged onto whichever actor field happened to match.
const PROJECTILE_FAMILIES = [
  { launch: "ProjectileLaunch", end: "ProjectileEnd", idField: "projectileId", kind: "projectile" },
  { launch: "SkillshotLaunch", end: "SkillshotEnd", idField: "skillshotId", kind: "skillshot" },
];

/**
 * The agent's own copy of "what a player's client would know" — built entirely from packets received
 * over the wire, the same information a real client has and no more (never reads server source/GameData
 * directly). Deliberately generic where the exact payload shape isn't load-bearing for a structural
 * decision: unrecognized fields are still merged in and visible, not dropped, so get_world_state always
 * reflects everything actually received even for packet types this file doesn't specially handle.
 */
export class WorldModel {
  constructor() {
    this.self = { characterId: null, mapId: null };
    this.entities = new Map(); // objectId -> {kind, ...fields}
    this.projectiles = new Map(); // projectileId/skillshotId -> {kind, ...launch fields, resolved, hit, resolvedAt}
    this.characterList = null;
    this.chat = []; // nearby chat, newest last: {senderId, senderName, text, receivedAt}
    this.lastEvents = []; // ring buffer: {type, payload, receivedAt} for anything not specially handled below
  }

  apply(msg) {
    const { type, payload } = msg;

    if (type === "CharacterList") {
      this.characterList = payload?.characters ?? [];
      return;
    }

    // NpcDialogueClose {npcId}: the server closed that NPC's dialogue window (after a successful accept / turn-in).
    // Drop the stored NpcDialogue so a stale offer/turn-in list is not mistaken for an open window.
    if (type === "NpcDialogueClose") {
      if (this.self.dialogue?.npcId === payload?.npcId) delete this.self.dialogue;
      return;
    }

    // ChatReceived is its own log: a chatty town would flush the ring buffer of real events.
    if (type === "ChatReceived") {
      this.chat.push({ ...payload, receivedAt: Date.now() });
      if (this.chat.length > MAX_CHAT) this.chat.shift();
      return;
    }

    const selfSlice = SELF_SLICE_BY_TYPE[type];
    if (selfSlice) {
      this.self[selfSlice] = payload;
      return;
    }

    if (type.endsWith("Spawn") && payload?.objectId != null) {
      const kind = type.replace(/Spawn$/, "").replace(/^./, (c) => c.toLowerCase());
      this.entities.set(payload.objectId, { ...payload, kind });
      return;
    }

    if (type.endsWith("Despawn") && payload?.objectId != null) {
      this.entities.delete(payload.objectId);
      return;
    }

    // CombatHit names its fields from the ATTACKER's point of view (targetHp/targetMaxHp), not the
    // target entity's own field names (hp/maxHp) — a blind Object.assign would bolt on a new `targetHp`
    // property and leave the entity's real `hp` stale forever, which is exactly what happened before this
    // fix (multiple player-agent playtests independently reported "my target never seems to lose HP" that
    // turned out to be this, not a server bug). Translate explicitly instead of merging as-is.
    if (type === "CombatHit" && payload?.targetId != null) {
      const target = this.entities.get(payload.targetId);
      if (target) {
        target.hp = payload.targetHp;
        if (payload.targetMaxHp != null) target.maxHp = payload.targetMaxHp;
      }
      this.lastEvents.push({ type, payload, receivedAt: Date.now() });
      if (this.lastEvents.length > MAX_EVENTS) this.lastEvents.shift();
      return;
    }

    // ActorHealed {objectId, amount, hp, maxHp}: hp/maxHp are authoritative (item use, level-up heal, passive regen).
    // Not kept in lastEvents: passive regeneration sends one per second and would flush the ring buffer.
    if (type === "ActorHealed" && payload?.objectId != null) {
      const actor = this.entities.get(payload.objectId);
      if (actor) {
        actor.hp = payload.hp;
        if (payload.maxHp != null) actor.maxHp = payload.maxHp;
      }
      return;
    }

    for (const fam of PROJECTILE_FAMILIES) {
      const id = payload?.[fam.idField];
      if (id == null) continue;
      if (type === fam.launch) {
        this.projectiles.set(id, { kind: fam.kind, ...payload, resolved: false });
        return;
      }
      if (type === fam.end) {
        const existing = this.projectiles.get(id);
        if (existing) Object.assign(existing, { resolved: true, hit: payload.hit, resolvedAt: Date.now() });
        else this.projectiles.set(id, { kind: fam.kind, resolved: true, hit: payload.hit, resolvedAt: Date.now() });
        return;
      }
    }

    const mergeKey = ENTITY_MERGE_KEY_BY_TYPE[type];
    if (mergeKey && payload?.[mergeKey] != null && this.entities.has(payload[mergeKey])) {
      Object.assign(this.entities.get(payload[mergeKey]), payload);
      return;
    }

    this.lastEvents.push({ type, payload, receivedAt: Date.now() });
    if (this.lastEvents.length > MAX_EVENTS) this.lastEvents.shift();
  }

  _pruneProjectiles() {
    const now = Date.now();
    for (const [id, p] of this.projectiles) {
      if (p.resolved && now - p.resolvedAt > PROJECTILE_RETENTION_MS) this.projectiles.delete(id);
    }
    while (this.projectiles.size > MAX_PROJECTILES) {
      this.projectiles.delete(this.projectiles.keys().next().value);
    }
  }

  /** `self` as shown to the agent: the stored slices plus derived hints, computed fresh (never stored back).
   * - skillCatalog entries get `status` once LearnedSkills is known: "learned", or "locked" with `lockedReason`
   *   ("Lv N" when unlockLevel > 0, "quest grant only" when -1). Entries that are neither (unlockLevel 0 and
   *   not in the learned list: auto-attacks, monster skills) are left unmarked, as the server never lists them.
   * - hp, maxHp, level, pos: copied from this character's own entity (the server sends them as the player's Spawn/MoveStart/ActorHealed,
   *   there is no separate "own state" packet); absent until that entity is known. The exp bar is self.exp.
   * - usableItems: the inventory entries whose `use` is not null (potions etc.), for use_item. */
  _selfView() {
    const self = { ...this.self };
    const me = this.entities.get(self.characterId);
    if (me) {
      if (me.hp != null) self.hp = me.hp;
      if (me.maxHp != null) self.maxHp = me.maxHp;
      if (me.level != null) self.level = me.level;
      if (me.pos != null) self.pos = me.pos;
    }
    const learned = Array.isArray(self.learnedSkills?.skills) ? new Set(self.learnedSkills.skills) : null;
    if (learned && Array.isArray(self.skillCatalog)) {
      self.skillCatalog = self.skillCatalog.map((s) => {
        if (learned.has(s.templateId)) return { ...s, status: "learned" };
        if (s.unlockLevel > 0) return { ...s, status: "locked", lockedReason: `Lv ${s.unlockLevel}` };
        if (s.unlockLevel === -1) return { ...s, status: "locked", lockedReason: "quest grant only" };
        return s;
      });
    }
    if (Array.isArray(self.inventory?.items)) {
      const usable = self.inventory.items.filter((i) => i.use != null);
      if (usable.length) {
        self.usableItems = usable.map((i) => ({ objectId: i.objectId, name: i.name, count: i.count, use: i.use }));
      }
    }
    return self;
  }

  snapshot() {
    this._pruneProjectiles();
    return {
      self: this._selfView(),
      // An NPC at 0 hp is a body (PROTOCOL.md "NPC corpses"): marked here, never stored, so a later respawn's NpcSpawn clears it.
      entities: Object.fromEntries([...this.entities].map(([id, e]) => [id, e.kind === "npc" && e.hp != null && e.hp <= 0 ? { ...e, corpse: true } : e])),
      chat: this.chat,
      projectiles: Object.fromEntries(this.projectiles),
      lastEvents: this.lastEvents,
    };
  }
}
