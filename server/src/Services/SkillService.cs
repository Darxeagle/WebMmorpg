using System.Threading.Tasks;

/// <summary>
/// Thin network-facing wrapper around skill casting for a connection — resolves the caster via
/// <see cref="EntityRegistry"/>, enqueues onto <see cref="GameLoop"/>, and calls <see cref="SkillsController"/>,
/// same one-way/fire-and-forget shape as <see cref="CombatService.HandleAttackStartAsync"/>/<see cref="CombatService.CancelAttack"/>:
/// the client finds out what happened via the usual <see cref="GameEventBus"/> broadcast
/// (<c>CastStarted</c>/<c>CastInterrupted</c>/<c>CombatHit</c>/<c>ManaUpdate</c>), not a synchronous reply.
/// </summary>
public class SkillService
{
    private readonly SkillsController _skills;
    private readonly EntityRegistry _entities;
    private readonly GameLoop _loop;

    public SkillService(SkillsController skills, EntityRegistry entities, GameLoop loop)
    {
        _skills = skills;
        _entities = entities;
        _loop = loop;
    }

    /// <summary>
    /// Starts (or retargets) a cast for this caster. No-op if the caster isn't currently live — see
    /// <see cref="SkillsController.StartCast"/> for every other validation (skill exists, target/ground-point
    /// shape, cooldown). <paramref name="force"/> is the skill-cast twin of
    /// <see cref="CombatService.HandleAttackStartAsync"/>'s own <c>force</c> — the client's Ctrl+click
    /// override, threaded straight through to <see cref="SkillsController.StartCast"/> unchanged; see that
    /// method's own doc comment for what it actually gates (PvP legality against a player target).
    /// </summary>
    public Task HandleCastStartAsync(int casterId, int templateId, int? targetId, Position groundPos, bool force = false)
    {
        _loop.Enqueue(() =>
        {
            var caster = _entities.GetActor(casterId);
            if (caster != null) _skills.StartCast(caster, templateId, targetId, groundPos, force);
        });
        return Task.CompletedTask;
    }

    /// <summary>Cancels this caster's active cast, if any. Idempotent — also a no-op if the caster isn't currently live.</summary>
    public void CancelCast(int casterId)
    {
        _loop.Enqueue(() =>
        {
            var caster = _entities.GetActor(casterId);
            if (caster != null) _skills.Cancel(caster);
        });
    }
}
