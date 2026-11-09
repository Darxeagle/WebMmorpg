using System;
using System.Collections.Concurrent;

/// <summary>Tunable combat numbers, injected so tuning doesn't require touching CombatService/SkillsController.</summary>
public class CombatConfig
{
    public double AttackRange { get; init; } = 60.0;
    /// <summary>How far from the target to stop when approaching — comfortably inside AttackRange so small movement/rounding error can't leave the attacker just outside it.</summary>
    public double ApproachStandoff { get; init; } = 45.0;
    public long ApproachRecheckMs { get; init; } = 300;
    public int MinDamage { get; init; } = 5;
    public int MaxDamage { get; init; } = 15;
    /// <summary>Flight speed (units/sec) for every ranged attacker's projectile — see <see cref="ProjectileController"/>.</summary>
    public double RangedProjectileSpeed { get; init; } = 500.0;
    /// <summary>Safety cap on a projectile's total travel, as a multiple of the firing attacker's own attack range — stops a shot chasing a kiting target forever if it can never quite close the distance.</summary>
    public double ProjectileFizzleRangeMultiplier { get; init; } = 3.0;
}

/// <summary>Resolved per-attacker combat range, melee/ranged split, and swing-speed inputs — see <see cref="CombatController.ResolveAttackProfile"/>. Which speed field actually matters depends on the attacker: an NPC uses <see cref="AttackProfile.SpeedMultiplier"/>, a player uses <see cref="AttackProfile.AttackSpeedBonus"/> — see <see cref="CombatController.ResolveSwingTiming"/>.</summary>
public readonly struct AttackProfile
{
    public double Range { get; }
    public bool IsRanged { get; }
    /// <summary>NPC-only: multiplies the caster's <c>CastShape.AutoAttack</c> row's own <c>CastTimeMs</c>/<c>CooldownMs</c> (see <see cref="CombatController.ResolveSwingTiming"/>) — 1.0 is that row's own baseline cadence, 3.0 swings/fires three times slower. Unused for a player attacker.</summary>
    public double SpeedMultiplier { get; }
    /// <summary>Player-only: the equipped weapon's <see cref="EquipmentTemplate.Stats"/>.<c>AttackSpeed</c> (0 if unarmed/no bonus), added to <see cref="CombatController.PlayerBaseAttackSpeed"/> to get the player's total attacks/sec. Unused for an NPC attacker.</summary>
    public double AttackSpeedBonus { get; }

    public AttackProfile(double range, bool isRanged, double speedMultiplier = 1.0, double attackSpeedBonus = 0)
    {
        Range = range;
        IsRanged = isRanged;
        SpeedMultiplier = speedMultiplier;
        AttackSpeedBonus = attackSpeedBonus;
    }
}

/// <summary>
/// Combat mechanics shared by anything that fights, operating purely through <see cref="IActor"/> — the
/// same role <see cref="MovementController"/> plays for movement. Owns damage application/resolution and
/// the on-hit status-effect dispatch; the cast LIFECYCLE for a regular attack (approach, cast-timer,
/// cooldown reservation, auto-repeat) is <see cref="SkillsController"/>'s job now — auto-attack is authored
/// as a real skill (<c>CastShape.AutoAttack</c>, <c>auto_attack_melee</c>/<c>auto_attack_ranged</c>) that
/// calls <see cref="ResolveAndApplyAutoAttackHit"/> once its own cast timer elapses, the same way any other
/// skill calls <see cref="EffectsController.ResolveAndApply"/> — the old bespoke <c>SwingHandle</c>/
/// <c>StartSwing</c> windup/hit-frame/recovery machinery and its own separate per-attacker cooldown map are
/// retired; timing/cooldown scaling still needs to vary per-caster (weapon/NPC attack speed) on top of the
/// row's own baseline cast-time/cooldown ratio, which is why <see cref="ResolveSwingTiming"/> stays here for
/// <see cref="SkillsController"/> to call rather than being resolved entirely on the skill's own row.
/// Fully synchronous — publishes domain events via
/// <see cref="GameEventBus"/> fire-and-forget (no await), so it never itself becomes async.
/// Death policy (respawn/teleport) differs per actor kind and needs scheduling/aggro access this
/// class doesn't have, so it doesn't try to run it — <see cref="ApplyDamage"/> just raises
/// <see cref="ActorDamaged"/> (with <c>TargetDied</c>) same as everything else it reports, and whichever
/// Gameplay controller owns that actor (<see cref="PlayerController"/>/<see cref="NpcController"/>)
/// reacts to it by subscribing, the same way <see cref="PlayerService"/> reacts to <see cref="ActorMoveStopped"/>
/// for persistence.
/// </summary>
public class CombatController
{
    private readonly GameEventBus _events;
    private readonly ProjectileController _projectiles;
    private readonly MovementController _movement;
    private readonly EffectsController _effects;
    private readonly BattleContext _battleContext;
    private readonly Random _rng = new();

