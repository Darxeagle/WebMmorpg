using System.Threading.Tasks;
using Xunit;

public class CombatServiceTests
{
    [Fact]
    public async Task ApplyDamage_NonLethal_ReducesHpWithoutRespawn()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        await bundle.Movement.HandleMoveRequestAsync(1, new Position(400, 300, 0));

        var result = await bundle.Combat.ApplyDamageAsync(attackerId: 2, characterId: 1, damage: 30);

        Assert.NotNull(result);
        Assert.Equal(70, result.Value.hpAfter);
        Assert.False(result.Value.isDead);
        Assert.Equal(70, bundle.Combat.GetHp(1));
    }

    [Fact]
    public async Task ApplyDamage_Lethal_RespawnsAtDefaultSpawnWithFullHp()
    {
        using var bundle = TestServices.Build(movementSpeed: 1_000_000);
        await bundle.Characters.AttachOrCreateAsync(1);

        // move the player away from the default spawn point first, so a post-death
        // teleport back to it is actually observable
        await bundle.Movement.HandleMoveRequestAsync(1, new Position(900, 900, 0));
        await Task.Delay(200);
        // Fire the tick-scheduled arrival so Movement.IsMoving clears — otherwise Interpolate keeps
        // resolving from the (now stale) pre-death DestPos and ignores the respawn's direct Pos write.
        bundle.Loop.AdvanceTicks(5);
        Assert.Equal(new Position(900, 900, 0), bundle.Movement.GetCurrentPosition(1));

        ActorTeleported teleported = null;
        bundle.Events.Subscribe<ActorTeleported>(e => teleported = e);

        var result = await bundle.Combat.ApplyDamageAsync(attackerId: 2, characterId: 1, damage: 1000);

        Assert.NotNull(result);
        // respawn is instant (no timed death window), so by the time ApplyDamageAsync returns
        // hpAfter already reflects the post-respawn full HP — isDead still reports the hit was lethal
        Assert.Equal(100, result.Value.hpAfter);
        Assert.True(result.Value.isDead);

        // instant respawn: full hp, back at the default spawn point, no longer dead
        Assert.Equal(100, bundle.Combat.GetHp(1));
        Assert.Equal(new Position(400, 300, 0), bundle.Movement.GetCurrentPosition(1));

        // BUGS.md "Player death/NPC respawn teleport isn't broadcast to observers at the old position" (Fixed):
        // GameEventBroadcaster.OnTeleported is what lets observers at the OLD position see the character
        // despawn, and observers at the NEW position see it arrive — confirm HandleDeath actually publishes
        // the event carrying both positions, not just resetting Pos/Hp silently.
        Assert.NotNull(teleported);
        Assert.Equal(new Position(900, 900, 0), teleported.OldPos);
        Assert.Equal(new Position(400, 300, 0), teleported.NewPos);
    }

    [Fact]
    public async Task ApplyDamage_UnknownCharacter_ReturnsNull()
    {
        using var bundle = TestServices.Build();
        var result = await bundle.Combat.ApplyDamageAsync(attackerId: 2, characterId: 999, damage: 10);
        Assert.Null(result);
    }

    // Fixed 80 damage/hit (vs. the default 5-15 range) so one hit deterministically drops a 100-HP
    // target, same rationale CivilianNpcTests documents for its own fixed-damage tests.
    private static readonly CombatConfig FixedHighDamage = new() { MinDamage = 80, MaxDamage = 80 };

    /// <summary>Monster-kind NPCs need no <c>force</c> flag — they're attackable by a plain click, same as before this gate existed.</summary>
    [Fact]
    public async Task HandleAttackStartAsync_MonsterIsAlwaysAttackable_NoForceNeeded()
    {
        using var bundle = TestServices.Build(combatConfig: FixedHighDamage);
        await bundle.Characters.AttachOrCreateAsync(1);
        var monster = bundle.Npcs.Spawn(new NpcTemplate(TemplateId: 401, Name: "TestMonster", Stats: new Stats { Health = 100, AttackDamage = 0 }), PlayerController.DefaultSpawnPos);

        await bundle.Combat.HandleAttackStartAsync(1, monster.Id);
        for (var i = 0; i < 60 && monster.Health.Hp == monster.Template.Stats.Health; i++)
            bundle.Loop.AdvanceTicks(1);
        Assert.True(monster.Health.Hp < monster.Template.Stats.Health);
    }

    /// <summary>A working Civilian (has a job — Hunter/Woodcutter/Miner/Blacksmith) is peaceful by default; a plain AttackStart is silently ignored, but the client's Ctrl+attack override (<c>force: true</c>) still reaches it.</summary>
    [Fact]
    public async Task HandleAttackStartAsync_WorkingCivilian_IgnoredWithoutForce_AttackableWithIt()
    {
        using var bundle = TestServices.Build(combatConfig: FixedHighDamage);
        await bundle.Characters.AttachOrCreateAsync(1);
        var worker = bundle.Npcs.Spawn(new NpcTemplate(TemplateId: 402, Name: "TestWorker", Params: new NpcParams(Kind: NpcKind.Civilian, Job: new JobParams(Type: JobType.Hunter)), Stats: new Stats { Health = 100, AttackDamage = 0 }), PlayerController.DefaultSpawnPos);

        await bundle.Combat.HandleAttackStartAsync(1, worker.Id); // no force
        bundle.Loop.AdvanceTicks(60);
        Assert.Equal(100, worker.Health.Hp); // untouched — the swing never started

        await bundle.Combat.HandleAttackStartAsync(1, worker.Id, force: true);
        for (var i = 0; i < 60 && worker.Health.Hp == 100; i++)
            bundle.Loop.AdvanceTicks(1);
        Assert.True(worker.Health.Hp < 100);
    }

    /// <summary>A jobless Civilian (quest-giver) has no combat behavior of its own and is never attackable, even with <c>force: true</c> — killing a quest-giver specifically risks stranding whatever quest chain depends on talking to them again. Merchant is the one exception (see the dedicated test below): it has no combat behavior either, but isn't quest-load-bearing the way a quest-giver is, so it IS force-attackable.</summary>
    [Theory]
    [InlineData(NpcKind.Civilian)]
    public async Task HandleAttackStartAsync_NonCombatFriendlyKinds_NeverAttackable_EvenWithForce(NpcKind kind)
    {
        using var bundle = TestServices.Build(combatConfig: FixedHighDamage);
        await bundle.Characters.AttachOrCreateAsync(1);
        var npc = bundle.Npcs.Spawn(new NpcTemplate(TemplateId: 403, Name: "TestFriendly", Params: new NpcParams(Kind: kind), Stats: new Stats { Health = 100, AttackDamage = 0 }), PlayerController.DefaultSpawnPos);

        await bundle.Combat.HandleAttackStartAsync(1, npc.Id, force: true);
        bundle.Loop.AdvanceTicks(60);
        Assert.Equal(100, npc.Health.Hp);
    }

    /// <summary>Unlike a jobless Civilian quest-giver, a Merchant is never load-bearing for a quest chain — force-attacking one is always allowed, not gated on a Job the way a working Civilian is (see CombatService.IsAttackable's own doc comment).</summary>
    [Fact]
    public async Task HandleAttackStartAsync_Merchant_IgnoredWithoutForce_AttackableWithIt()
    {
        using var bundle = TestServices.Build(combatConfig: FixedHighDamage);
        await bundle.Characters.AttachOrCreateAsync(1);
        var merchant = bundle.Npcs.Spawn(new NpcTemplate(TemplateId: 404, Name: "TestMerchant", Params: new NpcParams(Kind: NpcKind.Merchant), Stats: new Stats { Health = 100, AttackDamage = 0 }), PlayerController.DefaultSpawnPos);

        await bundle.Combat.HandleAttackStartAsync(1, merchant.Id); // no force
        bundle.Loop.AdvanceTicks(60);
        Assert.Equal(100, merchant.Health.Hp); // untouched — the swing never started

        await bundle.Combat.HandleAttackStartAsync(1, merchant.Id, force: true);
        for (var i = 0; i < 60 && merchant.Health.Hp == 100; i++)
            bundle.Loop.AdvanceTicks(1);
        Assert.True(merchant.Health.Hp < 100);
    }
}
