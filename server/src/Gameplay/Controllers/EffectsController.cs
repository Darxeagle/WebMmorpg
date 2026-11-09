using System;
using System.Collections.Generic;

/// <summary>
/// The sole place a live actor's <see cref="IActor.Battle"/> (a <see cref="RpgUnitModel"/> — a direct
/// redirect onto the actor's real <see cref="HealthState"/>, not a shadow copy) gets mutated by combat:
/// resolving a skill's Trigger/Effect tree (<see cref="ResolveAndApply"/>), applying one already-solved
/// effect (<see cref="ApplyResolvedEffect"/>), and applying a buff's due OnTick effect
/// (<see cref="ApplyTickEffect"/>) all funnel through here — <see cref="SkillsController"/> (cast
/// lifecycle: approach, timers, cooldowns, mana) and <see cref="BuffTickController"/> (the periodic
/// sweep) both just call into this rather than each carrying their own copy of "resolve/apply an
/// Effect", which is what <see cref="CombatController.ResolveDamage"/>/<see cref="BuffTickController"/>
/// used to do independently (see git history — this class is exactly that duplication, unified).
/// <see cref="CombatController.ResolveDamage"/> is the one exception: regular-attack damage is resolved
/// as a pure number (never touches <c>Battle</c>) so it can defer WHEN it actually lands to melee-vs-
/// ranged timing — see that method's own doc comment.
///
/// Also owns the one thing a plain <see cref="UnitModel.ApplyEffectSingle"/> can't: when a just-applied
/// buff carries a <see cref="StatusEffectKind"/> tag (Root/Fear), the matching imperative
/// <see cref="MovementController"/> side effect (cut off in-flight movement / kick off a flee) fires
/// automatically, from ONE place, regardless of who applied the buff — a skill's own authored
/// <c>required_buffs</c> entry, a regular attack's <see cref="NpcStats.InflictsRootMs"/>/
/// <see cref="NpcStats.InflictsFearMs"/> (via <see cref="ApplyBuffByDuration"/>), or (later) a hazard
/// zone. Previously this only worked through 3 special-cased <see cref="MovementController"/> entry
/// points (<c>ApplyRoot</c>/<c>ApplyFear</c>/<c>ChargeTo</c>) that a skill-authored Root/Fear buff never
/// went through at all. <c>Charging</c> is the one deliberate exception — see <see cref="MovementController.ChargeTo"/>'s
/// own doc comment for why it stays self-managed instead of routing through here.
/// </summary>
public class EffectsController
{
    private readonly GameEventBus _events;
    private readonly BattleContext _battleContext;
    private readonly MovementController _movement;
    private readonly Random _rng = new();

    public EffectsController(GameEventBus events, BattleContext battleContext, MovementController movement)
    {
        _events = events;
        _battleContext = battleContext;
        _movement = movement;
    }

    /// <summary>
    /// Resolves one skill's OnCast/OnTargetHit triggers against a specific (<paramref name="caster"/>,
    /// <paramref name="target"/>) pair and applies the result — replicates the relevant parts of
    /// <see cref="FighterModel.UseSkill"/>/<see cref="FighterModel.ApplyEffects"/> directly against the
    /// real, persistent <see cref="UnitModel"/>s (<see cref="IActor.Battle"/>) rather than a throwaway
    /// <see cref="FighterModel"/> (which would fork a parallel copy of the actor's buffs/HP away from the
    /// real, persistent one), minus the Skills/ExtraGlobalSubjects bookkeeping that only matters for a
    /// full FighterModel. Called once per target — an AoE's fan-out just calls this once per enemy found,
    /// each with a fresh trigger clone (this method clones <paramref name="skill"/>'s trigger effects
    /// itself, every call — see <see cref="EffectsSolver.SolveEffects"/>'s own doc comment on why a
    /// shared effect tree can't be reused across resolutions, it mutates in place). <paramref name="aimPoint"/>
    /// is passed straight through to <see cref="ApplyResolvedEffect"/> — see that method's own doc comment.
    /// </summary>
    public void ResolveAndApply(IActor caster, IActor target, Skill skill, Position? aimPoint = null)
    {
        var casterWrapper = new CombatController.EquipmentAdjustedTarget(caster.Battle, LiveStats(caster));
        var targetWrapper = new CombatController.EquipmentAdjustedTarget(target.Battle, LiveStats(target));

        foreach (var trigger in skill.Triggers)
        {
            var effects = trigger.Effects.ConvertAll(e => e.Clone());

            if (trigger.Type == BattleTriggerType.OnCast)
            {
                EffectsSolver.SolveEffects(effects, casterWrapper, targetWrapper, null, _rng);
                foreach (var e in effects) ApplyResolvedEffect(caster, target, e, aimPoint);
            }
            else if (trigger.Type == BattleTriggerType.OnTargetHit)
            {
                var subjects = new List<Subject>();
                foreach (var s in skill.Subjects) if (s.Type == SubjectType.OnThisHit) subjects.Add(s);
                subjects.AddRange(caster.Battle.GetActiveBuffSubjects(SubjectType.OnGlobalTargetHit));

                EffectsSolver.SolveEffects(effects, casterWrapper, targetWrapper, subjects, _rng);
                foreach (var e in effects) ApplyResolvedEffect(caster, target, e, aimPoint);
            }
        }
    }