    /// <summary>
    /// A player's attack speed with no weapon-specific bonus — see the equipped weapon's <see cref="EquipmentTemplate.Stats"/>.<c>AttackSpeed</c>,
    /// which is ADDED to this to get the player's total attacks/sec (<see cref="ResolveSwingTiming"/>). AttackSpeed
    /// is defined so that 1.0 means exactly one attack per second (a 1000ms full cast+cooldown cycle); this
    /// default of 0.8 gives an unarmed/no-bonus player a 1250ms cycle. NPC attack speed is a completely
    /// separate, multiplicative mechanism (<see cref="NpcParams.AttackSpeedMultiplier"/>) and never reads
    /// this constant.
    /// </summary>
    public const double PlayerBaseAttackSpeed = 0.8;

    /// <summary>Floor clamp on a player's total attack speed (<see cref="PlayerBaseAttackSpeed"/> + the equipped weapon's <see cref="EquipmentTemplate.Stats"/>.<c>AttackSpeed</c>) so a very negative weapon bonus can't produce a zero/negative or absurdly long swing cycle.</summary>
    private const double MinPlayerAttackSpeed = 0.05;

    /// <summary>
    /// A player's baseline AbilityPower with no equipment source — no weapon/armor authors a meaningfully
    /// large <see cref="Stats.AbilityPower"/> today (see <see cref="ResolveEffectiveStats"/>, which adds
    /// <see cref="PlayerActor.EquipmentStats"/> — including whatever AbilityPower a future staff/wand
    /// authors — on top of this floor), so every player just gets this flat constant for now — see
    /// <see cref="SkillsController"/>'s mage skills (fireball/frost_nova/arcane_missiles), all "base + N AP"
    /// scaled. Same "named baseline constant" treatment as <see cref="PlayerBaseAttackSpeed"/>.
    /// </summary>
    public const float PlayerBaseAbilityPower = 50f;

    /// <summary>
    /// Per-level combat-stat growth for a player, added <c>(player.Level - 1)</c> times on top of
    /// <see cref="PlayerBaseAbilityPower"/>/equipment in <see cref="ResolveEffectiveStats"/> — the player
    /// counterpart to an <see cref="NpcTemplate"/>'s own authored <see cref="NpcTemplate.StatsPerLevel"/>.
    /// A flat named constant rather than a DI-injected config, same "named baseline constant" treatment as
    /// <see cref="PlayerBaseAbilityPower"/>/<see cref="PlayerBaseAttackSpeed"/> — <see cref="ResolveEffectiveStats"/>
    /// is <c>static</c> (shared with <see cref="SkillsController"/>), so there's no instance to inject a
    /// config into. Doesn't include <see cref="Stats.Health"/>: that field is inert for a live actor's real
    /// max HP (see <see cref="RpgUnitModel"/>'s own doc comment) — HP/MP pool growth instead goes through
    /// <see cref="LevelingConfig"/>'s <c>HpPerLevel</c>/<c>MpPerLevel</c>, applied directly to
    /// <see cref="HealthState"/>/<see cref="ManaState"/> by <see cref="LevelController"/>.
    /// </summary>
    public static readonly Stats PlayerStatsPerLevel = new Stats { AttackDamage = 1f, Armor = 1f };

