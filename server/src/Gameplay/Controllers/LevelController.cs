/// <summary>Tunable leveling numbers, injected the same way <see cref="CombatConfig"/>/<see cref="LootConfig"/> are.</summary>
public class LevelingConfig
{
    /// <summary>Hard cap (onboarding decision Q4: 15, where the content ends) - <see cref="LevelController.GrantExp"/> grants nothing further once reached: no more levels and no stored XP. The one source of the cap: the ExpUpdate packet carries it as <c>maxLevel</c> so a client never hardcodes it.</summary>
    public int MaxLevel { get; init; } = 15;

    /// <summary>XP-to-next-level curve: <c>BaseExpToLevel + ExpToLevelStep * (level - 1) + ExpToLevelQuadratic * (level - 1)^2</c> — level 1→2 costs <see cref="BaseExpToLevel"/> (100, 175, 300, 475, 700 ...).</summary>
    public int BaseExpToLevel { get; init; } = 100;
    public int ExpToLevelStep { get; init; } = 50;
    public int ExpToLevelQuadratic { get; init; } = 25;

    /// <summary>A killed monster's XP reward, per its own <see cref="NpcTemplate.Level"/> — see <see cref="LevelController.GrantKillExp"/>.</summary>
    public int MonsterExpPerLevel { get; init; } = 10;

    /// <summary>The share of a kill's XP, in percent, by the level gap between the hero and the monster (index = the gap, either direction): 2 levels apart pays 50 %, 4 apart 10 %, 6 apart 0. A gap beyond the list pays the last entry. See <see cref="KillExpPercent"/>.</summary>
    public int[] KillExpPercentByGap { get; init; } = { 100, 75, 50, 30, 10, 5, 0 };

    /// <summary>
    /// Real max-pool growth per level, written straight into <see cref="HealthState.MaxHp"/>/<see cref="ManaState.MaxMp"/>
    /// by <see cref="LevelController"/>/<see cref="PlayerService.LoadAsync"/> — NOT the shared BattleSystem
    /// <see cref="Stats"/> struct's own <c>Health</c> field, which is inert for a live actor's real max HP
    /// (see <see cref="RpgUnitModel"/>'s own doc comment). <see cref="CombatController.PlayerStatsPerLevel"/>
    /// is the sibling growth for stats that DO feed live combat math (AttackDamage/Armor/etc.).
    /// </summary>
    public int HpPerLevel { get; init; } = 10;
    public int MpPerLevel { get; init; } = 5;

    /// <summary>XP required to go from <paramref name="level"/> to <paramref name="level"/>+1.</summary>
    public int ExpToNextLevel(int level) => BaseExpToLevel + ExpToLevelStep * (level - 1) + ExpToLevelQuadratic * (level - 1) * (level - 1);

    /// <summary>The percent of a monster's XP a kill pays when the hero and the monster are <paramref name="levelGap"/> levels apart (the sign does not matter): <see cref="KillExpPercentByGap"/> at the gap, the last entry beyond it.</summary>
    public int KillExpPercent(int levelGap) => KillExpPercentByGap[Math.Min(Math.Abs(levelGap), KillExpPercentByGap.Length - 1)];

    /// <summary>Whether <paramref name="level"/> is at (or, for an old character above) the cap.</summary>
    public bool IsMaxLevel(int level) => level >= MaxLevel;

    /// <summary>The XP bar a client should draw for <paramref name="level"/>/<paramref name="exp"/>: <c>(exp, ExpToNextLevel)</c>, or a full bar (both = ExpToNextLevel) at the cap. The one place that decides this; used by the PlayerExpChanged event and the spawn burst.</summary>
    public (int Exp, int ExpToNext) ExpBar(int level, int exp)
    {
        var next = ExpToNextLevel(level);
        return IsMaxLevel(level) ? (next, next) : (exp, next);
    }
}

/// <summary>
/// Gameplay-owned policy for player leveling — grants XP, rolls level-ups (possibly several in one grant),
/// and grows the leveled-up player's HP/MP pools, the same "gameplay policy, no network/DB access" role
/// <see cref="LootController"/> plays for loot. <see cref="NpcController.HandleDeath"/> calls
/// <see cref="GrantKillExp"/> for a killed monster's killer; <see cref="QuestController.TryTurnIn"/> calls
/// <see cref="GrantExp"/> directly for a quest's <see cref="QuestTemplate.RewardExp"/>.
/// </summary>
public class LevelController
{
    private readonly LevelingConfig _config;
    private readonly GameEventBus _events;

