/// <summary>
/// Movement started toward a destination — mirrors the wire "MoveStart" packet's data.
/// <paramref name="Dest"/> is only THIS leg's endpoint — for an ordinary multi-hop pathfound walk
/// (<see cref="MovementController.MoveAlongWaypoints"/>) that's just the next corner of the route, not
/// where the walk actually ends up. <paramref name="FinalDest"/> is the true end of the whole walk (equal
/// to <paramref name="Dest"/> for every single-leg mover — a direct move, a flee, a charge/dash — where
/// there's no multi-hop concept to begin with) so a client-side "move destination" marker can stay
/// anchored on the real target across every leg instead of jumping to each intermediate corner.
/// </summary>
public record ActorMoveStarted(IActor Actor, Position Start, Position Dest, long StartTimeMs, long ArrivalTimeMs, Position FinalDest) : IGameEvent;

/// <summary>Movement finished/was interrupted at a position — mirrors "MoveStop".</summary>
public record ActorMoveStopped(IActor Actor, Position Pos) : IGameEvent;

/// <summary>
/// <paramref name="ViewerId"/> just gained visibility of <paramref name="Entity"/> (grid quadrant
/// change). Published once per direction — if both sides are players, two of these are raised.
/// <paramref name="ViewerId"/> stays a bare id (it's only ever used to route a packet, never to build
/// one), while <paramref name="Entity"/> carries the object whose spawn packet needs building.
/// The network layer no-ops sends toward ids with no live connection (e.g. NPCs), so callers don't
/// need to special-case that here.
/// </summary>
public record ActorBecameVisible(IEntity Viewer, IEntity Entity) : IGameEvent;

/// <summary>Inverse of <see cref="ActorBecameVisible"/> — <paramref name="ViewerId"/> lost sight of <paramref name="Entity"/>.</summary>
public record ActorBecameHidden(IEntity Viewer, IEntity Entity) : IGameEvent;

/// <summary>Unconditional despawn broadcast near <paramref name="LastPos"/> — an NPC's corpse timing out (<see cref="NpcController.RemoveCorpse"/>), player disconnect/character switch, a depleted resource node. NOT the moment an NPC dies: see <see cref="ActorDied"/>.</summary>
public record ActorDespawned(IEntity Entity, Position LastPos) : IGameEvent;

/// <summary>An NPC just died (hp 0, <see cref="NpcLife.Dead"/>). The body stays in the world for <see cref="CorpseConfig.CorpseMs"/> and is announced as despawned only then (<see cref="ActorDespawned"/>); respawn timers and per-actor cleanup react to this event, not to the despawn.</summary>
public record ActorDied(NpcActor Actor, Position Pos) : IGameEvent;

/// <summary>
/// Actor is alive again (NPC scheduled respawn, or player death respawn) — deliberately carries no position
/// data. Its only job is letting a reactive subscriber clear per-actor state on death/respawn (e.g.
/// <see cref="NpcBehaviorController"/> dropping aggro on this actor); visibility broadcasting for the
/// accompanying position jump is <see cref="ActorTeleported"/>'s job instead, kept separate so this event's
/// meaning never depends on whether the jump also needs a network broadcast.
/// </summary>
public record ActorRespawned(IActor Actor) : IGameEvent;

/// <summary>
/// <paramref name="Actor"/> discontinuously moved from <paramref name="OldPos"/> to <paramref name="NewPos"/>
/// on <paramref name="MapId"/> (a "jump", not an ordinary walked move — no <see cref="ActorMoveStarted"/>/
/// <see cref="ActorMoveStopped"/> pair covers this) — published alongside <see cref="ActorRespawned"/> for a
/// death respawn (see <see cref="PlayerController.HandleDeath"/>/<see cref="NpcController"/>'s scheduled
/// respawn). <see cref="GameEventBroadcaster"/> reacts by broadcasting a despawn near <paramref name="OldPos"/>
/// (so anyone watching from where the actor disappeared learns it's gone — nothing else does, since a death
/// respawn never goes through <see cref="ActorDespawned"/>) and a fresh spawn near <paramref name="NewPos"/>
/// (so anyone near the new position sees it arrive) — both, not just one, unlike <see cref="ActorRespawned"/>'s
/// old broadcast which only ever covered the new-position side. General enough to reuse for any other
/// same-map instant jump later — not wired up for that today.
/// </summary>
public record ActorTeleported(IActor Actor, string MapId, Position OldPos, Position NewPos) : IGameEvent;

/// <summary>A swing began — mirrors "AttackSwingStart". <paramref name="HitFrameMs"/> is when the hit lands (melee) or a projectile launches (ranged); <paramref name="SwingEndMs"/> is when the attacker may swing again — the client draws one continuous arc across the whole span, split at the hit-frame.</summary>
public record AttackSwingStarted(IActor Attacker, IActor Target, long WindupStartMs, long HitFrameMs, long SwingEndMs, bool IsRanged) : IGameEvent;

/// <summary>Damage was applied — mirrors "CombatHit". <paramref name="Attacker"/> is null if it's no longer live (e.g. disconnected between issuing the hit and it landing).</summary>
public record ActorDamaged(IActor? Attacker, IActor Target, int Damage, int TargetHpAfter, int? TargetMaxHp, bool TargetDied) : IGameEvent;