    public CombatController(GameEventBus events, ProjectileController projectiles, MovementController movement, EffectsController effects, BattleContext battleContext)
    {
        _events = events;
        _projectiles = projectiles;
        _movement = movement;
        _effects = effects;
        _battleContext = battleContext;
    }

    /// <summary>
    /// Resolves how far, whether ranged, and how fast <paramref name="actor"/> attacks: an NPC reads its
    /// <see cref="NpcTemplate"/> (speed via the multiplicative <see cref="AttackProfile.SpeedMultiplier"/>), a
    /// player reads its equipped Weapon-slot <see cref="EquipmentTemplate"/> (speed via the additive
    /// <see cref="AttackProfile.AttackSpeedBonus"/> — melee and ranged weapons alike, not just ranged). Both
    /// fall back to <paramref name="config"/>'s melee default range/no speed adjustment when unset
    /// (0/false/1.0/0), so untouched data keeps today's behavior.
    /// </summary>
    public static AttackProfile ResolveAttackProfile(IActor actor, CombatConfig config)
    {
        if (actor is NpcActor npc)
        {
            var range = npc.Template.Params.AttackRange > 0 ? npc.Template.Params.AttackRange : config.AttackRange;
            return new AttackProfile(range, npc.Template.Params.IsRanged, speedMultiplier: npc.Template.Params.AttackSpeedMultiplier);
        }

        if (actor is PlayerActor player)
        {
            var weapon = player.EquippedWeapon;
            if (weapon is { IsRanged: true })
                return new AttackProfile(weapon.AttackRange > 0 ? weapon.AttackRange : config.AttackRange, true, attackSpeedBonus: weapon.Stats.AttackSpeed);
            if (weapon != null)
                return new AttackProfile(config.AttackRange, false, attackSpeedBonus: weapon.Stats.AttackSpeed);
        }

        return new AttackProfile(config.AttackRange, false);
    }

    /// <summary>
    /// Which of the two authored auto-attack skills (<c>auto_attack_melee</c>/<c>auto_attack_ranged</c>)
    /// <paramref name="actor"/> should cast right now, based on its own LIVE <see cref="ResolveAttackProfile"/>
    /// — the one piece of lookup logic both <see cref="CombatService.HandleAttackStartAsync"/> (players) and
    /// <see cref="AttackBehavior.Enter"/> (NPCs) need to pick a <c>CastShape.AutoAttack</c> TemplateId to hand
    /// to <see cref="SkillsController.StartCast"/>.
    /// </summary>
    public static SkillCastTemplate ResolveAutoAttackTemplate(IActor actor, CombatConfig config)
    {
        var profile = ResolveAttackProfile(actor, config);
        var skillId = profile.IsRanged ? "auto_attack_ranged" : "auto_attack_melee";
        return GameData.GetSkillCastBySkillId(skillId);
    }

    /// <summary>Applies damage, clamped at 0, and raises <see cref="ActorDamaged"/>. On death, marks the actor destroyed. Otherwise notifies <paramref name="onDamaged"/> (e.g. an NPC's AI aggro hook) — only if the attacker is still live. <paramref name="attacker"/> may be null if it's no longer live.</summary>
    public (int hpAfter, bool isDead) ApplyDamage(IActor actor, IActor? attacker, int damage, Action<IActor, int> onDamaged = null) =>
        ApplyDamage(_events, actor, attacker, damage, onDamaged);

    /// <summary>A body that already died (<see cref="NpcLife.Dead"/> or <see cref="NpcLife.Despawned"/>): another hit that lands on it is not a second death, so it never raises <see cref="ActorDamaged.TargetDied"/> again (no second loot, kill credit or respawn timer).</summary>
    private static bool IsCorpse(IActor actor) => actor is NpcActor { Life: not NpcLife.Alive };

