using Xunit;

/// <summary>
/// Covers a gap in <see cref="UnitModel.RemoveBuff"/> (<c>shared/BattleSystem/UnitModel.cs</c>): a
/// <see cref="RemoveBuffEffect"/> naming a partial <see cref="RemoveBuffEffect.StacksToRemove"/> count against
/// a non-unique (<see cref="Buff.IsUnique"/> == false) buff removes the ENTIRE buff — every stack/instance —
/// instead of only the requested count, even though the sibling unique-buff branch two lines below handles
/// exactly this "remove N of my M stacks" case correctly (<c>active.CurrentStacks -=
/// MathF.Min(toRemove, active.CurrentStacks)</c>). The offending condition is
/// <c>if (toRemove >= 999 || definition is null || !definition.IsUnique)</c> — the <c>|| !definition.IsUnique</c>
/// clause fires the "remove everything" branch for ANY non-unique buff regardless of what
/// <c>toRemove</c> actually asked for, discarding the count entirely.
///
/// Currently latent, not yet reachable through any real, authored content: every buff in
/// <c>server/src/Data/config/skills.json</c>'s <c>required_buffs</c> (and every buff <see cref="BattleContext"/>'s
/// own constructor registers — root/fear/charging/hazard_slow) is <c>is_unique: true</c> (or defaults to it —
/// see <see cref="BattleSystemDeserializer.ParseBuff"/>'s <c>GetBool(j, "is_unique", true)</c>), and
/// <c>combo_point</c> (<see cref="BattleSystemComboPointTests"/>) — the one skill that authors a
/// <c>RemoveBuffEffect</c> with a real <c>stacks_to_remove</c> today — is unique too. But <c>is_unique: false</c>
/// is a fully real, deserializable option (nothing rejects it), so the first skill authored with a genuinely
/// stacking non-unique buff plus a "consume N stacks" RemoveBuff (the same combo-point-finisher shape
/// <c>combo_finisher</c> already establishes for the unique case) will silently wipe the whole buff on its
/// first partial-consume, not just the N stacks it asked for. See BUGS.md ("UnitModel.RemoveBuff wipes an
/// entire non-unique buff regardless of the requested StacksToRemove count") for the full write-up. Skipped
/// (known, filed, not yet fixed) — remove the Skip once <c>UnitModel.RemoveBuff</c>'s non-unique branch
/// actually honors a partial <c>StacksToRemove</c>.
/// </summary>
public class BattleSystemNonUniqueBuffRemovalTests
{
    private const string KnownBug = "BUGS.md: 'UnitModel.RemoveBuff wipes an entire non-unique buff regardless of the requested StacksToRemove count' — remove Skip once UnitModel.RemoveBuff's non-unique branch honors a partial StacksToRemove.";

    [Fact(Skip = KnownBug)]
    public void RemoveBuff_WithPartialStacksToRemove_OnANonUniqueBuff_OnlyRemovesThatManyStacks()
    {
        var context = new BattleContext();
        context.AddBuff(new Buff { Id = "stacking_mark", IsUnique = false, StacksMax = 5 });

        var unit = new UnitModel(new Stats { Health = 100 });

        // Three separate applications of a non-unique buff — e.g. three separate hits each landing their
        // own independent stack instance (ApplyBuff's `existing is null || !definition.IsUnique` branch
        // always appends a fresh ActiveBuff entry for a non-unique definition, never refreshes list[0] the
        // way a unique buff's stacks would).
        for (var i = 0; i < 3; i++)
            unit.ApplyEffectSingle(new BuffEffect { BuffId = "stacking_mark", Stacks = new StatValue(1), Duration = new StatValue(10), Power = new StatValue(1) }, 1f, context);

        Assert.Equal(3, unit.ActiveBuffs["stacking_mark"].Count);

        // Ask to remove only 1 of the 3 stacks — same shape combo_finisher's own "stacks_to_remove" authors
        // against a unique buff, just with a count well under the "clear everything" 999 sentinel.
        unit.ApplyEffectSingle(new RemoveBuffEffect { BuffId = "stacking_mark", StacksToRemove = new StatValue(1) }, 1f, context);

        // Today: RemoveBuff's `|| !definition.IsUnique` clause removes the whole dictionary entry regardless
        // of StacksToRemove, so this fails — ActiveBuffs no longer even contains the key, let alone 2 left.
        Assert.True(unit.ActiveBuffs.ContainsKey("stacking_mark"));
        Assert.Equal(2, unit.ActiveBuffs["stacking_mark"].Count);
    }
}