/// <summary>Attack intent ended (died/cancelled/target gone) — mirrors "CombatStop". <paramref name="Attacker"/> null means it's already gone; nothing is broadcast in that case (no one left to be "near").</summary>
public record AttackEnded(IActor? Attacker, IActor Target, string Reason) : IGameEvent;

/// <summary>
/// A ranged swing's hit-frame launched a projectile, OR a homing skill-cast shot launched (<see cref="ProjectileController.LaunchForSkill"/>
/// — see that method's own doc comment for why a homing shot shares this event/model with an ordinary
/// auto-attack instead of <see cref="SkillshotLaunched"/>) — mirrors "ProjectileLaunch". Purely visual
/// client-side (see <see cref="ProjectileController"/> for the server's distance-travelled hit model);
/// <paramref name="Origin"/> is the attacker's position at launch, fixed for the projectile's whole flight.
/// <paramref name="Radius"/>/<paramref name="Color"/>/<paramref name="OutlineColor"/> are the flying shot's
/// own draw fields — an ordinary auto-attack always passes the same hardcoded look (see
/// <see cref="ProjectileController"/>'s own constants), a homing skill cast passes its own authored
/// <see cref="SkillCastParams.ProjectileRadius"/>/sibling params instead.
/// </summary>
public record ProjectileLaunched(IActor Attacker, IActor Target, Position Origin, long LaunchMs, double SpeedUnitsPerSec, int ProjectileId,
    double Radius, string Color, string OutlineColor) : IGameEvent;

/// <summary>A projectile's flight ended — mirrors "ProjectileEnd". <paramref name="Hit"/> is false on a fizzle (target died/vanished mid-flight, or it exceeded its max travel).</summary>
public record ProjectileResolved(int ProjectileId, IActor Attacker, IActor Target, bool Hit) : IGameEvent;

/// <summary>
/// A skill cast's real, physically-traveling, DODGEABLE shot launched (<see cref="SkillshotController"/>) —
/// mirrors "SkillshotLaunch". Purely visual client-side, same role <see cref="ProjectileLaunched"/> plays for
/// auto-attacks. <paramref name="AimPoint"/> is where the target was AT LAUNCH — the shot's fixed initial
/// (and only) direction, never recomputed (a homing skill shot uses <see cref="ProjectileLaunched"/> instead —
/// see <see cref="ProjectileController.LaunchForSkill"/>'s own doc comment — so there's no homing case left
/// here). <paramref name="Radius"/>/<paramref name="Color"/>/<paramref name="OutlineColor"/> are the flying
/// shot's own draw fields (see <see cref="SkillCastParams.ProjectileRadius"/> and its sibling params' own doc
/// comments) — distinct from <see cref="SkillEffectShown"/>'s impact/explosion burst.
/// </summary>
public record SkillshotLaunched(IActor Caster, Position Origin, Position AimPoint, long LaunchMs, double SpeedUnitsPerSec, int SkillshotId,
    double Radius, string Color, string OutlineColor) : IGameEvent;

/// <summary>A skillshot's flight ended — mirrors "SkillshotEnd". <paramref name="Hit"/> is true if it connected with at least one target (see <see cref="SkillshotController"/>'s <c>AnyHit</c>), false on a pure fizzle (missed everything, or exceeded its max travel with no hit at all).</summary>
public record SkillshotResolved(int SkillshotId, IActor Caster, bool Hit) : IGameEvent;

/// <summary>A stack was created or grown in <paramref name="Owner"/>'s inventory.</summary>
public record ItemAdded(PlayerActor Owner, ItemInstance Item) : IGameEvent;

/// <summary>Some or all of an item was removed from <paramref name="Owner"/>'s inventory.</summary>
public record ItemRemoved(PlayerActor Owner, int ItemInstanceId, int TemplateId, int Count) : IGameEvent;

/// <summary>An item moved from the bag into an equipment slot.</summary>
public record ItemEquipped(PlayerActor Owner, ItemInstance Item) : IGameEvent;

/// <summary>An item moved out of an equipment slot back into the bag.</summary>
public record ItemUnequipped(PlayerActor Owner, ItemInstance Item) : IGameEvent;

/// <summary>A player sold <paramref name="Count"/> units of ItemTemplate <paramref name="TemplateId"/> to <paramref name="Merchant"/> (published by <see cref="MerchantController.TrySell"/> after the transaction succeeded). Not sent for NPC-to-NPC sales (<see cref="MerchantController.SellFromWorker"/>). Consumed by quest progress (<see cref="QuestObjectiveKind.Sell"/>).</summary>
public record ItemSold(PlayerActor Seller, NpcActor Merchant, int TemplateId, int Count) : IGameEvent;

/// <summary>A player bought <paramref name="Count"/> units of ItemTemplate <paramref name="TemplateId"/> from <paramref name="Merchant"/> (published by <see cref="MerchantController.TryBuy"/> after the transaction succeeded). Consumed by quest progress (<see cref="QuestObjectiveKind.Buy"/>).</summary>
public record ItemBought(PlayerActor Buyer, NpcActor Merchant, int TemplateId, int Count) : IGameEvent;

