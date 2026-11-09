/// <summary>
/// Gameplay-owned policy for wiring up an NPC's AI: builds its <see cref="NpcBehaviorContext"/> and
/// picks/reassigns its root <see cref="INpcBehavior"/> — a civilian with a job (and somewhere to work)
/// gets <see cref="CivilianRoutineBehavior"/>; anything else that can wander (a jobless civilian), or any
/// <see cref="NpcKind.Monster"/> at all (even one that neither wanders nor auto-aggroes — see
/// <see cref="WanderBehavior"/>'s own doc comment on why it's still the right root for one of those), gets
/// <see cref="WanderBehavior"/>; otherwise (Merchant, or a jobless Civilian that also can't
/// wander) it idles with no root behavior at all, as does a <see cref="NpcParams.Harmless"/> monster. Also reacts to <see cref="ActorRespawned"/>
/// on its own (any actor teleporting/resetting — player death, NPC respawn — invalidates whatever position
/// an attacker last saw it at, so any NPC still targeting it drops the fight) rather than exposing that as
/// a method other controllers have to remember to call; <see cref="PlayerController"/> already publishes
/// that event for its own reasons and doesn't need to know this class exists. Deliberately separate from
/// <see cref="NpcController"/>, which owns NPC entity lifecycle (spawn/despawn/respawn/loot) — this class
/// has no reference to it, so AI wiring and lifecycle policy can change independently. Fully synchronous,
/// same as every other Gameplay controller.
/// </summary>
public class NpcBehaviorController
{
    private readonly EntityRegistry _entities;
    private readonly TickScheduler _scheduler;
    private readonly TickClock _clock;
    private readonly CombatController _combat;
    private readonly MovementController _movement;
    private readonly InteractMovementController _interact;
    private readonly SpatialGridController _grid;
    private readonly CombatConfig _combatConfig;
    private readonly ResourceNodeController _resources;
    private readonly LootController _loot;
    private readonly MerchantController _merchant;
    private readonly SkillsController _skills;
    private readonly AggroController _aggro;

    public NpcBehaviorController(EntityRegistry entities, TickScheduler scheduler, TickClock clock, CombatController combat,
        MovementController movement, InteractMovementController interact, SpatialGridController grid, CombatConfig combatConfig,
        ResourceNodeController resources, LootController loot, MerchantController merchant, GameEventBus events, SkillsController skills,
        AggroController aggro)
    {
        _entities = entities;
        _scheduler = scheduler;
        _clock = clock;
        _combat = combat;
        _movement = movement;
        _interact = interact;
        _grid = grid;
        _combatConfig = combatConfig;
        _resources = resources;
        _loot = loot;
        _merchant = merchant;
        _skills = skills;
        _aggro = aggro;

        events.Subscribe<ActorRespawned>(OnActorRespawned);
    }

    /// <summary>Any actor teleporting/resetting (player death respawn, NPC timed respawn) invalidates whatever position an attacker last saw it at — drop the fight. See <see cref="ForgetTarget"/>. A player's own instant-respawn-on-death (see <see cref="PlayerController.HandleDeath"/>) publishes this immediately, so it also covers "a monster just killed a player" — an NPC's own death does NOT respawn promptly, so <see cref="NpcController"/> calls <see cref="ForgetTarget"/> directly instead (see that method's own doc comment for why it can't just be another subscriber here).</summary>
    private void OnActorRespawned(ActorRespawned e) => ForgetTarget(e.Actor);

    /// <summary>First-time wiring for a freshly-created NPC: builds its <see cref="NpcBehaviorContext"/> and assigns its initial root behavior. Call once per <see cref="NpcActor"/>, right after <see cref="EntityRegistry.AddNpc"/>.</summary>
    public void Bind(NpcActor npc)
    {
        npc.BehaviorCtx = new NpcBehaviorContext(npc, _entities, _scheduler, _clock, _combat, _movement, _interact, _grid, _combatConfig, _resources, _loot, _merchant, _skills, _aggro);
        AssignInitialBehavior(npc);
    }

    /// <summary>(Re)picks the NPC's root behavior using its already-bound context. Called by <see cref="Bind"/> for a fresh spawn, and directly by <see cref="NpcController"/> on respawn.</summary>
    public void AssignInitialBehavior(NpcActor npc)
    {
        var template = npc.Template;
        if (template.Params.Harmless)
            return; // stands where it spawned: no wandering, no aggro scan, and with nothing on the behavior stack a hit has nobody to answer it
        if (template.Params.Kind == NpcKind.Guard)
            npc.Behavior.SetBehavior(new GuardBehavior(), npc.BehaviorCtx);
        else if (template.Params.Kind == NpcKind.Civilian && template.Params.Job != null && npc.HomePos != null && npc.WorkPos != null)
            npc.Behavior.SetBehavior(new CivilianRoutineBehavior(), npc.BehaviorCtx);
        // A Monster always gets a root behavior, even with CanWander/CanAggro both false (e.g. Keltir —
        // "rarely attacks first unless provoked": no aggro-scan, no patrol, but WanderBehavior.OnDamaged
        // still needs to be reachable so it can hand off to AttackBehavior when actually hit; with no root
        // behavior at all, NpcBehaviorStack.NotifyDamaged had nothing to call and the NPC never fought
        // back even when attacked). WanderBehavior itself is harmless at WanderRadius:0 — Step() computes
        // a zero-radius destination (its own spawn point), so an unauthored-wander monster just idles in
        // place instead of patrolling, exactly as before this fix — only OnDamaged reachability changes.
        else if (template.Params.CanWander || template.Params.Kind == NpcKind.Monster)
            npc.Behavior.SetBehavior(new WanderBehavior(), npc.BehaviorCtx);
    }

    /// <summary>
    /// Makes any NPC currently attacking <paramref name="target"/> drop it — resumes whatever delegated to
    /// the attack (wandering, or a civilian's job) via <see cref="NpcBehaviorStack.ForgetTargetIfMatches"/>,
    /// or idles if there was nothing to resume. Driven by the <see cref="ActorRespawned"/> subscription
    /// above for the "target respawned" case; public so <see cref="NpcController.HandleDeath"/> can also
    /// call it directly for "target died" (an NPC's own death has no equivalent prompt respawn event to
    /// subscribe to instead) — and it MUST be a direct call, not another event subscription: this class is
    /// constructed before <see cref="NpcController"/> (a constructor dependency of it), so its own
    /// subscriptions would always fire first, popping the attacker's <see cref="AttackBehavior"/> (and
    /// resuming whatever it delegated from, e.g. <see cref="HuntJobBehavior"/> finishing its shift) BEFORE
    /// <see cref="NpcController.HandleDeath"/> even credits the kill's loot to it — losing the loot
    /// outright, since <see cref="NpcBehaviorStack.NotifyLoot"/> only reaches whoever's still on the stack
    /// at the time it broadcasts. Calling this directly, in the right order (after loot is credited),
    /// avoids depending on subscription-registration order to get that sequencing right.
    /// </summary>
    public void ForgetTarget(IActor target)
    {
        foreach (var n in _entities.Npcs)
        {
            if (n.Destroyed) continue;
            n.Behavior.ForgetTargetIfMatches(target, n.BehaviorCtx);
        }
    }
}