    /// <summary>
    /// Applies one already-solved effect — same shape <see cref="FighterModel.ApplyEffects"/> uses (pick
    /// the unit by <see cref="Effect.Target"/>, apply, fire a Buff's OnApply sub-trigger, recurse into
    /// SubEffects), plus a few additions: a <see cref="DamageEffect"/> reports its HP delta via
    /// <see cref="CombatController.ReportDamage"/> (not <see cref="CombatController.ApplyDamage"/>, which
    /// would subtract it a second time — <c>Battle.ApplyEffectSingle</c> below already mutated the real
    /// HP directly, see <see cref="RpgUnitModel"/>'s own doc comment) so it publishes
    /// <see cref="ActorDamaged"/>/"CombatHit" the same way auto-attack damage does; a
    /// <see cref="BuffEffect"/> whose definition carries a <see cref="StatusEffectKind"/> tag triggers the
    /// matching <see cref="MovementController"/> side effect (see this class's own doc comment); and
    /// <see cref="TeleportEffect"/>/<see cref="KnockbackEffect"/> bypass <c>Battle.ApplyEffectSingle</c>
    /// entirely (see those types' own doc comments — Position isn't an engine concept, only this
    /// server-side class can act on one). <paramref name="aimPoint"/> is the point those two effects move
    /// toward/away from — null (the default) falls back to <paramref name="target"/>'s position for
    /// Teleport or <paramref name="caster"/>'s position for Knockback, which is exactly right for a plain
    /// single-target cast; <see cref="SkillsController"/> passes the real ground/AoE-center point through
    /// for any cast shape where that differs (a ground-targeted teleport, or an AoE's own knockback origin).
    /// </summary>
    public void ApplyResolvedEffect(IActor caster, IActor target, Effect effect, Position? aimPoint = null)
    {
        var unit = effect.Target == EffectTarget.Self ? caster : target;

        if (effect is DamageEffect)
        {
            ApplyDamageAndReport(unit, caster, effect);
        }
        else if (effect is TeleportEffect teleport)
        {
            _movement.Blink(unit, aimPoint ?? target.Position, teleport.MaxDistance.Base);
        }
        else if (effect is KnockbackEffect knockback)
        {
            // No dead check: a target the hit just killed is a corpse lying in the world for a while (NpcController.HandleDeath) and is shoved like a living one;
            // MovementController itself refuses a body that is already gone from the world.
            if (knockback.Speed.Base > 0) _movement.KnockbackTimed(unit, aimPoint ?? caster.Position, knockback.Distance.Base, knockback.Speed.Base);
            else _movement.Knockback(unit, aimPoint ?? caster.Position, knockback.Distance.Base);
        }
        else
        {
            // Snapshot before mutating — compared after, below, to decide whether RecalculateSpeed needs
            // to run at all (see that method's own doc comment). Driven by the actual resulting speed
            // change rather than checking specific buff ids/tags, so ANY current or future stat-modifying
            // effect that happens to touch movement speed (a Slow-tagged buff, a flat MoveSpeedBonus buff
            // like pixies_grace, ...) is covered generically, applied or removed alike.
            var speedBefore = MovementController.EffectiveSpeed(unit);
            unit.Battle.ApplyEffectSingle(effect, 1f, _battleContext);

            if (effect is BuffEffect buffEffect)
            {
                var definition = _battleContext.GetBuff(buffEffect.BuffId);
                // The instance ApplyEffectSingle/ApplyBuff just created or refreshed — list[0] for a
                // unique buff (every one of today's buffs is unique; a fresh apply appends it as the only
                // entry, a refresh mutates that same entry in place) or the just-appended list[^1] for a
                // (currently hypothetical) stacking non-unique one.
                var buffInstances = unit.Battle.ActiveBuffs[buffEffect.BuffId];
                var active = definition.IsUnique ? buffInstances[0] : buffInstances[buffInstances.Count - 1];

                // Snapshot this buff's OnTick damage/heal against the applier's live stats right now, at
                // apply time — see ActiveBuff.CachedTickEffects' own doc comment for why (a live MMO's
                // original caster might be long gone by the time a later tick actually fires). Every
                // OnTick effect authored so far targets Self (the buff HOLDER itself — see
                // BuffTickController's own doc comment for why a tick always applies to its holder), so
                // the only thing that varies per-buff is whose stats the tick's StatValue scales off of:
                // effect.Target tells us who `unit` (the buff holder) is relative to the caster — Self
                // means the caster buffed themselves (statsSource == unit), Other means the caster placed
                // it onto target (statsSource == caster).
                var tickTrigger = definition.Triggers.Find(t => t.Type == BattleTriggerType.OnTick);
                if (tickTrigger != null)
                {
                    var statsSource = effect.Target == EffectTarget.Self ? unit : caster;
                    var tickEffects = tickTrigger.Effects.ConvertAll(e => e.Clone());
                    var statsSourceWrapper = new CombatController.EquipmentAdjustedTarget(statsSource.Battle, LiveStats(statsSource));
                    var unitWrapper = new CombatController.EquipmentAdjustedTarget(unit.Battle, LiveStats(unit));
                    EffectsSolver.SolveEffects(tickEffects, statsSourceWrapper, unitWrapper, null, _rng);
                    active.CachedTickEffects = tickEffects;
                    active.Caster = caster;
                }

                // Wire surface for a not-yet-built client hotbar/status-bar — every buff apply, not just a
                // ticking one, so a plain stat buff is visible too. Broadcast nearby (not owner-only) —
                // mirrors AttackSwingStarted/CastStarted, so everyone watching a fight sees status effects
                // land on anyone, not just their own.
                var appliedAt = WallClock.NowMs();
                var expiresAt = appliedAt + (long)(active.RemainingDurationSeconds * 1000);
                _events.Publish(new BuffApplied(unit, buffEffect.BuffId, active.CurrentStacks, appliedAt, expiresAt, definition.StatusEffect, active.Power));

                var onApply = definition.Triggers.Find(t => t.Type == BattleTriggerType.OnApply);
                if (onApply != null)
                {
                    var onApplyEffects = onApply.Effects.ConvertAll(e => e.Clone());
                    var casterWrapper = new CombatController.EquipmentAdjustedTarget(caster.Battle, LiveStats(caster));
                    var targetWrapper = new CombatController.EquipmentAdjustedTarget(target.Battle, LiveStats(target));
                    EffectsSolver.SolveEffects(onApplyEffects, casterWrapper, targetWrapper, null, _rng);
                    foreach (var e in onApplyEffects) ApplyResolvedEffect(caster, target, e, aimPoint);
                }

                // Movement side effect — see this class's own doc comment. Fear needs a live position to
                // flee away from; caster is always live here (a skill cast or a landed hit), unlike
                // PoiSpawnerController's pack-morale flee, which has no live attacker left to ask and uses
                // ApplyFearFromPosition instead.
                if (definition.StatusEffect == StatusEffectKind.Root) _movement.InterruptMovement(unit);
                else if (definition.StatusEffect == StatusEffectKind.Fear) _movement.StartFleeFrom(unit, caster.Position);
            }

            if (!NearlyEqual(MovementController.EffectiveSpeed(unit), speedBefore)) _movement.RecalculateSpeed(unit);
        }

        foreach (var sub in effect.SubEffects) ApplyResolvedEffect(caster, target, sub, aimPoint);
    }