/// <summary>A player crafted <paramref name="Count"/> units of <paramref name="ResultTemplateId"/> (the result of recipe <paramref name="RecipeId"/>). Published by <see cref="CraftingController.TryCraft"/> after a successful player craft. Consumed by quest progress (<see cref="QuestObjectiveKind.Craft"/>).</summary>
public record ItemCrafted(PlayerActor Player, int RecipeId, int ResultTemplateId, int Count) : IGameEvent;

/// <summary><paramref name="Owner"/> inspected an item that has <see cref="ItemTemplate.InspectText"/> authored — read-only (no inventory state changes), mirrors "ItemInspected". See InventoryController.TryInspect.</summary>
public record ItemInspected(PlayerActor Owner, string ItemName, string Text) : IGameEvent;

/// <summary><paramref name="Owner"/> used one unit of a bag item (<see cref="ItemUseController.TryUse"/>) — mirrors "ItemUsed", owner-only. Carries the template (the stack may be gone by now), the cooldown the use started (so the client can run its overlay) and <paramref name="Healed"/>, the HP the use actually gained (after the max-HP clamp; 0 for a non-healing item). The inventory change itself arrives as the usual <see cref="ItemRemoved"/>.</summary>
public record ItemUsed(PlayerActor Owner, int ItemInstanceId, ItemTemplate Template, long CooldownMs, string CooldownGroup, int Healed) : IGameEvent;

/// <summary><paramref name="Owner"/> asked to use <paramref name="ItemInstanceId"/> but it was refused for a reason the client can act on — mirrors "ItemUseRejected", owner-only. <paramref name="Reason"/> is one of <see cref="ItemUseController.ReasonCooldown"/>, <see cref="ItemUseController.ReasonDead"/>, <see cref="ItemUseController.ReasonNotUsable"/>, <see cref="ItemUseController.ReasonFullHp"/>. An unknown item id is not rejected out loud (nothing is published).</summary>
public record ItemUseRejected(PlayerActor Owner, int ItemInstanceId, string Reason) : IGameEvent;

/// <summary>
/// <paramref name="Actor"/> regained <paramref name="Amount"/> HP and now has <paramref name="Hp"/>/<paramref name="MaxHp"/> — mirrors
/// "ActorHealed", broadcast to everyone nearby (their HP bars) like <see cref="ActorDamaged"/>. Published for an item use
/// (<see cref="ItemUseController"/>), a level-up's full heal (<see cref="LevelController"/>) and passive regeneration
/// (<see cref="HealthRegenController"/>, batched to at most one per second). <paramref name="Amount"/> is the HP actually
/// gained (clamped at max), or for a level-up the gain including the new max-HP growth; <paramref name="Hp"/>/<paramref name="MaxHp"/>
/// are the authoritative values after the change.
/// </summary>
public record ActorHealed(IActor Actor, int Amount, int Hp, int MaxHp) : IGameEvent;

/// <summary><paramref name="Owner"/> successfully interacted with an <see cref="InteractableEntity"/> whose <see cref="TriggerTemplate.SubType"/> is <see cref="TriggerSubType.ShowLore"/> and its lore text resolved — see InteractableController.TryInteract. C#-side rename of the old FixtureInteracted event; the wire packet type string stays "FixtureInteracted" (see PacketFactory.BuildFixtureInteractedPacket), so this is a zero-client-impact rename.</summary>
public record InteractableLoreRevealed(PlayerActor Owner, string Name, string Text) : IGameEvent;

/// <summary>
/// A <see cref="TriggerTemplate"/> row's geometry state changed for <paramref name="Player"/> — published by
/// <see cref="TriggerController"/>'s sweep, which knows nothing about what <paramref name="Row"/>'s effect
/// does; carries the row itself (not just its id) both to spare consumers a redundant <see cref="GameData.GetTrigger"/>
/// lookup and so a hand-built row fed directly into <see cref="TriggerController.SweepTrigger"/> (the
/// existing unit-test convention every predecessor controller's own tests used) flows straight through to
/// <see cref="HazardController"/>/<see cref="QuestController"/> without needing to be registered in
/// <see cref="GameData"/> first. <see cref="TriggerEntered"/>/<see cref="TriggerExited"/> fire once per
/// transition for continuous rows (DamageOverTime/SlowMovement/WindZone/ZoneEnter/PointEnter/Discover);
/// <see cref="TriggerFired"/> fires at most once per cooldown window for one-shot rows (SpawnAmbush/
/// DamageBurst/ZoneTrigger/PointTrigger) — see <see cref="TriggerSubType"/>'s doc comment.
/// </summary>
public record TriggerEntered(PlayerActor Player, TriggerTemplate Row) : IGameEvent;
/// <summary>Inverse of <see cref="TriggerEntered"/> — <paramref name="Player"/> left a continuous row's zone/radius.</summary>
public record TriggerExited(PlayerActor Player, TriggerTemplate Row) : IGameEvent;
/// <summary>A one-shot <see cref="TriggerTemplate"/> row fired against <paramref name="Player"/> — see <see cref="TriggerEntered"/>'s doc comment.</summary>
public record TriggerFired(PlayerActor Player, TriggerTemplate Row) : IGameEvent;

