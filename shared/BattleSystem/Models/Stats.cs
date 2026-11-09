using System.Text.Json.Serialization;

public struct Stats
{
    // [JsonInclude] on every field (rather than a global JsonSerializerOptions.IncludeFields = true at
    // each call site) so this struct round-trips correctly through System.Text.Json wherever it's used —
    // e.g. EquipmentTemplate.Stats, authored as a JSON blob cell in the "WebrpgConfig" Sheet's Equipment
    // tab — regardless of what options the caller happens to construct.
    [JsonInclude] public float Health;
    [JsonInclude] public float AttackDamage;
    [JsonInclude] public float AbilityPower;
    [JsonInclude] public float Armor;
    [JsonInclude] public float MagicResist;
    [JsonInclude] public float AttackSpeed;
    [JsonInclude] public float AttackRating;
    [JsonInclude] public float DefenceRating;
    [JsonInclude] public float DodgeRating;
    [JsonInclude] public float AccuracyRating;
    [JsonInclude] public float BlockingRating;
    [JsonInclude] public float PenetrationRating;
    /// <summary>Flat, additive bonus to movement speed (units/sec) — e.g. a future gear/buff effect. Not how Slow works (see <see cref="StatusEffectKind.Slow"/> — that reads a buff's own Power directly, bypassing Stats entirely).</summary>
    [JsonInclude] public float MoveSpeedBonus;
    /// <summary>An NPC's base movement speed (units/sec), authored at Level 1 and scaled like every other stat via <c>NpcTemplate.EffectiveStats</c> — the actor's own <see cref="IActor.MovementSpeed"/> is set from this once at spawn (<c>NpcController.CreateNpc</c>). Distinct from <see cref="MoveSpeedBonus"/>, which is an additive runtime bonus layered on top, not a base value. 0 for a player/equipment Stats instance (unused there).</summary>
    [JsonInclude] public float MovementSpeed;

    public static Stats operator +(Stats a, Stats b) => new Stats
    {
        Health = a.Health + b.Health,
        AttackDamage = a.AttackDamage + b.AttackDamage,
        AbilityPower = a.AbilityPower + b.AbilityPower,
        Armor = a.Armor + b.Armor,
        MagicResist = a.MagicResist + b.MagicResist,
        AttackSpeed = a.AttackSpeed + b.AttackSpeed,
        AttackRating = a.AttackRating + b.AttackRating,
        DefenceRating = a.DefenceRating + b.DefenceRating,
        DodgeRating = a.DodgeRating + b.DodgeRating,
        AccuracyRating = a.AccuracyRating + b.AccuracyRating,
        BlockingRating = a.BlockingRating + b.BlockingRating,
        PenetrationRating = a.PenetrationRating + b.PenetrationRating,
        MoveSpeedBonus = a.MoveSpeedBonus + b.MoveSpeedBonus,
        MovementSpeed = a.MovementSpeed + b.MovementSpeed,
    };

    public static Stats operator *(Stats s, float factor) => new Stats
    {
        Health = s.Health * factor,
        AttackDamage = s.AttackDamage * factor,
        AbilityPower = s.AbilityPower * factor,
        Armor = s.Armor * factor,
        MagicResist = s.MagicResist * factor,
        AttackSpeed = s.AttackSpeed * factor,
        AttackRating = s.AttackRating * factor,
        DefenceRating = s.DefenceRating * factor,
        DodgeRating = s.DodgeRating * factor,
        AccuracyRating = s.AccuracyRating * factor,
        BlockingRating = s.BlockingRating * factor,
        PenetrationRating = s.PenetrationRating * factor,
        MoveSpeedBonus = s.MoveSpeedBonus * factor,
        MovementSpeed = s.MovementSpeed * factor,
    };
}
