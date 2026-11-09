/// <summary>
/// Every field any <see cref="TriggerTemplate"/> row's Params might carry, across every
/// <see cref="TriggerSubType"/> — one flat record with per-field defaults, kept out of dedicated
/// <see cref="TriggerTemplate"/> columns since only a handful of SubTypes need any given field (see
/// <see cref="TriggerSubType"/>'s doc comment for which SubType reads which field). Parsed once, at
/// Sheet-read time (<c>GameDataSync</c>'s <c>ReadTriggers</c>) or when <c>GameData.Load</c> deserializes
/// <c>triggers.json</c> — <see cref="TriggerTemplate.Params"/> holds this type directly, never a raw JSON
/// string, so no controller re-parses it on every read.
/// </summary>
/// <param name="EnterBuffId"><see cref="TriggerSubType.BuffZone"/> only — the BattleSystem buff id (Sheet-authored via a skill's <c>required_buffs</c>, or one of BattleContext's engine defaults) applied on entry.</param>
/// <param name="ExitBuffId"><see cref="TriggerSubType.BuffZone"/> only — the buff id applied on exit, or null (the default) to just remove <see cref="EnterBuffId"/> instead.</param>
public record TriggerParams(
    long TickMs = 1000,
    long GraceMs = 0,
    double Direction = 0,
    int Count = 1,
    long CooldownMs = 0,
    bool OneShot = false,
    bool StartsEnabled = true,
    int GroupId = 0,
    int PointOrder = 0,
    string EnterBuffId = null,
    string ExitBuffId = null);
