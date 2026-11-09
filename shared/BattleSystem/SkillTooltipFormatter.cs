using System.Globalization;

/// <summary>
/// Composes a skill tooltip as a flat, depth-tagged line list — same shape/spirit as the sibling
/// Web.UI project's TooltipBuilder.buildSkillLines (D:\Projects\Claude\RPG\Web.UI\src\TooltipBuilder.ts):
/// an "On cast:" header followed by depth-1 effect lines for OnCast triggers, plain depth-0 lines for
/// OnTargetHit effects (no header — a skill tooltip is fundamentally "what happens when it hits"),
/// and condition effects (Chance/BuffCondition/HealthCondition) as their own line with sub-effects
/// nested one depth deeper. Ported to this project's actual Stats fields (AttackDamage/AbilityPower/
/// Armor/MagicResist/AttackSpeed) rather than Web.UI's STR/AGI/CON, and to Russian text (this client's
/// UI language) rather than English — the reference project's own stat model doesn't apply here, only
/// its line-list/depth structure does. Also drops that reference's live-stat resolution + Shift-for-
/// formula toggle: this server has no per-player Stats to resolve against at startup (this is computed
/// once, not per-cast), so every value is always shown as its authored formula (Web.UI's "Shift held"
/// mode), never a resolved number.
///
/// Reads authored StatValue formulas as written in skills.json (e.g. "30 + 80 AD") without mutating
/// anything (unlike EffectsSolver, which resolves a runtime clone in place). A skill with no triggers
/// (e.g. blink, purely positional) or whose triggers produce no describable line yields null — same
/// "null hides the tooltip" convention NpcTemplate.InspectText already follows.
/// </summary>
public static class SkillTooltipFormatter
{
    public record Line(int Depth, string Text);

    public static List<Line>? Describe(Skill skill, BattleContext context)
    {
        var lines = new List<Line>();

        var onCast = skill.Triggers.Where(t => t.Type == BattleTriggerType.OnCast).ToList();
        var onHit = skill.Triggers.Where(t => t.Type == BattleTriggerType.OnTargetHit).ToList();

        if (onCast.Count > 0)
        {
            lines.Add(new Line(0, "При применении:"));
            foreach (var trigger in onCast)
                foreach (var effect in trigger.Effects)
                    AppendEffect(lines, effect, 1, context);
        }

        foreach (var trigger in onHit)
            foreach (var effect in trigger.Effects)
                AppendEffect(lines, effect, 0, context);

        return lines.Count > 0 ? lines : null;
    }

    private static void AppendEffect(List<Line> lines, Effect effect, int depth, BattleContext context)
    {
        switch (effect)
        {
            case DamageEffect dmg:
                lines.Add(new Line(depth, $"Наносит {FormatStatValue(dmg.Damage)} {DamageTypeSuffix(dmg.Tags)}"));
                return;
            case HealEffect heal:
                lines.Add(new Line(depth, $"Восстанавливает {FormatStatValue(heal.Heal)} здоровья"));
                return;
            case DamagePerBuffStackEffect dpbs:
                lines.Add(new Line(depth, $"Наносит {FormatStatValue(dpbs.Damage)} урона за каждый заряд «{BuffLabel(dpbs.BuffId)}»"));
                return;
            case BuffEffect buff:
                AppendBuffApply(lines, buff, depth, context);
                return;
            case RemoveBuffEffect rb:
                lines.Add(new Line(depth, $"Снимает эффект «{BuffLabel(rb.BuffId)}»"));
                return;
            case TeleportEffect tp:
                lines.Add(new Line(depth, $"Телепортирует на {FormatStatValue(tp.MaxDistance)}"));
                return;
            case KnockbackEffect kb:
                lines.Add(new Line(depth, kb.Speed.Base > 0
                    ? $"Отбрасывает цель на {FormatStatValue(kb.Distance)}, оглушая её на время полёта"
                    : $"Отбрасывает цель на {FormatStatValue(kb.Distance)}"));
                return;
            case ChanceConditionEffect chance:
                lines.Add(new Line(depth, $"С шансом {FormatChance(chance.Chance)}:"));
                foreach (var sub in chance.SubEffects) AppendEffect(lines, sub, depth + 1, context);
                return;
            case BuffConditionEffect bc:
                lines.Add(new Line(depth, $"Если есть эффект «{BuffLabel(bc.BuffId)}» ({bc.RequiredStacks}+ зар.):"));
                foreach (var sub in bc.SubEffects) AppendEffect(lines, sub, depth + 1, context);
                return;
            case HealthConditionEffect hc:
                lines.Add(new Line(depth,
                    $"Если здоровье цели {(hc.LessThan ? "меньше" : "больше")} {FormatNumber(hc.HealthPercent * 100)}%:"));
                foreach (var sub in hc.SubEffects) AppendEffect(lines, sub, depth + 1, context);
                return;
            default:
                // Every Effect subclass that exists today, exhaustively — a zero-behavior-change safety
                // net (see EffectsSolver.SolveEffect's own default case for the sibling switch this
                // mirrors), except this one also runs at server startup (SkillTooltipCache.Build, before
                // any player connects), so a forgotten case here fails loudly immediately instead of a
                // skill silently rendering an incomplete tooltip.
                throw new NotSupportedException($"Unhandled effect type in tooltip formatting: {effect.GetType().Name}");
        }
    }

