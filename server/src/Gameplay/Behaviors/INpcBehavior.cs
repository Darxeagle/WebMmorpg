using System.Collections.Generic;

/// <summary>
/// An NPC's currently-active behavior — whichever one is on top of <see cref="NpcBehaviorStack"/>'s
/// stack drives the actor (movement, attacks) and is the only one that reacts to <see cref="OnDamaged"/>.
/// A behavior can temporarily hand control to a nested child via <see cref="NpcBehaviorContext.Delegate"/>:
/// it is <see cref="Exit"/>ed (stops driving, cancels its own scheduled work) but stays on the stack,
/// waiting, and is re-<see cref="Enter"/>ed once the child calls <see cref="NpcBehaviorContext.Return"/> to
/// hand control back — e.g. <see cref="WanderBehavior"/> delegates to <see cref="AttackBehavior"/> on aggro
/// and resumes wandering once the fight ends. A behavior can instead fully replace the whole stack via
/// <see cref="NpcBehaviorContext.SetBehavior"/> (spawn, respawn, death) — everything currently on the stack
/// is <see cref="Exit"/>ed for good, with nothing left to resume.
/// </summary>
public interface INpcBehavior
{
    /// <summary>Called when this behavior gains control of the actor — for the first time, or resumed after a delegated child returned. Start/restart whatever scheduled work it needs here.</summary>
    void Enter(NpcBehaviorContext ctx);

    /// <summary>Called when this behavior stops driving the actor — paused because it delegated to a child, or stopped for good (replaced at the root, or the NPC died). Cancel any pending scheduled work here; safe to be re-Entered afterward.</summary>
    void Exit();

    /// <summary>Called when the NPC takes damage, even if the attacker wasn't otherwise noticed (e.g. hit from outside aggro range). Only ever called on the current top-of-stack behavior.</summary>
    void OnDamaged(IActor attacker, int damage);

    /// <summary>Whether this behavior is currently targeting/engaged with the given actor.</summary>
    bool IsTargeting(IActor actor);

    /// <summary>Called when this NPC is directly credited with loot it earned itself (its own kill) — see <see cref="LootController.SpawnDrop"/>/<see cref="NpcBehaviorStack.NotifyLoot"/>. Default no-op; only a behavior that actually carries loot (<see cref="HuntJobBehavior"/>) overrides it.</summary>
    void OnLootReceived(int templateId, int count) { }
}

/// <summary>
/// Everything an <see cref="INpcBehavior"/> needs to act and to hand off control to another behavior.
/// Built once per NPC by the DI-singleton <see cref="NpcBehaviorController"/> — deliberately doesn't hold
/// a reference back to it (or to <see cref="NpcController"/>), so behaviors can't reach back into
/// spawn/despawn policy; they only ever act through the mechanics controllers below.
/// </summary>
public class NpcBehaviorContext
{
    public NpcActor Npc { get; }
    public EntityRegistry Actors { get; }
    public TickScheduler Scheduler { get; }
    public TickClock Clock { get; }
    public CombatController Combat { get; }
    public MovementController Movement { get; }
    /// <summary>The same generic approach-then-channel mechanism a player's gathering goes through (<see cref="GatherController"/>) — <see cref="WoodcutJobBehavior"/>/<see cref="MineJobBehavior"/> use it too, rather than each running its own bespoke Chop/FinishChop-style scheduling.</summary>
    public InteractMovementController Interact { get; }
    public SpatialGridController Grid { get; }
    public CombatConfig CombatConfig { get; }
    public ResourceNodeController Resources { get; }
    public LootController Loot { get; }
    public MerchantController Merchant { get; }
    /// <summary>
    /// The same skill-cast lifecycle a player's own hotbar drives — <see cref="AttackBehavior"/> uses this
    /// both for the NPC's plain auto-attack loop (<c>CastShape.AutoAttack</c>) and to attempt its assigned
    /// <see cref="NpcParams.SkillTemplateId"/> periodically while fighting (see that class's own doc comment).
    /// </summary>
    public SkillsController Skills { get; }
    /// <summary>Shared scan/alert mechanics — see <see cref="AggroController"/>'s own doc comment.</summary>
    public AggroController Aggro { get; }

    public NpcBehaviorContext(NpcActor npc, EntityRegistry actors, TickScheduler scheduler, TickClock clock,
        CombatController combat, MovementController movement, InteractMovementController interact, SpatialGridController grid,
        CombatConfig combatConfig, ResourceNodeController resources, LootController loot, MerchantController merchant, SkillsController skills,
        AggroController aggro)
    {
        Npc = npc;
        Actors = actors;
        Scheduler = scheduler;
        Clock = clock;
        Combat = combat;
        Movement = movement;
        Interact = interact;
        Grid = grid;
        CombatConfig = combatConfig;
        Resources = resources;
        Loot = loot;
        Merchant = merchant;
        Skills = skills;
        Aggro = aggro;
    }