    /// <summary>
    /// Applies one already-resolved tick effect — same <see cref="DamageEffect"/> dispatch
    /// <see cref="ApplyResolvedEffect"/> uses, except there's no live caster/target PAIR to route
    /// <c>Effect.Target</c> through the way a skill cast has: a tick fires directly against ITS OWN buff
    /// holder, unconditionally. Every OnTick effect authored so far targets "Self", which already means
    /// "the unit this trigger fires on" (the holder), not literally "whoever cast the buff" — so
    /// <paramref name="holder"/> is used unconditionally rather than branching on <c>effect.Target</c>.
    /// <paramref name="caster"/> (from <see cref="ActiveBuff.Caster"/>) is used only for damage
    /// ATTRIBUTION — who gets credit/aggro and who the "CombatHit" packet names as attacker — not for
    /// anything mechanical; it may legitimately be null (or no longer live) if the original caster has
    /// since disconnected/died. A Heal (or any future non-Damage tick effect type) still gets applied via
    /// <c>ApplyEffectSingle</c> even though only Damage gets the extra event-routing, and deliberately
    /// skips the Buff-specific richness (BuffApplied publish/OnApply/StatusEffect dispatch)
    /// <see cref="ApplyResolvedEffect"/> gives a Buff — nothing authored today produces a buff from a tick,
    /// so that richness has never been needed here.
    /// </summary>
    public void ApplyTickEffect(IActor holder, IActor? caster, Effect effect)
    {
        if (effect is DamageEffect)
        {
            // The original caster may have disconnected/died since the buff was applied — attribute the
            // tick's damage/aggro to it only while it's still live, same "Attacker may be null" tolerance
            // ActorDamaged already documents elsewhere.
            var attacker = caster is { Destroyed: false } ? caster : null;
            ApplyDamageAndReport(holder, attacker, effect);
        }
        else
        {
            holder.Battle.ApplyEffectSingle(effect, 1f, _battleContext);
        }

        foreach (var sub in effect.SubEffects) ApplyTickEffect(holder, caster, sub);
    }