    /// <summary>Static twin of the instance <see cref="ApplyDamage"/> — lets <see cref="ProjectileController"/> apply a hit on impact without needing a <see cref="CombatController"/> reference (which would otherwise be a constructor cycle, since this class hands ranged swings off to that one).</summary>
    public static (int hpAfter, bool isDead) ApplyDamage(GameEventBus events, IActor actor, IActor? attacker, int damage, Action<IActor, int> onDamaged = null)
    {
        actor.Health.Hp = Math.Max(0, actor.Health.Hp - damage);
        var died = actor.Health.Hp == 0 && !IsCorpse(actor);

        if (!died && attacker != null)
            onDamaged?.Invoke(attacker, damage);

        events.Publish(new ActorDamaged(attacker, actor, damage, actor.Health.Hp, actor.Health.MaxHp, died));
        return (actor.Health.Hp, died);
    }

    /// <summary>
    /// <see cref="ApplyDamage"/>'s twin for damage that was already subtracted from <c>Health.Hp</c> by
    /// the BattleSystem engine itself — a skill/tick's <see cref="UnitModel.ApplyEffectSingle"/> against a
    /// live <see cref="RpgUnitModel"/> mutates the actor's real HP directly (it's a redirect onto the same
    /// <see cref="HealthState"/>, not a separate shadow copy — see that class's own doc comment), so by
    /// the time a caller knows how much damage landed, <c>Health.Hp</c> already reflects it. Calling
    /// <see cref="ApplyDamage"/> here would subtract <paramref name="damage"/> a second time. Same
    /// death-check/<paramref name="onDamaged"/>/<see cref="ActorDamaged"/>-publish shape otherwise.
    /// <see cref="CombatController.ResolveDamage"/> (regular attacks) never hits this path at all — it
    /// resolves the engine's modifiers/formula into a plain number without ever touching the target's
    /// Battle/Health, specifically so <see cref="ApplyDamage"/> stays the one real mutation for that path
    /// (melee: immediate; ranged: deferred to <see cref="ProjectileController"/>'s actual impact).
    /// </summary>
    public static (int hpAfter, bool isDead) ReportDamage(GameEventBus events, IActor actor, IActor? attacker, int damage, Action<IActor, int> onDamaged = null)
    {
        var died = actor.Health.Hp == 0 && !IsCorpse(actor);

        if (!died && attacker != null)
            onDamaged?.Invoke(attacker, damage);

        events.Publish(new ActorDamaged(attacker, actor, damage, actor.Health.Hp, actor.Health.MaxHp, died));
        return (actor.Health.Hp, died);
    }