    private static void AppendBuffApply(List<Line> lines, BuffEffect buff, int depth, BattleContext context)
    {
        var targetWord = buff.Target == EffectTarget.Self ? "себя" : "цель";
        var stacksSuffix = buff.Stacks.Base > 1 ? $" ({FormatNumber(buff.Stacks.Base)} зар.)" : "";
        lines.Add(new Line(depth,
            $"Накладывает на {targetWord} эффект «{BuffLabel(buff.BuffId)}»{stacksSuffix} на {FormatNumber(buff.Duration.Base)} сек."));

        if (!context.TryGetBuff(buff.BuffId, out var def)) return;

        var buffLines = DescribeBuff(def, context);
        if (buffLines == null) return;
        foreach (var line in buffLines) lines.Add(new Line(line.Depth + depth + 1, line.Text));
    }

    /// <summary>
    /// Describes a buff's own effect — stat bonuses (<see cref="Buff.StatsBase"/>) plus any OnTick
    /// effects (DoT, etc.) — as flat depth-0 lines, standing alone rather than nested under a skill's own
    /// tooltip. Extracted out of <see cref="AppendBuffApply"/> (which still calls this, just re-based one
    /// depth deeper under its own "applies X" line) so <see cref="BuffTooltipCache"/> can precompute the
    /// exact same description for a buff's own standalone tooltip (the player hovering a buff chip
    /// directly, not reading about it inside a skill's tooltip) without duplicating this logic. Returns
    /// null for a buff with nothing describable (e.g. the engine-default status-effect buffs root/fear/
    /// charging/hazard_slow — see BattleContext's own doc comment — which carry no Stats/Triggers of
    /// their own), same "null hides the tooltip" convention <see cref="Describe"/> already follows for a
    /// whole skill.
    /// </summary>
    public static List<Line>? DescribeBuff(Buff buff, BattleContext context)
    {
        var lines = new List<Line>();

        var statsText = StatsText(buff.StatsBase);
        if (statsText != null) lines.Add(new Line(0, statsText));

        foreach (var trigger in buff.Triggers)
        {
            if (trigger.Type != BattleTriggerType.OnTick) continue;
            foreach (var effect in trigger.Effects) AppendEffect(lines, effect, 0, context);
        }

        return lines.Count > 0 ? lines : null;
    }

    /// <summary>Buffs have no authored display name anywhere (server or client — see BuffBarView.js's own
    /// doc comment), so this just makes the raw snake_case id readable rather than inventing naming
    /// content. Public so <see cref="BuffTooltipCache"/> can use this exact same fallback as a buff's
    /// catalog display name.</summary>
    public static string BuffLabel(string buffId) => buffId.Replace('_', ' ');