/// <summary>
/// NPC-actor twin of <see cref="TriggerEntered"/> — <see cref="TriggerController"/>'s sweep is otherwise
/// player-only (see its class doc comment); these two additionally cover <see cref="TriggerType.Hazard"/>
/// rows only (never Trigger/Fixture-typed rows, which today only have player-facing consumers — Quest's
/// Discover-crediting, the two inert ZoneEnter/PointEnter placeholders), so a hazard zone/point can affect a
/// nearby monster the same geometry sweep already tracks for players, without changing anything about
/// Trigger/Fixture semantics. Introduced so a <see cref="TriggerSubType.BuffZone"/> row can grant an aura to
/// an NPC (e.g. a flower granting nearby pixies a buff) — see <see cref="HazardController"/>'s handling of
/// these two, which (for now) only reacts to BuffZone; other Hazard SubTypes are published for an NPC too
/// but have no NPC-side case yet, so they're harmlessly ignored.
/// </summary>
public record TriggerEnteredNpc(NpcActor Npc, TriggerTemplate Row) : IGameEvent;
/// <summary>Inverse of <see cref="TriggerEnteredNpc"/> — <paramref name="Npc"/> left a continuous Hazard row's zone/radius.</summary>
public record TriggerExitedNpc(NpcActor Npc, TriggerTemplate Row) : IGameEvent;

/// <summary><paramref name="Owner"/> flipped <paramref name="Target"/>'s lever/valve, which forced its linked <see cref="TriggerType.Hazard"/> row (see <see cref="TriggerTemplate.Value"/>) to the same state — carries the live entity (not just an id), same reasoning as <see cref="ResourceNodeAvailabilityChanged"/>, so the broadcaster can tell every nearby player, not just <paramref name="Owner"/>. See InteractableController.TryInteract. C#-side rename of the old MachineryToggled event; the wire packet type string stays "MachineryToggle" (see PacketFactory.BuildMachineryTogglePacket).</summary>
public record InteractableToggled(PlayerActor Owner, InteractableEntity Target) : IGameEvent;

/// <summary><paramref name="Player"/> approached a <see cref="TriggerSubType.Discover"/> row — merely getting close was enough, no interact required, same as <see cref="TriggerFired"/>. Published by <see cref="QuestController"/> (not <see cref="TriggerController"/>, which deliberately knows nothing about quests) on every fresh <see cref="TriggerEntered"/> for such a row, regardless of whether it advances any quest (ambient environmental flavor) — see QuestController's own Track-crediting side-effect.</summary>
public record TrackSignDiscovered(PlayerActor Player, int GroupId, int PointOrder, string ClueText) : IGameEvent;

/// <summary>
/// A ground item left the world — picked up, or its despawn timer elapsed. There's no equivalent
/// "LootDropped" spawn event: <see cref="EntityRegistry.AddGroundItem"/> already places the item in the
/// spatial grid, whose own <see cref="ActorBecameVisible"/> covers spawn visibility (same as NPCs/players)
/// — but grid removal is silent, so this explicit event is what tells nearby clients it's gone (mirrors
/// <see cref="ActorDespawned"/>).
/// </summary>
public record LootRemoved(ItemEntity ItemEntity, Position LastPos) : IGameEvent;

/// <summary>
/// A gatherable node was just gathered — <see cref="ResourceNodeEntity.Available"/> flips false. Spawn
/// visibility itself is already covered by the spatial grid's <see cref="ActorBecameVisible"/> (a node
/// never moves after <see cref="ResourceNodeController.Place"/>), but that fires once on approach and says
/// nothing about a later availability flip — same reasoning as <see cref="LootRemoved"/> for ground items.
/// Only ever published with <c>Available</c> false today: once its respawn timer elapses the node despawns
/// for good and a fresh instance takes its place elsewhere in the zone (see <see cref="ActorDespawned"/>/
/// <see cref="ResourceNodeController.Gather"/>) rather than this same instance flipping back available in
/// place.
/// </summary>
public record ResourceNodeAvailabilityChanged(ResourceNodeEntity Node) : IGameEvent;

/// <summary><paramref name="Actor"/>'s channeled interaction against <paramref name="Target"/> actually started (in range, timer begins) — mirrors "GatherStart". Published by <see cref="InteractMovementController"/>, fully generic (not resource-node-specific) even though <see cref="ResourceNodeEntity"/> is its only implementer of <see cref="IGatherable"/> today.</summary>
public record InteractionStarted(IActor Actor, IGatherable Target) : IGameEvent;

/// <summary><paramref name="Player"/> successfully finished gathering <paramref name="Node"/>, yielding <paramref name="Count"/> of <paramref name="ItemTemplateId"/> straight into their inventory — mirrors <see cref="ActorDamaged"/>'s role for Kill-quest credit, but for <see cref="QuestObjectiveKind.Gather"/> (see QuestController's subscription). Published by <see cref="GatherController"/>, not <see cref="InteractMovementController"/> — resource/inventory specifics live at that layer, not the generic approach-then-act one.</summary>
public record GatherCompleted(PlayerActor Player, ResourceNodeEntity Node, int ItemTemplateId, int Count) : IGameEvent;

/// <summary><paramref name="Owner"/>'s gold balance changed (a purchase from a Merchant, currently the only source) — mirrors "GoldUpdate".</summary>
public record GoldChanged(PlayerActor Owner, int Gold) : IGameEvent;