    private void ApplyDamageAndReport(IActor unit, IActor? attacker, Effect effect)
    {
        var hpBefore = unit.Battle.CurrentHp;
        unit.Battle.ApplyEffectSingle(effect, 1f, _battleContext);
        var delta = (int)(hpBefore - unit.Battle.CurrentHp);
        if (delta > 0)
        {
            var onDamaged = unit is NpcActor npc ? (Action<IActor, int>)npc.Behavior.NotifyDamaged : null;
            CombatController.ReportDamage(_events, unit, attacker, delta, onDamaged);
        }
    }

    /// <summary>
    /// Applies <paramref name="buffId"/> for <paramref name="durationMs"/>, sourced from a live
    /// <paramref name="source"/> actor — the numeric-duration fast path <see cref="NpcStats.InflictsRootMs"/>/
    /// <see cref="NpcStats.InflictsFearMs"/> (regular-attack on-hit) uses, routed through
    /// <see cref="ApplyResolvedEffect"/> so it gets the matching movement side effect automatically instead
    /// of calling <see cref="MovementController"/> directly. A skill wanting the same shared "root"/"fear"
    /// engine buff (e.g. frost_nova/bog_snare) authors a plain <c>BuffEffect</c> referencing that buff id
    /// directly in its own <c>skills.json</c> trigger tree instead of going through this method — this is
    /// only for the non-skill (regular-attack) on-hit path, which has no effect tree of its own to author
    /// into. A future skill wanting its OWN uniquely-named aura instead of the shared default can still
    /// author one via <c>required_buffs</c> (<see cref="BattleSystemDeserializer.ParseBuff"/> understands
    /// <c>status_effect</c>).
    /// <paramref name="power"/> defaults to 1 (every Root/Fear caller — boolean-style, magnitude irrelevant);
    /// <see cref="HazardController"/>'s zone-based Slow is the one caller that overrides it, to the current
    /// most-restrictive-zone magnitude. <paramref name="source"/> and <paramref name="target"/> may be the
    /// same actor (a self-sourced buff like Slow, which has no caster-dependent movement dispatch to lose by it).
    /// </summary>
    public void ApplyBuffByDuration(IActor target, IActor source, string buffId, long durationMs, float power = 1f)
    {
        var effect = new BuffEffect
        {
            Type = EffectType.Buff,
            BuffId = buffId,
            Target = EffectTarget.Other,
            Duration = new StatValue(durationMs / 1000f),
            Power = new StatValue(power),
        };
        ApplyResolvedEffect(source, target, effect);
    }

