using System;
using System.Threading.Tasks;
using Xunit;

/// <summary>Coverage for the equipment stat system: <see cref="PlayerActor.EquipmentStats"/> (the shared
/// BattleSystem <see cref="Stats"/> struct, summed from every equipped item's <see cref="EquipmentTemplate.Stats"/>)
/// derived from equipped items, and their effect on <see cref="CombatController"/>'s damage roll.</summary>
public class EquipmentStatsTests
{
    private static int SwordId => HearthData.Item("Short Sword").TemplateId;   // +5 AttackDamage
    private static int ArmorId => HearthData.Item("Leather Armor").TemplateId; // +3 Armor
    private static int DaggerId => HearthData.Item("Rusty Dagger").TemplateId; // +2 AttackDamage, +0.3 AttackSpeed

    // A passive punching bag with plenty of health (a real low-level monster could die to the 15-damage hit asserted below).
    private static readonly NpcTemplate Dummy = new(TemplateId: 911, Name: "Dummy", Stats: new Stats { Health = 200, AttackDamage = 0 });

    [Fact]
    public async Task PlayerActor_ComputesBonusesFromEquippedItems()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        await bundle.Inventory.GiveItemAsync(1, templateId: SwordId, count: 1); // Short Sword: +5 AttackDamage
        await bundle.Inventory.GiveItemAsync(1, templateId: ArmorId, count: 1); // Leather Armor: +3 Armor

        var player = bundle.Entities.GetPlayer(1);
        Assert.Equal(0, player.EquipmentStats.AttackDamage);
        Assert.Equal(0, player.EquipmentStats.Armor);

        var sword = bundle.Inventory.GetItems(1)[0];
        var armor = bundle.Inventory.GetItems(1)[1];
        await bundle.Inventory.EquipItemAsync(1, sword.Id);
        await bundle.Inventory.EquipItemAsync(1, armor.Id);

        Assert.Equal(5, player.EquipmentStats.AttackDamage);
        Assert.Equal(3, player.EquipmentStats.Armor);

