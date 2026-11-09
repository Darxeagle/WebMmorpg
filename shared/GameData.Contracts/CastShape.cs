using System.Text.Json.Serialization;

/// <summary>
/// How a <see cref="SkillCastTemplate"/>'s caster reaches its resolution point — see
/// <see cref="SkillsController.Resolve"/>'s dispatch for the full set and exactly what each one does.
/// A real C# enum (unlike <see cref="TriggerSubType"/>, which stays a plain int-backed enum specifically
/// because its committed JSON round-trips as a raw ordinal) — decorated with
/// <see cref="JsonStringEnumConverter"/> so it always serializes/deserializes as its member NAME through
/// <c>skill_casts.json</c>, never a raw ordinal. That converter is attached directly to the type (not to
/// the ambient <c>JsonSerializerOptions</c> either <c>GameDataSync</c> or <see cref="GameData"/> construct,
/// neither of which registers one), so this stays safe to reorder/insert into regardless of what other
/// enums in this codebase do — the exact landmine <c>TriggerSubType</c> hit once already (see that type's
/// own doc comment) when a mid-sequence insert silently reinterpreted every already-authored row. A typo'd
/// Sheet value (e.g. <c>"SelfAOE"</c>) now fails loudly with a <see cref="System.Text.Json.JsonException"/>
/// at <c>GameData.Load</c> — deserialization itself is the validity check, no separate startup assertion
/// needed the way the old <c>string</c>-typed field required.
/// </summary>
[JsonConverter(typeof(JsonStringEnumConverter))]
public enum CastShape
{
    /// <summary>Plain single-target hit (or a pure self-buff, when there's no target at all) — every skill that doesn't need one of the shapes below.</summary>
    SingleTarget,

    /// <summary>AoE centered on the caster's own position — fired once per enemy found in radius (<c>whirlwind_slash</c>, <c>brutal_slam</c>).</summary>
    SelfAoe,

    /// <summary>Ground-targeted AoE, fired once per enemy found within Radius of the clicked point (<c>frost_nova</c>).</summary>
    GroundAoe,

    /// <summary>A real, physically-traveled homing dash toward the target's LIVE position, stopping <c>MeleeStandoff</c> short of it (<c>charge</c>) — see <see cref="MovementController.ChargeTowardTarget"/>.</summary>
    Charge,

    /// <summary>
    /// A dash straight through the target's direction (captured once at cast-start, no re-aiming) — named
    /// for what it actually does: TOUCHES, not a one-shot AoE fan-out. Its travel distance is either a real
    /// boar/wolf-style FIXED length (<see cref="SkillCastParams.Distance"/>, when authored nonzero —
    /// <c>gore_charge</c>'s own 300) or, when unauthored (0), an ADAPTIVE "close to melee range and stop"
    /// distance computed once up front (distance-to-target minus <see cref="SkillCastParams.MeleeStandoff"/>)
    /// — see <see cref="SkillCastParams.Distance"/>'s own doc comment for the full split. Resolves
    /// CONTINUOUSLY while traveling either way, not just on arrival — every step it searches for enemies
    /// within the row's own Radius of wherever the caster currently is, applying the effect to each one at
    /// most once for the whole dash — see <see cref="MovementController.ChargeTo"/> and
    /// <see cref="SkillsController.Resolve"/>/<see cref="SkillsController.DashStep"/>.
    /// </summary>
    DashAndTouch,

    /// <summary>
    /// A regular weapon attack (<c>auto_attack_melee</c>/<c>auto_attack_ranged</c>), authored as a real skill
    /// so it shares <see cref="SkillsController"/>'s cast lifecycle (approach/cast-timer/cooldown) instead of
    /// the retired swing system. Unlike every other shape, this row's own <c>CastTimeMs</c>/<c>CooldownMs</c>/
    /// <c>Range</c> are baseline placeholders only — <see cref="SkillsController.Resolve"/>/<c>BeginCast</c>/
    /// <c>ApproachThenCast</c> override all three per-cast from the caster's own LIVE attack profile (equipped
    /// weapon for a player, template stats for an NPC — see <see cref="CombatController.ResolveAttackProfile"/>/
    /// <see cref="CombatController.ResolveSwingTiming"/>), since weapon/monster attack speed varies per
    /// caster, something no other skill needs. Damage/on-hit-effects stay on <see cref="CombatController"/>'s
    /// existing math (<see cref="CombatController.ResolveAndApplyAutoAttackHit"/>) rather than the BattleSystem
    /// <c>Effect</c> tree — an NPC's own <c>NpcStats.MinDamage/MaxDamage</c> varies per template, which a
    /// single shared skill's <c>StatValue</c> formula can't reproduce (NPCs carry no equipment-derived
    /// <c>AttackDamage</c>). Also the only shape that auto-repeats (re-issues <c>StartCast</c> against the
    /// same target after each resolve) — every other shape is fire-once.
    /// </summary>
    AutoAttack,
}