    /// <summary>Full reset: replaces the whole stack with a single new root behavior. See <see cref="NpcBehaviorStack.SetBehavior"/>.</summary>
    public void SetBehavior(INpcBehavior next) => Npc.Behavior.SetBehavior(next, this);

    /// <summary>Hands control to a nested child behavior, pausing this one until it returns. See <see cref="NpcBehaviorStack.Delegate"/>.</summary>
    public void Delegate(INpcBehavior child) => Npc.Behavior.Delegate(child, this);

    /// <summary>This behavior is done; pop it and resume whoever delegated to it. See <see cref="NpcBehaviorStack.Return"/>.</summary>
    public void Return() => Npc.Behavior.Return(this);
}

/// <summary>
/// Owns one NPC's runtime behavior stack. Only the top of the stack is ever "active" (driving the actor,
/// receiving <see cref="OnDamaged"/>) — everything beneath it is a paused delegator waiting for
/// <see cref="Return"/> to hand control back. Purely a per-actor runtime slot (like <see cref="MovementState"/>/
/// <see cref="HealthState"/>) — deciding *which* behavior an NPC gets is <see cref="NpcBehaviorController"/>'s
/// job, not this class's. See <see cref="INpcBehavior"/> for the full contract.
/// </summary>
public class NpcBehaviorStack
{
    private readonly Stack<INpcBehavior> _stack = new();

    private INpcBehavior Current => _stack.Count > 0 ? _stack.Peek() : null;

    /// <summary>True while the top-of-stack behavior is already <see cref="AttackBehavior"/> — lets <see cref="PoiSpawnerController"/>'s pack-alert logic skip an NPC that's already mid-fight rather than <see cref="Delegate"/>ing a second, redundant <see cref="AttackBehavior"/> on top of it (which would strand the first one paused on the stack forever, since nothing would ever <see cref="Return"/> into it).</summary>
    public bool IsFighting => Current is AttackBehavior;

    /// <summary>Whether the top-of-stack behavior is currently targeting/engaged with <paramref name="actor"/> — a public passthrough to <see cref="INpcBehavior.IsTargeting"/>, the same query <see cref="ForgetTargetIfMatches"/> already uses internally.</summary>
    public bool IsTargeting(IActor actor) => Current != null && Current.IsTargeting(actor);

    /// <summary>Full reset: exits everything currently on the stack (root and any paused delegators) for good, then starts a single new root behavior. <paramref name="next"/> may be null (leaves the NPC idle).</summary>
    public void SetBehavior(INpcBehavior next, NpcBehaviorContext ctx)
    {
        while (_stack.Count > 0) _stack.Pop().Exit();
        if (next == null) return;
        _stack.Push(next);
        next.Enter(ctx);
    }

    /// <summary>The current top-of-stack behavior hands control to <paramref name="child"/>: it is <see cref="INpcBehavior.Exit"/>ed (stops driving, cancels its own scheduled work) but stays on the stack, waiting for <see cref="Return"/>.</summary>
    public void Delegate(INpcBehavior child, NpcBehaviorContext ctx)
    {
        Current?.Exit();
        _stack.Push(child);
        child.Enter(ctx);
    }

    /// <summary>The current top-of-stack behavior is done: pop and exit it for good, then resume whoever delegated to it (if anyone) by re-entering it. No-op if the stack is already empty.</summary>
    public void Return(NpcBehaviorContext ctx)
    {
        if (_stack.Count == 0) return;
        _stack.Pop().Exit();
        Current?.Enter(ctx);
    }

    public void NotifyDamaged(IActor attacker, int damage) => Current?.OnDamaged(attacker, damage);

    /// <summary>
    /// Credits loot this NPC just earned itself (see <see cref="INpcBehavior.OnLootReceived"/>) — broadcast
    /// to the whole stack, not just <see cref="Current"/>: the kill happens while <see cref="AttackBehavior"/>
    /// is on top (delegated to by whoever started the fight, e.g. <see cref="HuntJobBehavior"/>), and it's
    /// that paused delegator underneath — not the fighting child — that actually carries loot. Harmless for
    /// every behavior that doesn't override it (the interface's default no-op).
    /// </summary>
    public void NotifyLoot(int templateId, int count)
    {
        foreach (var behavior in _stack)
            behavior.OnLootReceived(templateId, count);
    }

    /// <summary>Called on death: stop the whole stack, with nothing to replace it until respawn.</summary>
    public void Stop()
    {
        while (_stack.Count > 0) _stack.Pop().Exit();
    }

    /// <summary>If the current behavior is targeting <paramref name="target"/> (e.g. the target just died/disconnected), hands control back to whoever delegated to it — see <see cref="Return"/>.</summary>
    public void ForgetTargetIfMatches(IActor target, NpcBehaviorContext ctx)
    {
        if (Current != null && Current.IsTargeting(target))
            Return(ctx);
    }
}