    /// <summary>
    /// How long a regular attack's cast-time (windup) and the rest of its cooldown (recovery) take for
    /// <paramref name="attacker"/> right now — <see cref="SkillsController.BeginCast"/>'s per-cast override
    /// for <c>CastShape.AutoAttack</c>, replacing the fixed absolute <c>CastTimeMs</c>/<c>CooldownMs</c>
    /// every other skill's row authors as literal milliseconds, since weapon/monster attack speed varies
    /// per caster and per equipment change (unlike a skill's own cooldown, which is the same for everyone).
    /// <paramref name="rowCastTimeMs"/>/<paramref name="rowCooldownMs"/> are the caster's own
    /// <c>auto_attack_melee</c>/<c>auto_attack_ranged</c> row's <c>CastTimeMs</c>/<c>CooldownMs</c> fields
    /// (<see cref="SkillCastTemplate"/>) — reinterpreted here as a cast:recovery RATIO
    /// (<c>rowCastTimeMs / (rowCastTimeMs + rowCooldownMs)</c>, always summing to 1 once normalized this
    /// way regardless of the two raw values) rather than literal durations, which is what makes the row
    /// itself the one place that ratio is authored/tuned (Sheet-editable per weapon class, not a single
    /// global constant). NPC cadence is multiplicative — <paramref name="profile"/>.
    /// <see cref="AttackProfile.SpeedMultiplier"/> scales the row's own two values directly (1.0 = the
    /// row's own baseline cadence, 3.0 = three times slower). Player cadence is additive — see
    /// <see cref="PlayerBaseAttackSpeed"/>'s own doc comment; <c>totalAttackSpeed</c> attacks/sec means a
    /// <c>1000/totalAttackSpeed</c> ms full cycle, split into windup/recovery by that same row-derived
    /// ratio rather than a hardcoded 50/50 split.
    /// </summary>
    public static (long windupMs, long recoveryMs) ResolveSwingTiming(IActor attacker, AttackProfile profile, long rowCastTimeMs, long rowCooldownMs)
    {
        if (attacker is NpcActor)
        {
            var windupMs = (long)Math.Round(rowCastTimeMs * profile.SpeedMultiplier);
            var recoveryMs = (long)Math.Round(rowCooldownMs * profile.SpeedMultiplier);
            return (windupMs, recoveryMs);
        }
        else
        {
            var totalAttackSpeed = Math.Max(MinPlayerAttackSpeed, PlayerBaseAttackSpeed + profile.AttackSpeedBonus);
            var cycleMs = 1000.0 / totalAttackSpeed;
            var windupShare = (double)rowCastTimeMs / (rowCastTimeMs + rowCooldownMs);
            var windupMs = (long)Math.Round(cycleMs * windupShare);
            var recoveryMs = (long)Math.Round(cycleMs) - windupMs;
            return (windupMs, recoveryMs);
        }
    }

    /// <summary>
    /// Rolls and applies one regular-attack hit against <paramref name="target"/> — <see cref="SkillsController.Resolve"/>'s
    /// <c>CastShape.AutoAttack</c> case calls this once, synchronously, the instant its own cast timer
    /// (<see cref="ResolveSwingTiming"/>'s <c>windupMs</c>) elapses, the same "hit lands when the cast-time
    /// ends" moment every other skill resolves at. Rolls damage via <see cref="ResolveDamage"/>, then
    /// either applies it immediately (melee) or hands off to <see cref="ProjectileController"/> (ranged,
    /// resolved later on the shot's actual impact) — exactly <c>ResolveHitFrame</c>'s old body, just no
    /// longer scheduling anything itself (the caller owns cast-timer/cooldown scheduling now).
    /// </summary>
    public void ResolveAndApplyAutoAttackHit(IActor attacker, IActor target, AttackProfile profile, CombatConfig config)
    {
        var damage = ResolveDamage(attacker, target, config);

        if (profile.IsRanged)
        {
            _projectiles.Launch(attacker, target, damage, config);
        }
        else
        {
            var onDamaged = target is NpcActor npc ? (Action<IActor, int>)npc.Behavior.NotifyDamaged : null;
            ApplyDamage(target, attacker, damage, onDamaged);
            ApplyOnHitEffects(_movement, _effects, attacker, target);
        }
    }