    /// <summary>
    /// Fully removes <paramref name="buffId"/> from <paramref name="target"/> (every stack, regardless of
    /// <see cref="Buff.IsUnique"/>) — <see cref="HazardController"/>'s own "last zone exited" cleanup (e.g.
    /// <c>hazard_slow</c>). Publishes <see cref="BuffExpired"/> if the buff was actually active (a no-op
    /// removal — the id was never active — publishes nothing, same as <see cref="BuffTickController"/>'s
    /// own before/after diff): previously this silently mutated <see cref="IActor.Battle"/>'s engine state
    /// with no wire packet at all, so a client that had shown the buff's status chip/label (e.g. "Slowed")
    /// never learned it was gone and kept displaying it until some unrelated re-render happened to clear
    /// it. Also recalculates <paramref name="target"/>'s in-flight movement if this removal changed its
    /// effective speed — see <see cref="MovementController.RecalculateSpeed"/>'s own doc comment.
    /// </summary>
    public void RemoveBuff(IActor target, string buffId)
    {
        var wasActive = target.Battle.ActiveBuffs.ContainsKey(buffId);
        var speedBefore = MovementController.EffectiveSpeed(target);

        target.Battle.ApplyEffectSingle(new RemoveBuffEffect { BuffId = buffId, StacksToRemove = new StatValue(999) }, 1f, _battleContext);

        if (wasActive && !target.Battle.ActiveBuffs.ContainsKey(buffId))
            _events.Publish(new BuffExpired(target, buffId));
        if (!NearlyEqual(MovementController.EffectiveSpeed(target), speedBefore)) _movement.RecalculateSpeed(target);
    }

    /// <summary>
    /// Removes every active buff/debuff from <paramref name="target"/> (each via <see cref="RemoveBuff"/>, so each one
    /// publishes <see cref="BuffExpired"/> and a Root/Slow removal recalculates in-flight movement) — death's clean slate:
    /// <see cref="PlayerController.HandleDeath"/> and <see cref="NpcController"/>'s death handling call it so a Root, Fear,
    /// Slow or damage-over-time never carries into the next life.
    /// </summary>
    public void ClearAllBuffs(IActor target)
    {
        foreach (var buffId in new List<string>(target.Battle.ActiveBuffs.Keys)) RemoveBuff(target, buffId);
    }

    /// <summary>
    /// Fear's twin for a source with no live actor left to ask — <see cref="PoiSpawnerController"/>'s pack
    /// morale break flees <see cref="Pack.LastAttackerPosition"/>, a remembered point, since the kill that
    /// tipped the pack's morale threshold may be several deaths and several minutes behind whoever's alive
    /// now to flee. Duplicates <see cref="ApplyResolvedEffect"/>'s buff-apply/publish shape in miniature
    /// rather than routing through it, since the "fear" engine buff has no Triggers (see
    /// <see cref="BattleContext"/>'s own constructor) — nothing here would ever exercise the OnApply/OnTick
    /// machinery <see cref="ApplyResolvedEffect"/> otherwise carries, so paying for a fake caster just to
    /// reach that method would buy nothing.
    /// </summary>
    public void ApplyFearFromPosition(IActor target, Position source, long durationMs)
    {
        target.Battle.ApplyEffectSingle(
            new BuffEffect { BuffId = "fear", Target = EffectTarget.Other, Duration = new StatValue(durationMs / 1000f), Power = new StatValue(1) },
            1f, _battleContext);

        var appliedAt = WallClock.NowMs();
        _events.Publish(new BuffApplied(target, "fear", 1, appliedAt, appliedAt + durationMs, StatusEffectKind.Fear));

        _movement.StartFleeFrom(target, source);
    }

    /// <summary>
    /// Live stats for one effect-resolution call: <see cref="CombatController.ResolveEffectiveStats"/>'s
    /// equipment mapping (AttackDamage/Armor/AbilityPower baseline) PLUS this actor's own buff-derived
    /// <c>Battle.Stats</c> (e.g. a self-buff's AttackDamage bonus) — so a self-buff meaningfully powers up
    /// this and later skill casts, unlike <see cref="CombatController.ResolveDamage"/>'s own equipment-only
    /// usage of that same struct (regular attacks never gained a reason to read buff stats, so that path
    /// is left exactly as it was). Armor/MagicResist granted by a buff are folded into these Stats too but
    /// currently have no mechanical effect on incoming damage — the ported BattleSystem engine itself never
    /// subtracts Armor/MagicResist automatically (see <see cref="EffectsSolver.ResolveStatValue"/>, which
    /// only ever reads AttackDamage/AbilityPower).
    /// </summary>
    public static Stats LiveStats(IActor actor) => CombatController.ResolveEffectiveStats(actor) + actor.Battle.Stats;

    /// <summary>Epsilon-tolerant equality for the speed-changed-or-not checks above — plain <c>!=</c> on a <c>double</c> derived from several multiplications/additions is too fragile to trust for "did this actually change".</summary>
    private static bool NearlyEqual(double a, double b) => Math.Abs(a - b) < 0.0001;
}