/// <summary>
/// <paramref name="Sender"/> sent a proximity chat message, already validated/trimmed/rate-limited by
/// <see cref="ChatController.Send"/> — mirrors "ChatReceived". Unlike every other player-triggered event in
/// this file, <see cref="GameEventBroadcaster"/> delivers this via <see cref="ConnectionManager.SendToNearbyJsonAsync"/>
/// keyed off <paramref name="Sender"/>'s OWN position (same as movement/combat broadcasts), not to the
/// sender alone — chat has no "owner-only" concept, and no global channel either; only whoever is within
/// the spatial grid's view square of the sender AT SEND TIME receives it (the sender themselves included,
/// same as any other nearby-broadcast).
/// </summary>
public record ChatMessageSent(PlayerActor Sender, string Text) : IGameEvent;

/// <summary><paramref name="Viewer"/> opened (or refreshed, e.g. right after a purchase) a Merchant's shop panel — mirrors "ShopOpen". <paramref name="PurchasableStock"/> is <see cref="Merchant"/>'s stock already filtered down to what <paramref name="Viewer"/> may currently buy (see MerchantController.IsPurchasable) — decided here, in Gameplay, rather than by the network layer, so PacketFactory/GameEventBroadcaster stay pure translators with no gameplay rules of their own.</summary>
public record MerchantOpened(PlayerActor Viewer, NpcActor Merchant, System.Collections.Generic.IReadOnlyDictionary<int, int> PurchasableStock) : IGameEvent;

/// <summary><paramref name="Viewer"/> opened (or refreshed, right after a craft) a station NPC's crafting panel - mirrors "CraftOpen". <paramref name="Recipes"/> is the player-craftable recipes of <paramref name="Station"/> (see CraftingController.RecipesAt); per-player flags (meetsLevel, canCraft, have) are derived from the viewer when the packet is built, with the same rules TryCraft applies.</summary>
public record CraftOpened(PlayerActor Viewer, NpcActor Station, System.Collections.Generic.IReadOnlyList<RecipeTemplate> Recipes) : IGameEvent;

/// <summary>
/// <paramref name="Viewer"/> talked to <paramref name="Npc"/> — mirrors "NpcDialogue" (offerable/turn-in-ready/in-progress
/// quests this NPC gives, computed fresh from <paramref name="Viewer"/>'s current <see cref="PlayerActor.Quests"/>).
/// <paramref name="FocusQuestId"/> is null for the ordinary "show everything this NPC offers" case (every existing
/// caller); when set (only by <see cref="NpcInteractionController"/>'s gossip-menu quest pick — see
/// <see cref="QuestController.OpenDialogue"/>'s own optional parameter), <see cref="PacketFactory.BuildDialoguePacket"/>
/// filters its <c>offerable</c>/<c>active</c> projections down to that one quest, so picking a quest row out of a
/// gossip menu opens a panel scoped to just that quest rather than the NPC's whole business.
/// </summary>
public record NpcDialogueOpened(PlayerActor Viewer, NpcActor Npc, int? FocusQuestId = null) : IGameEvent;

/// <summary>
/// <paramref name="Viewer"/>'s dialogue window with <paramref name="Npc"/> should close — mirrors "NpcDialogueClose".
/// Published only after a SUCCESSFUL quest accept or turn-in (<see cref="QuestController.TryAcceptQuest"/> /
/// <see cref="QuestController.TryTurnIn"/>), in place of the former re-published <see cref="NpcDialogueOpened"/>;
/// a failed attempt publishes nothing, so the window stays up.
/// </summary>
public record NpcDialogueClosed(PlayerActor Viewer, NpcActor Npc) : IGameEvent;

/// <summary><paramref name="Owner"/>'s quest progress changed — accepted, objective advanced, or turned in — mirrors "QuestLog" (always the owner's whole quest list, same "resend the full snapshot" treatment <see cref="ItemAdded"/>/<see cref="ItemRemoved"/> already get for inventory).</summary>
public record PlayerQuestsChanged(PlayerActor Owner) : IGameEvent;

/// <summary>The set of auto quests the game offers <paramref name="Owner"/> (<see cref="QuestController.AutoOffersFor"/>) changed — mirrors "AutoQuestOffers", owner-only, always the whole current list. Published by <see cref="QuestController.RefreshAutoOffers"/> only when the set differs from the one last announced.</summary>
public record AutoQuestsOffered(PlayerActor Owner) : IGameEvent;

/// <summary>
/// <paramref name="Viewer"/> clicked <paramref name="Npc"/> and it had either zero interactions or more than
/// one available right now (multiple offerable/active quests, and/or being a Merchant) — mirrors
/// "NpcGossip", the WoW-style greeting-plus-option-list menu <see cref="NpcInteractionController"/> opens
/// instead of jumping straight to a single panel. <paramref name="Options"/> is empty (not null) when
/// <paramref name="Npc"/> has nothing to offer at all — the gossip panel still opens, just with an empty list
/// plus whatever <paramref name="GreetingText"/> is authored (or a plain "nothing to say" fallback client-side)
/// — a click must always produce visible feedback, never a silent no-op. <paramref name="GreetingText"/> is
/// <see cref="NpcParams.GreetingText"/> verbatim (often null) — deliberately shown ONLY here, never on the
/// single-interaction fast path (<see cref="NpcDialogueOpened"/>/<see cref="MerchantOpened"/>), since "no intermediate menu" was decided to mean no greeting either.
/// </summary>
public record NpcGossipOpened(PlayerActor Viewer, NpcActor Npc, IReadOnlyList<GossipOption> Options, string GreetingText) : IGameEvent;