    /// <summary>
    /// Regular-attack damage, resolved through the ported BattleSystem engine (shared/BattleSystem)
    /// instead of an ad-hoc formula: builds a plain <see cref="DamageEffect"/> (base = the deterministic
    /// average of the attacker's min/max, see below) and runs it through <see cref="EffectsSolver"/>
    /// exactly like a real skill would, using <see cref="EquipmentAdjustedTarget"/> to feed each side's
    /// live equipment bonuses in as <see cref="Stats.AttackDamage"/>/<see cref="Stats.Armor"/> without
    /// baking them into either actor's persistent <see cref="UnitModel"/> (equipment can change anytime;
    /// baking it in would go stale the moment gear is swapped). No more random roll — deterministic
    /// (Min+Max)/2, replacing the old <c>_rng.Next(Min, Max+1)</c> (players configure Min==Max in every
    /// test that asserts an exact number today, so this preserves every one of them exactly).
    ///
    /// Deliberately never touches <c>target.Battle</c>/HP — this is ONLY the calculation half (resolve
    /// modifiers/buffs into a final int amount), never the application half. <see cref="ResolveHitFrame"/>
    /// applies the returned number via <see cref="ApplyDamage"/> at the moment it should actually land:
    /// immediately for melee, or deferred to <see cref="ProjectileController"/>'s real impact for a ranged
    /// attack (whose flight can still be dodged/interrupted between hit-frame and impact). Since
    /// <c>Battle.CurrentHp</c> is a live redirect onto the real <see cref="HealthState"/> (see
    /// <see cref="RpgUnitModel"/>), running this through <see cref="UnitModel.ApplyEffectSingle"/> would
    /// mutate real HP immediately regardless of melee/ranged — exactly the early/double-application this
    /// method avoids by computing the number directly instead.
    /// </summary>
    private int ResolveDamage(IActor attacker, IActor target, CombatConfig config)
    {
        // An NPC attacker's whole damage now comes from its own EffectiveStats.AttackDamage via the
        // attackDamageScaling below (ResolveEffectiveStats), same mechanism equipment AttackDamage already
        // uses for players — so there's no separate flat baseline for an NPC the way config.MinDamage/
        // MaxDamage is a player's unarmed baseline.
        var baseDamage = attacker is PlayerActor ? (config.MinDamage + config.MaxDamage) / 2f : 0f;

        var attackerStats = ResolveEffectiveStats(attacker);
        var targetStats = ResolveEffectiveStats(target);

        var damageEffect = new DamageEffect
        {
            Type = EffectType.Damage,
            Category = EffectCategory.Primary,
            Target = EffectTarget.Other,
            Tags = new List<EffectTag> { EffectTag.Physical },
            // AttackDamageScaling: 100 makes ResolveStatValue add AttackDamage 1:1 (Base + 100*AD/100),
            // matching the old flat "+AttackBonus" exactly rather than a percentage-style rating.
            Damage = new StatValue(baseDamage, attackDamageScaling: 100),
        };

        var effects = new List<Effect> { damageEffect };
        var subjects = target.Battle.GetActiveBuffSubjects(SubjectType.OnGlobalSelfHit);
        EffectsSolver.SolveEffects(effects, new EquipmentAdjustedTarget(attacker.Battle, attackerStats), new EquipmentAdjustedTarget(target.Battle, targetStats), subjects, _rng);

        var resolved = (DamageEffect)effects[0];
        // Armor: flat mitigation, mirroring the old flat "-DefenseBonus" exactly (not a rating/percentage).
        resolved.Damage.Base -= targetStats.Armor;
        resolved.Damage.Base = MathF.Max(1, resolved.Damage.Base);

        // Matches UnitModel.ApplyDamage's own MathF.Floor(baseDamage * power) with power=1 exactly — see
        // this method's own doc comment for why that's computed here instead of by actually calling it.
        return (int)MathF.Floor(resolved.Damage.Base);
    }

    /// <summary>
    /// Live combat-facing Stats for either side of a hit — read fresh every call (not cached on either
    /// actor's UnitModel) so equipping/unequipping gear or a level-up never goes stale. For a player: sums
    /// every equipped item's own <see cref="EquipmentTemplate.Stats"/> (<see cref="PlayerActor.EquipmentStats"/>),
    /// the flat <see cref="PlayerBaseAbilityPower"/> floor, and <see cref="PlayerStatsPerLevel"/> scaled by
    /// <c>(player.Level - 1)</c>. For an NPC: its own template's <see cref="NpcTemplate.EffectiveStats"/>
    /// (base <see cref="NpcTemplate.Stats"/> scaled by <see cref="NpcTemplate.StatsPerLevel"/> for its
    /// authored <see cref="NpcTemplate.Level"/>) — previously always empty/zero here, so e.g. NPC Armor was
    /// silently inert; every existing template still defaults every field but Health/AttackDamage to zero,
    /// so this is a behavior change only for content that authors something else. <c>internal</c> (not
    /// <c>private</c>) so <see cref="SkillsController"/> reuses this exact mapping for skill damage too,
    /// rather than duplicating it — see <see cref="PlayerBaseAbilityPower"/>'s doc comment for why
    /// AbilityPower is folded in here rather than staying regular-attack-only.
    /// </summary>
    internal static Stats ResolveEffectiveStats(IActor actor) => actor switch
    {
        PlayerActor player => player.EquipmentStats + new Stats { AbilityPower = PlayerBaseAbilityPower } + PlayerStatsPerLevel * (player.Level - 1),
        NpcActor npc => npc.Template.EffectiveStats,
        _ => new Stats()
    };