    public LevelController(LevelingConfig config, GameEventBus events)
    {
        _config = config;
        _events = events;
    }

    /// <summary>
    /// Adds <paramref name="amount"/> XP to <paramref name="player"/>, rolling as many level-ups as the
    /// grant covers (a big single grant can cross more than one threshold) up to <see cref="LevelingConfig.MaxLevel"/> —
    /// once capped, XP is dropped (<see cref="PlayerActor.Exp"/> stays 0 and the packet shows a full bar, see <see cref="LevelingConfig.ExpBar"/>). Each level
    /// gained grows <see cref="HealthState.MaxHp"/>/<see cref="ManaState.MaxMp"/> by <see cref="LevelingConfig.HpPerLevel"/>/<see cref="LevelingConfig.MpPerLevel"/>
    /// and fully restores both — the "level up = full heal" moment most MMOs give the player (each level also publishes
    /// <see cref="ActorHealed"/> so nearby clients see the new HP and max HP). Publishes
    /// <see cref="PlayerExpChanged"/> once (always, even a zero/no-op grant — the caller already knows it
    /// changed) and <see cref="PlayerLeveledUp"/> once per level actually gained.
    /// <para>Returns the XP actually credited: <paramref name="amount"/> below the cap, 0 for a character already at the cap, and for a grant that
    /// reaches the cap only the part that was used (the dropped remainder is subtracted) - the one answer callers that report the grant
    /// (the Discovery Log toast) use instead of re-deriving the cap rule.</para>
    /// </summary>
    public int GrantExp(PlayerActor player, int amount)
    {
        var wasCapped = _config.IsMaxLevel(player.Level);
        var granted = 0;

        // Below the cap, accumulate; at the cap, XP simply stops accumulating (frozen wherever it last
        // was) rather than growing unbounded past a threshold that can now never be crossed.
        if (amount > 0 && !wasCapped) { player.Exp += amount; granted = amount; }

        while (!_config.IsMaxLevel(player.Level) && player.Exp >= _config.ExpToNextLevel(player.Level))
        {
            player.Exp -= _config.ExpToNextLevel(player.Level);
            player.Level++;

            var hpBefore = player.Health.Hp;
            player.Health.MaxHp += _config.HpPerLevel;
            player.Health.Hp = player.Health.MaxHp;
            player.Mana.MaxMp += _config.MpPerLevel;
            player.Mana.Mp = player.Mana.MaxMp;

            // Nothing else tells clients the HP/max HP moved (CombatHit and Spawn are the only other HP carriers).
            _events.Publish(new ActorHealed(player, player.Health.Hp - hpBefore, player.Health.Hp, player.Health.MaxHp));

            _events.Publish(new PlayerLeveledUp(player, player.Level));
        }

        if (_config.IsMaxLevel(player.Level))
        {
            if (!wasCapped) granted = Math.Max(0, granted - player.Exp); // this grant reached the cap: what is left over is dropped, not credited
            player.Exp = 0; // capped: the remainder of the last level-up is dropped, nothing is stored
        }

        var bar = _config.ExpBar(player.Level, player.Exp);
        _events.Publish(new PlayerExpChanged(player, player.Level, bar.Exp, bar.ExpToNext, _config.MaxLevel));
        return granted;
    }

    /// <summary>Whether <paramref name="player"/> is at (or above) the configured cap - the one question other systems (the Champion achievement) ask instead of reading the number.</summary>
    public bool IsAtMaxLevel(PlayerActor player) => _config.IsMaxLevel(player.Level);

    /// <summary>
    /// XP reward for killing <paramref name="npcTemplate"/> — <see cref="LevelingConfig.MonsterExpPerLevel"/> times its own authored <see cref="NpcTemplate.Level"/>, scaled by
    /// <see cref="LevelingConfig.KillExpPercent"/> of the level gap between the killer and the monster. Kill XP only: a quest's <see cref="QuestTemplate.RewardExp"/> goes through
    /// <see cref="GrantExp"/> unscaled. XP is whole, so the fraction a scaled reward leaves (7.5, 0.5 ...) is kept in <see cref="PlayerActor.KillExpCarry"/> and paid with a later kill.
    /// </summary>
    public void GrantKillExp(PlayerActor killer, NpcTemplate npcTemplate)
    {
        var hundredths = _config.MonsterExpPerLevel * npcTemplate.Level * _config.KillExpPercent(killer.Level - npcTemplate.Level) + killer.KillExpCarry;
        killer.KillExpCarry = hundredths % 100;
        GrantExp(killer, hundredths / 100);
    }
}