/// <summary><paramref name="Owner"/>'s mana balance changed (a skill cast's cost, or a cancel's refund — see <see cref="SkillsController"/>) — mirrors "ManaUpdate", the same owner-only broadcast <see cref="GoldChanged"/>/"GoldUpdate" already gets.</summary>
public record ManaChanged(PlayerActor Owner, int Mp, int MaxMp) : IGameEvent;

/// <summary><paramref name="Owner"/>'s XP/level changed (a kill, a quest turn-in reward, or a level-up itself) — mirrors "ExpUpdate", the same owner-only broadcast <see cref="GoldChanged"/>/<see cref="ManaChanged"/> already get. Always published by <see cref="LevelController.GrantExp"/>, even a grant that doesn't cross a level threshold.</summary>
public record PlayerExpChanged(PlayerActor Owner, int Level, int Exp, int ExpToNext, int MaxLevel) : IGameEvent;

/// <summary><paramref name="Owner"/> gained a level — mirrors "LevelUp". Published once per level actually gained (a big single XP grant can publish this more than once) by <see cref="LevelController.GrantExp"/>, alongside (not instead of) <see cref="PlayerExpChanged"/> — lets the client show a level-up flourish without diffing the level field itself.</summary>
public record PlayerLeveledUp(PlayerActor Owner, int NewLevel) : IGameEvent;

/// <summary>
/// <paramref name="Owner"/> just learned <paramref name="Skill"/> — mirrors "SkillLearned" (plus a fresh "LearnedSkills"
/// snapshot). Published by <see cref="SkillBookController"/>: <paramref name="Source"/> is
/// <see cref="SkillBookController.SourceLevel"/> (reached <see cref="SkillCastParams.UnlockLevel"/>, once per skill per
/// level actually gained) or <see cref="SkillBookController.SourceQuest"/> (a quest grant, the only source that is
/// persisted). <paramref name="Level"/> is the owner's level at that moment.
/// </summary>
public record SkillLearned(PlayerActor Owner, SkillCastTemplate Skill, string Source, int Level) : IGameEvent;

/// <summary>
/// <paramref name="Owner"/> entered the Discovery Log place <paramref name="Place"/> (a ZoneEnter/PointEnter trigger row) for the FIRST time and was paid
/// <paramref name="Xp"/> experience (the XP the level system actually credited, <see cref="LevelController.GrantExp"/>'s return: 0 at the level cap, never the
/// place's nominal value) — mirrors "DiscoveryUnlocked" plus a fresh "DiscoveryLog". Published once per place per character by
/// <see cref="ProgressionController"/> after the milestone is recorded; <see cref="PlayerService"/> persists it, and the "log complete" achievement listens to it.
/// </summary>
public record PlayerDiscovered(PlayerActor Owner, TriggerTemplate Place, int Xp) : IGameEvent;

/// <summary><paramref name="Owner"/> unlocked <paramref name="Achievement"/> (once per character, ever) — mirrors "AchievementUnlocked" plus a fresh "AchievementLog". Published by <see cref="ProgressionController"/> after the milestone is recorded; <see cref="PlayerService"/> persists it.</summary>
public record AchievementUnlocked(PlayerActor Owner, AchievementTemplate Achievement) : IGameEvent;

/// <summary>
/// The WoW-style "!"/"?" icon <paramref name="Viewer"/> should see above <paramref name="Npc"/> just changed
/// — mirrors "NpcQuestIndicator". Published by <see cref="QuestController.RefreshNearbyIndicatorsFor"/>
/// whenever something that could affect it happens (a level-up, or any quest accept/turn-in/cancel),
/// scoped to whichever quest-giving NPCs are currently near <paramref name="Viewer"/> — never a global
/// sweep. Always published, even with <paramref name="Indicator"/> <see cref="QuestIndicator.None"/>, so a
/// stale icon on the client gets cleared — same "resend the truth" convention <see cref="PlayerExpChanged"/>
/// and friends already follow.
/// </summary>
public record NpcQuestIndicatorChanged(PlayerActor Viewer, NpcActor Npc, QuestIndicator Indicator) : IGameEvent;

/// <summary>
/// <paramref name="Caster"/>'s cast of <paramref name="CastTemplate"/> actually began (in range, LOS clear,
/// mana deducted, cooldown reserved) — mirrors "CastStarted", broadcast to everyone nearby the same as
/// <see cref="AttackSwingStarted"/>/"AttackSwingStart" (everyone needs to see the cast bar). The client
/// derives cast-bar progress purely from <paramref name="CastStartMs"/>/<paramref name="CastEndMs"/>, the
/// same self-expiring-timer idiom the swing-arc packet already uses. <paramref name="TargetActor"/>/
/// <paramref name="Pos"/> are populated depending on <see cref="SkillCastParams.RequiresTarget"/>/
/// <see cref="SkillCastParams.IsGroundTargeted"/> — both null for a pure self-cast (<c>rallying_cry</c>/<c>arcane_barrier</c>).
/// </summary>
public record CastStarted(IActor Caster, SkillCastTemplate CastTemplate, long CastStartMs, long CastEndMs, IActor TargetActor, Position Pos) : IGameEvent;