    /// <summary>
    /// Wraps a real <see cref="UnitModel"/> for one EffectsSolver call, substituting live equipment-derived
    /// Stats in place of whatever's baked into the model's own (equipment-agnostic) BaseStats — see
    /// <see cref="ResolveEffectiveStats"/>. <c>internal</c> (not <c>private</c>) so <see cref="SkillsController"/>
    /// reuses this exact struct rather than duplicating it — see that class's own doc comment for how it
    /// combines this with <c>actor.Battle.Stats</c> (buff-derived AttackDamage/AbilityPower) for a skill's
    /// live stats, which this struct alone deliberately doesn't do (kept identical to <see cref="ResolveDamage"/>'s
    /// existing equipment-only usage here).
    /// </summary>
    internal readonly struct EquipmentAdjustedTarget : IEffectTarget
    {
        private readonly UnitModel _inner;
        public Stats Stats { get; }
        public float CurrentHp => _inner.CurrentHp;
        public float MaxHp => _inner.MaxHp;
        public int GetBuffStacks(string buffId) => _inner.GetBuffStacks(buffId);

        public EquipmentAdjustedTarget(UnitModel inner, Stats effectiveStats)
        {
            _inner = inner;
            Stats = effectiveStats;
        }
    }

    /// <summary>
    /// Runs every on-hit status effect an <see cref="NpcTemplate"/> attacker can carry — Root, Knockback,
    /// Fear, in that fixed order — against <paramref name="target"/>, called once per landed hit from both
    /// the melee hit-frame (<see cref="ResolveHitFrame"/>) and <see cref="ProjectileController"/>'s ranged
    /// impact, the only two places a hit actually lands. Static rather than an instance method for the same
    /// reason each Apply*IfInflicted helper below was: <see cref="ProjectileController"/> needs to call this
    /// too, without a <see cref="CombatController"/> reference of its own, so it takes
    /// <paramref name="movement"/>/<paramref name="effects"/> explicitly instead. A future on-hit effect
    /// (e.g. a Slow/Poison DoT) is one more line here, not one more line at both call sites.
    /// </summary>
    public static void ApplyOnHitEffects(MovementController movement, EffectsController effects, IActor? attacker, IActor target)
    {
        ApplyRootIfInflicted(effects, attacker, target);
        ApplyKnockbackIfInflicted(movement, attacker, target);
        ApplyFearIfInflicted(effects, attacker, target);
    }

    /// <summary>
    /// Roots <paramref name="target"/> in place for <see cref="NpcParams.InflictsRootMs"/> if
    /// <paramref name="attacker"/> is an NPC configured to inflict it — a no-op for every existing monster
    /// (the default is 0). Routed through <see cref="EffectsController.ApplyBuffByDuration"/> (not
    /// <c>MovementController</c> directly) so the actual movement side effect — only movement is refused,
    /// the target can still fight back, unlike a full stun — fires from that one shared dispatch point.
    /// </summary>
    private static void ApplyRootIfInflicted(EffectsController effects, IActor? attacker, IActor target)
    {
        if (attacker is not NpcActor npc || npc.Template.Params.InflictsRootMs <= 0) return;
        effects.ApplyBuffByDuration(target, attacker, "root", npc.Template.Params.InflictsRootMs);
    }