        await bundle.Inventory.UnequipItemAsync(1, EquipSlot.Weapon);
        Assert.Equal(0, player.EquipmentStats.AttackDamage);
        Assert.Equal(3, player.EquipmentStats.Armor);
    }

    [Fact]
    public async Task AttackBonus_AddsToDamageDealtToNpc()
    {
        using var bundle = TestServices.Build(combatConfig: new CombatConfig { MinDamage = 10, MaxDamage = 10, AttackRange = 1000 });
        await bundle.Characters.AttachOrCreateAsync(1);
        var npc = bundle.Npcs.Spawn(Dummy, new Position(400, 300, 0)); // same spot as player spawn

        await bundle.Inventory.GiveItemAsync(1, templateId: SwordId, count: 1); // Short Sword: +5 attack
        var sword = bundle.Inventory.GetItems(1)[0];
        await bundle.Inventory.EquipItemAsync(1, sword.Id);

        await bundle.Combat.HandleAttackStartAsync(1, npc.Id);
        bundle.Loop.AdvanceTicks(30); // comfortably past the windup regardless of auto_attack_melee's current tuning (33ms/tick)

        Assert.Equal(npc.Template.Stats.Health - 15, npc.Health.Hp); // 10 base + 5 attack bonus
    }

    /// <summary>
    /// Covers the additive player AttackSpeed model end-to-end (<see cref="CombatController.PlayerBaseAttackSpeed"/>
    /// + the equipped weapon's <see cref="EquipmentTemplate.Stats"/>.<c>AttackSpeed</c>): the Rusty Dagger's
    /// +0.3 bonus on top of the 0.8 baseline gives 1.1 attacks/sec, noticeably faster than an unarmed/no-bonus
    /// player at the bare 0.8 baseline (see <see cref="AttackBonus_AddsToDamageDealtToNpc"/>, whose Short
    /// Sword carries no AttackSpeed bonus). Ticks-to-hit-frame is derived below rather than hardcoded, since
    /// it also depends on <c>auto_attack_melee</c>'s own CastTimeMs:CooldownMs ratio (see
    /// <see cref="CombatController.ResolveSwingTiming"/>), which is content-authored and can retune independently.
    /// </summary>
    [Fact]
    public async Task AttackSpeedBonus_SpeedsUpThePlayerSwingCycle_ComparedToTheBaseline()
    {
        using var bundle = TestServices.Build(combatConfig: new CombatConfig { MinDamage = 10, MaxDamage = 10, AttackRange = 1000 });
        await bundle.Characters.AttachOrCreateAsync(1);
        var npc = bundle.Npcs.Spawn(Dummy, new Position(400, 300, 0)); // same spot as player spawn

        await bundle.Inventory.GiveItemAsync(1, templateId: DaggerId, count: 1); // Rusty Dagger: AttackDamage +2, AttackSpeed +0.3
        var dagger = bundle.Inventory.GetItems(1)[0];
        await bundle.Inventory.EquipItemAsync(1, dagger.Id);

        // Derived, not hardcoded — auto_attack_melee's own CastTimeMs:CooldownMs ratio is content-authored
        // (Sheet-tunable independently of this test) and feeds directly into the windup length.
        var player = bundle.Entities.GetPlayer(1);
        var autoAttack = GameData.GetSkillCastBySkillId("auto_attack_melee");
        var (windupMs, _) = CombatController.ResolveSwingTiming(player, new AttackProfile(1000, false, attackSpeedBonus: 0.3), autoAttack.CastTimeMs, autoAttack.CooldownMs);
        var windupTicks = (int)Math.Ceiling(windupMs / (double)bundle.Loop.Clock.TickLengthMs);

        await bundle.Combat.HandleAttackStartAsync(1, npc.Id);
        bundle.Loop.AdvanceTicks(windupTicks - 1); // one tick short of the dagger's hit-frame — still mid-windup
        Assert.Equal(npc.Template.Stats.Health, npc.Health.Hp); // no damage yet

        bundle.Loop.AdvanceTicks(1); // hit-frame fires
        Assert.Equal(npc.Template.Stats.Health - 12, npc.Health.Hp); // 10 base + 2 attack bonus (Rusty Dagger)
    }

    /// <summary>
    /// A synthetic flat-10-damage attacker, not <see cref="GameData.GetNpc"/>'s real Keltir (MinDamage 3/
    /// MaxDamage 7) — <see cref="CombatController.ResolveDamage"/> reads an NPC ATTACKER's own
    /// <see cref="NpcTemplate.Stats"/> for its damage roll, never the injected <see cref="CombatConfig"/>
    /// (that override only ever applies to a PLAYER attacker — see <c>ResolveDamage</c>'s own
    /// <c>attacker is NpcActor</c> branch), so a <c>combatConfig</c>-only override here would silently do
    /// nothing for this NPC-attacks-player scenario and this test would assert against the wrong number
    /// (confirmed: this test asserted a stale "10 base" expectation against real Keltir data for several
    /// commits — see LESSONS.md).
    /// </summary>
    private static readonly NpcTemplate FlatDamageAttacker = new(
        TemplateId: 910, Name: "FlatDamageAttacker", Stats: new Stats { Health = 100, AttackDamage = 10 });

    [Fact]
    public async Task DefenseBonus_ReducesDamageTakenFromNpc()
    {
        using var bundle = TestServices.Build(combatConfig: new CombatConfig { AttackRange = 1000 });
        await bundle.Characters.AttachOrCreateAsync(1);
        var npc = bundle.Npcs.Spawn(FlatDamageAttacker, new Position(400, 300, 0));

        await bundle.Inventory.GiveItemAsync(1, templateId: ArmorId, count: 1); // Leather Armor: +3 defense
        var armor = bundle.Inventory.GetItems(1)[0];
        await bundle.Inventory.EquipItemAsync(1, armor.Id);

        var player = bundle.Entities.GetPlayer(1);
        npc.Behavior.SetBehavior(new AttackBehavior(player), npc.BehaviorCtx);
        bundle.Loop.AdvanceTicks(30); // past the 800ms cast time (33ms/tick)

        Assert.Equal(100 - 7, bundle.Combat.GetHp(1)); // 10 base - 3 defense bonus
    }
}
