using System;
using System.Collections.Generic;
using System.Linq;

/// <summary>Pure in-memory state for one active character. Built by <see cref="PlayerService.LoadAsync"/> once the character's row has been resolved.</summary>
public class PlayerActor : ActorBase
{
    public int CharacterId { get; init; }
    public string Name { get; init; }
    public InventoryState Inventory { get; set; } = new InventoryState();
    public int Gold { get; set; }

    /// <summary>PvP flag/karma state (Flagged/PK/expiry) — see <see cref="FlagState"/>'s own doc comment and <see cref="FlagController"/> for the mechanic that owns it. Session-only, same lifecycle as every other <c>*State</c> sibling on this class.</summary>
    public FlagState Flag { get; set; } = new FlagState();

    /// <summary>Tick at which each item cooldown group ("potion", "food", ...) is ready again, written by <see cref="ItemUseController"/>. A group with no entry (or a tick in the past) is ready. Session-only, like skill cooldowns.</summary>
    public Dictionary<string, long> ItemCooldownEndTick { get; } = new();

    /// <summary>Out-of-combat HP regeneration bookkeeping — see <see cref="HealthRegenState"/> and <see cref="HealthRegenController"/>. Session-only.</summary>
    public HealthRegenState Regen { get; } = new HealthRegenState();

    /// <summary>Server-side Auto-battle driver state (enabled flag, rotation, anchor, sticky target, pause hold, ...) — see <see cref="AutoBattleState"/>; <see cref="AutoBattleController"/> is the only writer. Session-only, same lifecycle as <see cref="Flag"/>.</summary>
    public AutoBattleState AutoBattle { get; } = new AutoBattleState();

    /// <summary>
    /// ORPHANED: the actor is alive in the world with no connection behind it, because its socket dropped (or its
    /// player logged out / switched character) while <see cref="AutoBattle"/> was enabled — the character keeps
    /// hunting on its own until it dies, is switched off after a re-attach, or the orphan timeout
    /// (<see cref="OrphanConfig.MaxOrphanMs"/>) runs out. A character is always in one of three states: ABSENT (no
    /// actor), ATTACHED (actor + a connection routed to it), ORPHANED (actor, no route, this flag). Written only by
    /// <see cref="PlayerController"/> on the tick thread. Invariant <c>Orphaned =&gt; AutoBattle.Enabled</c>, except for the
    /// single tick between the driver stopping and <see cref="PlayerController"/> removing the orphan.
    /// </summary>
    public bool Orphaned { get; set; }

    /// <summary>The scheduled orphan-timeout callback (null unless <see cref="Orphaned"/>); cancelled on re-attach and on removal.</summary>
    public Guid? OrphanTimeoutId { get; set; }

    /// <summary>The away log of the current orphan period; null unless <see cref="Orphaned"/>. Opened, counted and stopped by <see cref="PlayerController"/> only; <see cref="PlayerService"/> saves every change.</summary>
    public AwayLog? Away { get; set; }

    /// <summary>The scheduled "save the away kills" callback (null when no kill is waiting to be saved); cancelled when the log stops and when the orphan ends.</summary>
    public Guid? AwayFlushId { get; set; }

    /// <summary>Character level — see <see cref="LevelController.GrantExp"/> for how it advances. Persisted on <see cref="Character.Level"/> (loaded/saved by <see cref="PlayerService"/>).</summary>
    public int Level { get; set; } = 1;

    /// <summary>XP accumulated toward the next level (resets to the remainder on level-up, not to 0) — see <see cref="LevelingConfig.ExpToNextLevel"/>. Persisted on <see cref="Character.Experience"/>.</summary>
    public int Exp { get; set; }

    /// <summary>The part of the last kill XP that was not a whole point, in hundredths of a point (0..99), paid with a later kill — see <see cref="LevelController.GrantKillExp"/>. Session-only: a new session loses at most one point.</summary>
    public int KillExpCarry { get; set; }

    /// <summary>Monsters this character has killed in all, by hand or by Auto-battle (its own killing blows on Monster-kind NPCs) — counted by <see cref="QuestController"/>, the input of an auto quest's <see cref="QuestAutoOffer.MinKills"/>. Persisted on <see cref="Character.Kills"/> (with the experience, see <see cref="PlayerService.PersistExpAsync"/>).</summary>
    public int Kills { get; set; }

    /// <summary>When this character was created (UTC), the input of an auto quest's <see cref="QuestAutoOffer.MinMinutes"/>; null for a character created before the time was stored (it counts as old enough). Persisted on <see cref="Character.CreatedUtc"/>.</summary>
    public DateTime? CreatedUtc { get; set; }

    /// <summary>The ids of the auto quests last announced to the client as offered (<see cref="AutoQuestsOffered"/>), so an unchanged offer is not sent again. Session-only; written by <see cref="QuestController"/> only.</summary>
    public HashSet<int> OfferedAutoQuestIds { get; set; } = new();

    /// <summary>QuestId to progress — a quest with no entry here is simply unstarted. See <see cref="QuestProgress"/>.</summary>
    public Dictionary<int, QuestProgress> Quests { get; } = new();

    /// <summary>SkillCastTemplate ids granted outside the level curve (a quest's <see cref="QuestTemplate.RewardSkillTemplateId"/>) — the only part of "which skills the player knows" that is stored; level unlocks are derived from <see cref="Level"/>. See <see cref="SkillBookController"/>. Persisted as <see cref="CharacterSkill"/> rows by <see cref="PlayerService"/>.</summary>
    public HashSet<int> GrantedSkills { get; } = new();

    /// <summary>Every (<see cref="MilestoneKind"/>, ref id) this character has unlocked — Discovery Log places and achievements, see <see cref="ProgressionController"/>. Persisted append-only as <see cref="CharacterMilestone"/> rows by <see cref="PlayerService"/> (one insert per unlock, never rewritten).</summary>
    public HashSet<(MilestoneKind Kind, int RefId)> Milestones { get; } = new();

    /// <summary>Whether this character has unlocked the milestone <paramref name="refId"/> of <paramref name="kind"/> - the one spelling of the (kind, id) key; callers never build the tuple themselves.</summary>
    public bool HasMilestone(MilestoneKind kind, int refId) => Milestones.Contains((kind, refId));

    /// <summary>Records the milestone; false when it was already recorded (so a caller can use it as "first time only").</summary>
    public bool AddMilestone(MilestoneKind kind, int refId) => Milestones.Add((kind, refId));

    /// <summary>Summed (via <see cref="Stats"/>'s own <c>+</c> operator) from every currently-equipped item's <see cref="EquipmentTemplate.Stats"/>. Computed on demand rather than cached on equip/unequip, the same reasoning as <see cref="ActorBase.Position"/> — it can't go stale.</summary>
    public Stats EquipmentStats => EquippedItems.Select(i => GameData.GetEquipment(i.TemplateId)?.Stats ?? default).Aggregate(new Stats(), (sum, s) => sum + s);

    /// <summary>The equipped Weapon-slot item's stat template, or null if nothing's equipped there — used by <see cref="CombatController.ResolveAttackProfile"/> to decide melee vs. ranged range for a player attacker.</summary>
    public EquipmentTemplate EquippedWeapon => EquippedItems.Where(i => i.Slot == EquipSlot.Weapon).Select(i => GameData.GetEquipment(i.TemplateId)).FirstOrDefault();

    private IEnumerable<ItemInstance> EquippedItems => Inventory.Items.Where(i => i.Slot != null);
}