/// <summary>
/// <paramref name="Caster"/>'s in-flight cast resolved (effects applied, or — for a pure-movement skill
/// like <c>blink</c> — the teleport happened) — domain-only signal (e.g. a future "casts landed" quest
/// objective), no dedicated wire packet: the client already knows a cast finished once <see cref="CastStarted"/>'s
/// own <c>castEnd</c> timestamp passes, and any damage it dealt already surfaces via <see cref="ActorDamaged"/>/"CombatHit".
/// </summary>
public record CastResolved(IActor Caster, SkillCastTemplate CastTemplate) : IGameEvent;

/// <summary>
/// <paramref name="Caster"/>'s cast of <paramref name="CastTemplate"/> ended without resolving — cancelled
/// (<c>CastSkillStop</c>, or a manual move/other channeled action interrupting it — same "any manual move
/// cancels the active intent outright" rule <see cref="AttackEnded"/> already documents), the caster/target
/// no longer being live (<paramref name="Reason"/> <c>"cancelled"</c>/<c>"targetGone"</c>), or a validation
/// gate rejecting it outright (<c>"no_los"</c>/<c>"cooldown"</c>/<c>"no_mana"</c>) — mirrors "CastInterrupted",
/// broadcast nearby the same as <see cref="AttackEnded"/>/"CombatStop". Published unconditionally on every
/// cancel, even one that lands mid-approach before any <see cref="CastStarted"/> ever fired for it — same
/// "always publish the end event, regardless of phase" rule <see cref="SkillsController.Cancel"/> already follows.
/// </summary>
public record CastInterrupted(IActor Caster, SkillCastTemplate CastTemplate, string Reason) : IGameEvent;

/// <summary>
/// <paramref name="Caster"/> aimed a ground-targeted skill (<c>frost_nova</c>/<c>blink</c>) at <paramref name="Pos"/>
/// — mirrors "GroundTargetIndicator", broadcast nearby so everyone sees the aim reticle/AoE footprint, not
/// just the caster. <paramref name="ExpiresAtMs"/> is <see cref="CastStarted.CastEndMs"/> (or "now", for an
/// instant cast) — same self-expiring-timer idiom as every other cast-bar/swing-arc packet; there's no
/// separate "indicator hidden" packet.
/// </summary>
public record GroundTargetIndicatorShown(IActor Caster, SkillCastTemplate CastTemplate, Position Pos, long ExpiresAtMs) : IGameEvent;

/// <summary>
/// A skill's impact/explosion flash landed at <paramref name="Pos"/> — mirrors "SkillEffectShown", the
/// visual counterpart to <see cref="GroundTargetIndicatorShown"/>'s AIM reticle: that one shows WHERE a
/// ground-targeted skill is about to land, this one shows a hit actually landing (skillshot impact,
/// <c>frost_nova</c>'s ground AoE, or <c>whirlwind_slash</c>'s self-centered AoE — see <see cref="SkillsController"/>'s
/// three publish sites). Published only when the casting skill authors a non-null/non-empty
/// <see cref="SkillCastParams.EffectColor"/> — every other skill publishes nothing at all, so today's
/// seven other skills render exactly as before. <paramref name="MapId"/> is carried explicitly (unlike most
/// events, which reach their map through a live <see cref="IActor"/>/<see cref="IEntity"/> reference)
/// because this event has no actor of its own, only a bare <see cref="Position"/> — <see cref="GameEventBroadcaster"/>
/// needs a mapId to route <c>SendToNearbyJsonAsync</c>, so each publish site threads its own caster's
/// <see cref="IActor.MapId"/> through here rather than the broadcaster needing extra plumbing.
/// <paramref name="DurationMs"/> is the skill's own authored <see cref="SkillCastParams.EffectDurationMs"/> —
/// <see cref="GameEventBroadcaster"/> converts it into an absolute <c>expiresAt</c> before sending, the same
/// self-expiring-timer idiom <see cref="GroundTargetIndicatorShown"/>'s own <paramref name="ExpiresAtMs"/> already uses.
/// </summary>
public record SkillEffectShown(Position Pos, double Radius, string Color, long DurationMs, string MapId) : IGameEvent;

/// <summary>
/// A buff/debuff landed (or refreshed/re-stacked) on <paramref name="Actor"/> — mirrors "BuffApplied",
/// broadcast nearby the same as <see cref="AttackSwingStarted"/>/<see cref="CastStarted"/> (everyone
/// watching a fight should see status effects land on anyone, not just their own). Published by
/// <see cref="SkillsController.ApplyResolvedEffect"/>'s BuffEffect branch for every buff apply, not just a
/// ticking one — a plain stat buff like <c>rallying_cry_buff</c> is just as visible as a DoT like
/// <c>arcane_mark</c>. Purely additive wire surface for a not-yet-built client hotbar/status-bar; no
/// server-side subscriber consumes this today. <paramref name="ExpiresAtMs"/> is derived from the
/// buff's own <c>RemainingDurationSeconds</c> at the moment of this apply — the same self-expiring-timer
/// idiom every other cast-bar/swing-arc packet already uses. <paramref name="StatusEffect"/> is the
/// applied buff definition's own <see cref="StatusEffectKind"/> tag (null for a plain stat/DoT buff with
/// none) — carried over the wire so the client can single out a movement-control effect (Root/Fear/
/// Charging/Slow) for a distinct, legible visual treatment instead of a generic buff chip keyed only off
/// whatever internal buffId a skill happened to author (see BUGS.md's "Frost Nova gives no visible
/// feedback" entry) — reading it off the definition rather than re-deriving it client-side means ANY
/// current or future StatusEffectKind-tagged buff (whatever its buffId) gets the same treatment for free.
/// <paramref name="Power"/> is the applied instance's own resolved magnitude (<see cref="ActiveBuff.Power"/>,
/// snapshotted at apply time) — 1 (its default) for every boolean-style Root/Fear/Charging apply, the
/// actual percentage for <see cref="HazardController"/>'s zone-based Slow (see
/// <see cref="EffectsController.ApplyBuffByDuration"/>'s own doc comment). Carried over the wire so the
/// client can show a Slow's real magnitude (e.g. "-30%") in its buff tooltip — that number is resolved
/// per-application (it depends on which zone(s) are overlapping), so it can't live in the static
/// per-buffId tooltip catalog the way every other buff's stat lines do.
/// </summary>
public record BuffApplied(IActor Actor, string BuffId, int Stacks, long AppliedAtMs, long ExpiresAtMs, StatusEffectKind? StatusEffect = null, float Power = 1f) : IGameEvent;

