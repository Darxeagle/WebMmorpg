using System.Threading.Tasks;

/// <summary>
/// Thin network-facing wrapper around everything combat-related for a connection: starting/cancelling
/// an attack intent against <see cref="SkillsController"/> — regular attacks are a real skill cast now
/// (<c>CastShape.AutoAttack</c>, <c>auto_attack_melee</c>/<c>auto_attack_ranged</c> — see that enum
/// member's own doc comment), so this class no longer owns any combat state of its own, just resolves
/// which of the two auto-attack skills to cast — and querying HP against <see cref="CombatController"/>.
/// PvP (player-vs-player) targets are allowed, gated by <see cref="IsAttackable(PlayerActor, bool)"/> — a
/// force attack, or a target that's already Flagged/PK (see <see cref="FlagState"/>), same idea as the
/// force-attackable-Civilian case just below. There is still no duel system — landing an allowed hit is
/// what actually (re)Flags the attacker and, on a kill, decides the PK transition; see
/// <see cref="FlagController"/> for that reactive half, which this class deliberately knows nothing about
/// (it only decides whether the swing may START, the same narrow job it already had for NPC targets).
///
/// <see cref="HandleAttackStartAsync"/>/<see cref="CancelAttack"/> are one-way: they enqueue onto
/// <see cref="GameLoop"/> and return immediately — the client finds out what happened via the usual
/// <see cref="GameEventBus"/> broadcast (<c>CastStarted</c>/<c>CombatHit</c>/<c>CastInterrupted</c>),
/// not a synchronous reply. <see cref="GetHp"/> is a plain <see cref="EntityRegistry"/> read and stays direct.
/// </summary>
public class CombatService
{
    private readonly EntityRegistry _entitys;
    private readonly CombatController _combat;
    private readonly SkillsController _skills;
    private readonly GameLoop _loop;

    public CombatService(EntityRegistry entitys, CombatController combat, SkillsController skills, GameLoop loop)
    {
        _entitys = entitys;
        _combat = combat;
        _skills = skills;
        _loop = loop;
    }

    /// <summary>
    /// Starts (or retargets) an attack intent for this attacker. Resolves the attacker's own LIVE attack
    /// profile (equipped weapon for a player, template stats for an NPC — see
    /// <see cref="CombatController.ResolveAttackProfile"/>) to pick which of the two authored auto-attack
    /// skills to cast, then hands off to <see cref="SkillsController.StartCast"/> — the same cast lifecycle
    /// (approach/cast-timer/cooldown/retarget-replaces-existing) every other skill already uses. No-ops if
    /// the attacker or target isn't currently live, self-targeted, or the target isn't attackable — an NPC
    /// target uses <see cref="IsAttackable(NpcTemplate, bool)"/>, a player target uses
    /// <see cref="IsAttackable(PlayerActor, bool)"/> (PvP — see that overload's own doc comment).
    /// </summary>
    public Task HandleAttackStartAsync(int attackerId, int targetId, bool force = false)
    {
        _loop.Enqueue(() =>
        {
            var attacker = _entitys.GetActor(attackerId);
            var target = _entitys.GetActor(targetId);
            if (attacker == null || target == null) return;

            var attackable = target.Type == EntityType.npc
                ? IsAttackable(target.AsNpc().Template, force)
                : target is PlayerActor targetPlayer && attacker.Id != targetPlayer.Id && IsAttackable(targetPlayer, force);

            if (attackable) _skills.StartAutoAttack(attacker, targetId);
        });
        return Task.CompletedTask;
    }

    /// <summary>Delegates to <see cref="NpcParams.AttackableWithForce"/> — see that method's own doc comment for the full rule (Monster always; working Civilian/Merchant only with force; jobless Civilian never). Shared with <see cref="SkillsController.IsValidEnemyTarget"/> so a real skill cast honors the identical rule a basic attack already does, rather than each re-deriving it.</summary>
    private static bool IsAttackable(NpcTemplate template, bool force) => template.Params.AttackableWithForce(force);

    /// <summary>
    /// PvP attackability gate — a player target is fair game if this attack is forced (Ctrl+attack override,
    /// the same client gesture that lets a working Civilian be force-attacked above), OR the target is
    /// already Flagged, OR already PK (see <see cref="FlagState"/> — both statuses mean "anyone may attack
    /// this player without force," PK being the permanent counterpart to a fresh Flag's timed window). Unlike
    /// the NPC overload above, there's no "never attackable" case — every player can always be force-attacked.
    /// Deciding this doesn't itself change anything — landing the resulting hit is what (re)Flags the
    /// attacker and, on a kill, resolves the PK transition (see <see cref="FlagController"/>'s own
    /// <c>ActorDamaged</c> subscription, a separate reactive step this method knows nothing about). Being PK
    /// grants <paramref name="target"/> no special privilege on ITS OWN outgoing attacks — this overload is
    /// only ever evaluated with <paramref name="target"/> as the one being attacked.
    /// </summary>
    private static bool IsAttackable(PlayerActor target, bool force) => target.Flag.AttackableWithForce(force);

    /// <summary>
    /// Cancels this attacker's active auto-attack loop, if that's actually what's currently active (see
    /// <see cref="SkillsController.IsAutoAttacking"/>) — the network layer's "AttackStop" means "stop my
    /// auto-attack," not "cancel whatever cast happens to be running," and since a hotkeyed ability shares
    /// the same one-active-cast slot now, a stale AttackStop arriving after an ability already took over
    /// must leave that ability alone. Idempotent — also a no-op if the attacker isn't currently live.
    /// </summary>
    public void CancelAttack(int attackerId)
    {
        _loop.Enqueue(() =>
        {
            var attacker = _entitys.GetActor(attackerId);
            if (attacker != null && _skills.IsAutoAttacking(attacker)) _skills.Cancel(attacker);
        });
    }

    /// <summary>
    /// Applies damage directly, bypassing the attack-cast cycle. Not called from any network path today
    /// — real damage always resolves through the normal cast lifecycle. Kept as a direct, unqueued call
    /// for tests that want to apply damage without a full attack cycle; enqueuing it would only make its
    /// result silently stale/null in production (the queued action wouldn't have run yet when this
    /// returns) for no corresponding benefit, since nothing today calls it concurrently with the tick thread.
    /// </summary>
    public Task<(int hpAfter, bool isDead)?> ApplyDamageAsync(int attackerId, int characterId, int damage)
    {
        var target = _entitys.GetActor(characterId);
        return Task.FromResult(target != null ? _combat.ApplyDamage(target, _entitys.GetActor(attackerId), damage) : ((int, bool)?)null);
    }

    public int? GetHp(int characterId) => _entitys.GetActor(characterId)?.Health.Hp;
}