    // Every Stats field, exhaustively — this used to only list 6 of the struct's 13 fields, so a buff
    // whose only bonus was one of the other 7 (e.g. pixies_grace's MoveSpeedBonus) silently described
    // itself as nothing at all, its tooltip just blank. Stats itself is meant to be a closed, complete
    // set any current or future buff/equipment bonus can use freely (see EquipmentTemplate.Stats' own
    // doc comment for the same "any field just works" design goal) — a formatter that only covers some
    // of them defeats that the moment content picks one of the gaps, silently and without a compile
    // error to catch it. AttackSpeed/AttackRating/DefenceRating/DodgeRating/AccuracyRating/
    // BlockingRating/PenetrationRating are rating-style fields with no natural "units" of their own in
    // this engine yet — percent is the only one actually meaningful today (an additive attacks/sec
    // fraction shown the same "+30%" way client/src/model/statsFormat.js already shows it for equipment),
    // the rest render as plain +/-N pending real content ever giving them a natural unit.
    private static readonly (string Label, System.Func<Stats, float> Get, bool Percent)[] StatFields =
    {
        ("здоровью", s => s.Health, false),
        ("атаке", s => s.AttackDamage, false),
        ("силе способностей", s => s.AbilityPower, false),
        ("броне", s => s.Armor, false),
        ("магическому сопротивлению", s => s.MagicResist, false),
        ("скорости атаки", s => s.AttackSpeed, true),
        ("скорости передвижения", s => s.MoveSpeedBonus, false),
        ("базовой скорости передвижения", s => s.MovementSpeed, false),
        ("рейтингу атаки", s => s.AttackRating, false),
        ("рейтингу защиты", s => s.DefenceRating, false),
        ("уклонению", s => s.DodgeRating, false),
        ("точности", s => s.AccuracyRating, false),
        ("блокированию", s => s.BlockingRating, false),
        ("пробитию", s => s.PenetrationRating, false),
    };

    private static string? StatsText(Stats stats)
    {
        var parts = new List<string>();
        foreach (var (label, get, percent) in StatFields)
        {
            var value = get(stats);
            if (value == 0) continue;
            var shown = percent ? $"{FormatNumber(value * 100)}%" : FormatNumber(value);
            parts.Add($"{(value > 0 ? "+" : "")}{shown} к {label}");
        }
        return parts.Count > 0 ? string.Join(", ", parts) : null;
    }

    private static readonly Dictionary<EffectTag, string> TagNames = new()
    {
        [EffectTag.Physical] = "физический",
        [EffectTag.Magical] = "магический",
        [EffectTag.Fire] = "огонь",
        [EffectTag.Cold] = "холод",
        [EffectTag.Lightning] = "молния",
        [EffectTag.Poison] = "яд",
        [EffectTag.Bleeding] = "кровотечение",
        [EffectTag.Sand] = "песок",
    };

    private static string DamageTypeSuffix(List<EffectTag> tags)
    {
        var names = tags.Where(TagNames.ContainsKey).Select(t => TagNames[t]).ToList();
        return names.Count > 0 ? $"урона ({string.Join(", ", names)})" : "урона";
    }

    // Chance is stored as a 0..1 fraction (see EffectsSolver's `random.NextDouble() <= resolvedChance`),
    // not a 0..100 percent, unlike HealthCondition's HealthPercent (also a fraction, but formatted
    // inline above since it's a plain float, not a StatValue) — kept as its own helper since it scales.
    private static string FormatChance(StatValue chance) => $"{FormatNumber(chance.Base * 100)}%";

    private static string FormatStatValue(StatValue v)
    {
        var scalings = new List<string>();
        if (v.AttackDamageScaling != 0) scalings.Add($"+{FormatNumber(v.AttackDamageScaling)}% Атаки");
        if (v.AbilityPowerScaling != 0) scalings.Add($"+{FormatNumber(v.AbilityPowerScaling)}% Силы способностей");

        if (scalings.Count == 0) return FormatNumber(v.Base);
        if (v.Base == 0) return string.Join(", ", scalings);
        return $"{FormatNumber(v.Base)} ({string.Join(", ", scalings)})";
    }

    private static string FormatNumber(float n) =>
        n == System.MathF.Floor(n) ? ((int)n).ToString(CultureInfo.InvariantCulture) : n.ToString("0.##", CultureInfo.InvariantCulture);
}