/// <summary>
/// A buff naturally expired (its duration ran out) on <paramref name="Actor"/> — mirrors "BuffExpired".
/// Published by <see cref="BuffTickController"/>, which is the only place duration decay actually removes
/// a buff for a live actor (<c>UnitModel.BuffDurationsStep</c>, called from <c>UnitModel.FireDueTicks</c>)
/// — detected by comparing <c>Battle.ActiveBuffs</c>' keys before/after that call. Not published for a
/// buff removed some other way (e.g. a future dispel/RemoveBuffEffect) — there is no such path today.
/// </summary>
public record BuffExpired(IActor Actor, string BuffId) : IGameEvent;

/// <summary>
/// <paramref name="Player"/>'s PvP flag/PK status changed — mirrors "FlagStateChanged". Published by
/// <see cref="FlagController"/> whenever <see cref="FlagState.IsFlagged"/> flips either way (freshly Flagged,
/// or naturally expired) or <see cref="FlagState.IsPk"/> flips false to true (permanent — see
/// <see cref="FlagController.MakePk"/>'s own doc comment) — including a same-status "refresh" (a repeat
/// flag-triggering hit that only pushes <paramref name="FlagExpiresAtMs"/> further out, without actually
/// changing <paramref name="IsFlagged"/> from true to true) so nearby clients always have the freshest expiry
/// for their own local "flagged remaining" countdown — the same "every apply republishes, not just the
/// first" precedent <see cref="BuffApplied"/>'s own doc comment documents for a buff refresh. Broadcast
/// nearby (everyone watching should see a purple/red name change on anyone, not just the player themselves),
/// unlike owner-only events like <see cref="GoldChanged"/>/<see cref="ManaChanged"/> — same reasoning
/// <see cref="BuffApplied"/> itself already gets.
/// </summary>
public record PlayerFlagChanged(PlayerActor Player, bool IsFlagged, bool IsPk, long FlagExpiresAtMs) : IGameEvent;

/// <summary>
/// <paramref name="Owner"/>'s Auto-battle status (see <see cref="AutoBattleController"/>) changed, or the owner just
/// toggled it and is owed an answer — mirrors "AutoBattleStatus", owner-only like <see cref="ManaChanged"/>/
/// <see cref="GoldChanged"/> (nobody else cares whether a character is on autopilot). Published only when the
/// status tuple (<paramref name="Enabled"/>/<paramref name="Status"/>/<paramref name="Reason"/>/<paramref name="TargetId"/>)
/// actually differs from the last one published, never once per driver tick — plus ALWAYS once per
/// <c>SetAutoBattle</c> request, even a redundant or refused one (<paramref name="Ack"/> then echoes that request's
/// <c>clientTime</c> and <paramref name="Skills"/> carries the accepted rotation list; both are null on a
/// spontaneous change). <paramref name="Status"/> is one of "seeking"/"fighting"/"paused"/"stopped";
/// <paramref name="Reason"/> is the pause cause ("moving"/"casting"/"gathering"/"manual attack"/"interacting"), the
/// stop cause ("died"/"timeout"/"error"/"dead"/"found"), or "" when there is none (a plain on/off).
/// <paramref name="TargetId"/> is the NPC being fought while "fighting", otherwise null.
/// </summary>
public record AutoBattleChanged(PlayerActor Owner, bool Enabled, string Status, string Reason, int? TargetId, System.Collections.Generic.IReadOnlyList<int>? Skills = null, long? Ack = null) : IGameEvent;

/// <summary>
/// The away log of <paramref name="Owner"/>, an orphan (see <see cref="PlayerActor.Orphaned"/>), has something new to save: it was opened, it gained a level, its kill count is due to be saved (at most
/// every <see cref="OrphanConfig.AwayFlushMs"/>), or its Auto-battle stopped. Published by <see cref="PlayerController"/>; <see cref="PlayerService"/> saves it. <paramref name="Log"/> is the
/// whole log as it is now (immutable), so the saver never reads the live actor, which may already be gone by then. Not sent to any client.
/// </summary>
public record AwayLogChanged(PlayerActor Owner, AwayLog Log) : IGameEvent;
