/// <summary>
/// Everything about an <see cref="NpcTemplate"/> beyond its identity/art/placement/combat-basics columns —
/// wander/aggro tuning (<see cref="Wander"/>/<see cref="Aggro"/>), job/civilian dispatch (<see cref="Kind"/>/
/// <see cref="Job"/>), and attack-profile overrides. One flat record with per-field defaults, kept out of
/// dedicated <see cref="NpcTemplate"/> columns since a given field only matters for some <see cref="Kind"/>/
/// <see cref="Job"/> combinations. Parsed once, at Sheet-read time (<c>GameDataSync</c>'s <c>ReadNpcs</c>) —
/// <see cref="NpcTemplate.Params"/> holds this type directly, never a raw JSON string.
/// </summary>
/// <param name="Wander">This NPC's wander tuning, or null if it holds still — see <see cref="WanderParams"/>'s own doc comment for the null-is-the-flag convention.</param>
/// <param name="Aggro">This NPC's aggro tuning, or null if it never aggroes on its own — see <see cref="AggroParams"/>.</param>
/// <param name="Job">This Civilian's job assignment/work-cycle tuning, or null for a jobless quest-giver — see <see cref="JobParams"/>.</param>
/// <param name="SkillTemplateId">
/// The <see cref="SkillCastTemplate.TemplateId"/> this <see cref="NpcKind.Monster"/> NPC knows how to cast
/// (join key into <c>GameData.GetSkillCast</c>, same numeric id a player's own CastSkillStart packet sends)
/// — 0 (the default, so almost every row leaves it unauthored) means "no skill, plain auto-attack only".
/// <see cref="AttackBehavior"/> is what actually drives the cast attempt while fighting; this field is only
/// the static "which skill" assignment, one per NPC template.
/// </param>
/// <param name="InflictsRootMs">How long a landed hit roots the target in place (default 0 = never) — see the server's <c>StatusEffectKind.Root</c>/CombatController.ApplyRootIfInflicted. Lives here (not <see cref="NpcTemplate.Stats"/>) since it's an on-hit behavior flag, not a BattleSystem stat.</param>
/// <param name="KnockbackDistance">How far, in world units, a landed hit physically shoves the target back along the attacker-to-target line (default 0 = never) — see MovementController.Knockback/CombatController.ApplyKnockbackIfInflicted.</param>
/// <param name="InflictsFearMs">How long a landed hit redirects the target's own move commands away from the attacker's position at the moment of the hit (default 0 = never) — see the server's <c>StatusEffectKind.Fear</c>/CombatController.ApplyFearIfInflicted.</param>
/// <param name="SpawnPoint">
/// The exact map point name (e.g. <c>"Woodcutter Home"</c>) a Civilian/Merchant/Guard-kind template spawns
/// at, authored explicitly instead of derived from <see cref="NpcTemplate.Name"/> — see
/// <see cref="NpcController.SpawnFlavorNpcs"/>, which resolves this FIRST when present and throws if it's
/// authored but doesn't resolve to a real point on the template's own <see cref="NpcTemplate.LocationMapId"/>
/// (a real authoring mistake deserves a loud startup failure, not a silent stand-in position). Null (the
/// default, and every template authored before this field existed) falls back to that same method's older
/// <c>"&lt;Name&gt; Home"</c>-then-<c>"Spawn"</c> convention unchanged — this field doesn't replace that
/// convention, it's a more explicit, typo-proof alternative to it for a template whose display name
/// shouldn't have to double as a map-point name (see <c>LESSONS.md</c>'s several "Name"/"Name Home" mismatch
/// entries for why an explicit reference beats name-derivation). Unused for a <see cref="NpcKind.Guard"/>
/// template — see the class doc comment's own note on <c>"GateGuard"</c>-kind points instead, a many-per-map
/// mechanism <see cref="SpawnPoint"/>'s one-name-one-point shape can't express.
/// </param>
/// <param name="Sprite">
/// The animated sprite set this NPC is drawn from and its own scale/brightness/contrast/hue (see <see cref="SpriteParams"/>), or null
/// (the default, every template authored before this field): the NPC keeps its static art (<see cref="NpcTemplate.ImageLink"/>) unless
/// <c>shared/sprites/index.json</c> maps that link to a set. Authored inside the Sheet's <c>Npcs.Params</c> JSON blob like
/// <see cref="GreetingText"/>: a new JSON key, no new column. Sent to the clients in the spawn packet (<c>sprite</c>); the server does nothing else with it.
/// </param>
/// <param name="GreetingText">
/// An optional short greeting line shown at the top of the gossip menu (see <see cref="NpcGossipOpened"/>) —
/// e.g. a merchant's welcome line, or a quest-giver's brief flavor greeting before their list of quest
/// options. Null for most NPCs (the overwhelming majority), authored per-NPC directly inside the Sheet's
/// <c>Npcs.Params</c> JSON blob — this is a new JSON key, not a new Sheet column, so
/// <see cref="NpcTemplate.Params"/> already deserializes it for free via its existing
/// <c>JsonSerializer.Deserialize&lt;NpcParams&gt;</c> call, with zero GameDataSync/LocationSync schema
/// changes required. Deliberately never shown on the single-interaction fast path (a click that resolves
/// straight to one panel — a single offerable/active quest, or being a bare Merchant with no
/// quests at all — skips this entirely, same as it skips the gossip menu itself) — only surfaced when the
/// gossip menu (<see cref="NpcInteractionController"/>) actually opens, because that's the only place a
/// "hello" line has anywhere to sit before the list of options. This is a deliberate scope decision, not
/// an oversight: "no intermediate menu" on the fast path was decided to mean no greeting either, so a
/// future reader shouldn't reopen the question of surfacing it there too.
/// </param>
/// <param name="Harmless">
/// True for a monster that stands where it spawns and never takes part in a fight: it gets no behaviour at all (no wandering, no aggro scan, no counter-attack when hit, see
/// <see cref="NpcBehaviorController.AssignInitialBehavior"/>), but can be attacked and killed like any monster (loot, XP). Its <see cref="NpcTemplate.Stats"/> attack damage is never used.
/// It is placed by its spawner whatever its movement speed is (<see cref="NpcController.IsFlavorSpawnCandidate"/> skips it). Omitted from the JSON while false; meant for a Scatter spawner's monsters (a pack alert is not expected to reach it).
/// </param>
public record NpcParams(
    WanderParams Wander = null,
    AggroParams Aggro = null,
    NpcKind Kind = NpcKind.Monster, JobParams Job = null,
    bool IsRanged = false, double AttackRange = 0, double AttackSpeedMultiplier = 1.0,
    int SkillTemplateId = 0,
    long InflictsRootMs = 0, double KnockbackDistance = 0, long InflictsFearMs = 0,
    int Size = 0, string SpawnPoint = null, string GreetingText = null, SpriteParams Sprite = null,
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingDefault)] bool Harmless = false)
{
    /// <summary>Whether this NPC wanders on its own — true iff <see cref="Wander"/> is authored. Replaces the old standalone <c>CanWander</c> flag.</summary>
    public bool CanWander => Wander != null;

    /// <summary>Whether this NPC aggroes on its own — true iff <see cref="Aggro"/> is authored. Replaces the old standalone <c>CanAggro</c> flag.</summary>
    public bool CanAggro => Aggro != null;

    /// <summary>The art token pipeline's target sprite height in px (see make_clean72.py's own --token-size)
    /// — also doubles as this NPC's client-side click-hit radius (see AppController._hitTestNpc), so a
    /// custom-sized sprite's clickable area grows/shrinks to match instead of needing a second hand-tuned
    /// number. 0 (unauthored) falls back to the pipeline's own default of 72 — see <see cref="EffectiveSize"/>.</summary>
    public int EffectiveSize => Size > 0 ? Size : 72;

    /// <summary>
    /// The one shared "is this NPC a legal attack/cast target right now" rule — Monster-kind is always
    /// attackable; a Guard-kind (see <see cref="GuardBehavior"/> — friendly on its face, same footing as a
    /// working Civilian here, even though it fights back and calls for backup like an aggressive one once
    /// actually hit), a working Civilian (has a <see cref="JobParams"/>, e.g. Hunter/Woodcutter/Miner/
    /// Blacksmith — the ones with their own combat-reactive AI), or a Merchant (no combat AI of its own,
    /// but never quest-load-bearing the way a jobless Civilian quest-giver can be) is only attackable with
    /// <paramref name="force"/>; anything else (a jobless Civilian quest-giver) is never
    /// attackable, force or not — killing a quest-giver specifically risks stranding whatever quest chain
    /// depends on talking to them again. Shared between the server's basic-attack path
    /// (<c>CombatService.IsAttackable(NpcTemplate, bool)</c>) and skill-cast path
    /// (<c>SkillsController.IsValidEnemyTarget</c>) so both honor the identical rule instead of each
    /// re-deriving it — mirrors <c>FlagState.AttackableWithForce</c>'s own naming/shape for the analogous
    /// player-target rule. A force-attack landing on a Guard also (re)Flags the attacker — see
    /// <see cref="FlagController"/>'s own Civilian-kind branch, which Guard shares.
    /// </summary>
    public bool AttackableWithForce(bool force) =>
        Kind == NpcKind.Monster || (force && (Kind == NpcKind.Guard || Kind == NpcKind.Merchant || (Kind == NpcKind.Civilian && Job != null)));
}