    /// <summary>
    /// Shoves <paramref name="target"/> away from <paramref name="attacker"/> by <see cref="NpcParams.KnockbackDistance"/>
    /// if <paramref name="attacker"/> is an NPC configured to inflict it — a no-op for every existing
    /// monster (the default is 0).
    /// </summary>
    private static void ApplyKnockbackIfInflicted(MovementController movement, IActor? attacker, IActor target)
    {
        if (attacker is not NpcActor npc || npc.Template.Params.KnockbackDistance <= 0) return;
        movement.Knockback(target, attacker.Position, npc.Template.Params.KnockbackDistance);
    }

    /// <summary>
    /// Fears <paramref name="target"/> for <see cref="NpcParams.InflictsFearMs"/> if <paramref name="attacker"/>
    /// is an NPC configured to inflict it — a no-op for every existing monster (the default is 0). Routed
    /// through <see cref="EffectsController.ApplyBuffByDuration"/>, which snapshots <paramref name="attacker"/>'s
    /// position at the moment of the hit as the flee source (see <see cref="MovementController.StartFleeFrom"/>,
    /// which actually starts the flee) rather than tracking it live — the attacker may move or die
    /// afterward, same "resolved once" treatment <see cref="ApplyKnockbackIfInflicted"/>'s shove already gets.
    /// </summary>
    private static void ApplyFearIfInflicted(EffectsController effects, IActor? attacker, IActor target)
    {
        if (attacker is not NpcActor npc || npc.Template.Params.InflictsFearMs <= 0) return;
        effects.ApplyBuffByDuration(target, attacker, "fear", npc.Template.Params.InflictsFearMs);
    }

    public static bool InRange(Position a, Position b, double range) => Distance(a, b) <= range;

    public static double Distance(Position a, Position b)
    {
        var dx = a.X - b.X;
        var dy = a.Y - b.Y;
        return Math.Sqrt(dx * (double)dx + dy * (double)dy);
    }

    /// <summary>Point <paramref name="standoff"/> units away from <paramref name="to"/>, along the line from <paramref name="from"/>.</summary>
    public static Position StandoffPoint(Position from, Position to, double standoff)
    {
        var dx = to.X - from.X;
        var dy = to.Y - from.Y;
        var dist = Math.Sqrt(dx * (double)dx + dy * (double)dy);
        if (dist <= standoff) return from; // already within standoff distance — shouldn't happen, caller already range-checked

        var ratio = (dist - standoff) / dist;
        return new Position(
            (int)Math.Round(from.X + dx * ratio),
            (int)Math.Round(from.Y + dy * ratio),
            to.Z);
    }

    /// <summary>
    /// Point <paramref name="distance"/> units away from <paramref name="from"/>, along the line toward
    /// <paramref name="to"/> — <see cref="StandoffPoint"/>'s sibling, same dx/dy/normalize math, just measured
    /// FROM the origin instead of short-of the destination. Used by <see cref="SkillshotController"/> every
    /// step to recompute a traveling skillshot's current position from its fixed launch direction and
    /// accumulated travel distance. <paramref name="to"/> == <paramref name="from"/> (zero-length direction,
    /// undefined) returns <paramref name="from"/> unchanged, same defensive guard <see cref="StandoffPoint"/>
    /// needs for its own degenerate case.
    /// </summary>
    public static Position PointAtDistance(Position from, Position to, double distance)
    {
        var dx = to.X - from.X;
        var dy = to.Y - from.Y;
        var dist = Math.Sqrt(dx * (double)dx + dy * (double)dy);
        if (dist <= 0) return from; // direction is undefined — travel is moot

        var ratio = distance / dist;
        return new Position(
            (int)Math.Round(from.X + dx * ratio),
            (int)Math.Round(from.Y + dy * ratio),
            to.Z);
    }
}
