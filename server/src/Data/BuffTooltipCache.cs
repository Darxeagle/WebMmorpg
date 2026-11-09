using System.Collections.Generic;

/// <summary>
/// Precomputed buff tooltip content (display name + effect-description lines — see
/// <see cref="SkillTooltipFormatter.BuffLabel"/>/<see cref="SkillTooltipFormatter.DescribeBuff"/>) for
/// EVERY buff <see cref="BattleContext"/> knows about — built once at startup in <see cref="Program"/>,
/// right after <see cref="SkillTooltipCache.Build"/> (same <see cref="BattleContext"/>, same "must run
/// after skills.json's required_buffs have been loaded into the context" ordering that comment already
/// documents). Unlike <see cref="SkillTooltipCache"/> (keyed by SkillCastTemplate.TemplateId, one entry
/// per hotbar slot), this is keyed by the buff's own string Id — a buff has no per-slot identity, and the
/// client already keys its buff chips off buffId (see BuffBarView.js/SelectedTargetView.js). Static, same
/// "nothing to inject but a value computed once at startup" reasoning SkillTooltipCache/GameData already
/// give for their own static design.
///
/// A buff's own remaining duration/stack count is deliberately NOT part of this cache — a buff has no
/// authored duration of its own (that's the applying skill's BuffEffect.Duration, which can differ per
/// skill/cast), so it can only ever be known from the live BuffApplied/BuffExpired instance data, never
/// from this static-per-buffId catalog. The client combines the two: this cache's name/lines plus its own
/// already-tracked appliedAt/expiresAt/stacks for the actual hover tooltip.
/// </summary>
public static class BuffTooltipCache
{
    public record Entry(string Name, List<SkillTooltipFormatter.Line>? Lines);

    private static Dictionary<string, Entry> _byBuffId = new();

    public static void Build(BattleContext context)
    {
        var map = new Dictionary<string, Entry>();
        foreach (var buff in context.AllBuffs)
        {
            map[buff.Id] = new Entry(SkillTooltipFormatter.BuffLabel(buff.Id), SkillTooltipFormatter.DescribeBuff(buff, context));
        }
        _byBuffId = map;
    }

    /// <summary>Every known buff's tooltip entry, keyed by buffId — the BuffCatalog packet's own data
    /// source (see PacketFactory.BuildBuffCatalogPacket).</summary>
    public static IReadOnlyDictionary<string, Entry> All => _byBuffId;

    public static Entry? Get(string buffId) => _byBuffId.TryGetValue(buffId, out var entry) ? entry : null;
}
