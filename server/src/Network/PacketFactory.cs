using System.Collections.Generic;
using System.Linq;

/// <summary>Builds the JSON-shaped wire packets for actor spawn/despawn from plain gameplay data (<see cref="ActorSnapshot"/>).</summary>
public static class PacketFactory
{
    /// <summary>
    /// Full inventory snapshot — sent to the owner only (never broadcast; inventory is private), on
    /// self-spawn and after every change. Carries each item's <see cref="ItemTemplate"/> data (name/
    /// description/stackable/equipSlot) inline, the same way <see cref="BuildSpawnPacket"/> carries an
    /// actor's name/hp rather than making the client look it up — so the client never needs its own copy
    /// of the catalog. <c>itemStats</c> is that one item's own full <see cref="EquipmentTemplate.Stats"/>
    /// (null for non-equipment), distinct from the payload-level <c>stats</c> below which are the owner's
    /// already-equipped totals (<see cref="PlayerActor.EquipmentStats"/>) — so the client can show a
    /// candidate item's stats without deriving them itself. Every <see cref="Stats"/> field rides along
    /// (via <see cref="StatsPayload"/>), not just AttackDamage/Armor, so the client's item tooltip
    /// (statsFormat.js) can render whatever a weapon/armor happens to author — e.g. AttackSpeed — with no
    /// server-side allowlist to keep in sync. <c>price</c> is the item's Merchant sell price (0 = not
    /// sellable there) — lets the client's shop panel offer a "sell" action on the right items without a
    /// separate lookup. <c>use</c> is the item's <see cref="ItemParams"/> (<c>{healHp, healPct, cooldownMs, cooldownGroup}</c>), null when the
    /// item cannot be used — the client's usable flag and tooltip line.
    /// </summary>
    public static object BuildInventoryPacket(PlayerActor owner) => new
    {
        type = "Inventory",
        payload = new
        {
            items = owner.Inventory.Items.Select(i =>
            {
                var template = GameData.GetItem(i.TemplateId);
                var equipment = GameData.GetEquipment(i.TemplateId);
                return new
                {
                    objectId = i.Id,
                    templateId = i.TemplateId,
                    name = template?.Name,
                    icon = template?.IconKey,
                    description = template?.InspectText,
                    stackable = template?.Stackable ?? false,
                    equipSlot = template?.EquipSlot?.ToString(),
                    count = i.Count,
                    slot = i.Slot?.ToString(),
                    price = template?.Price ?? 0,
                    itemStats = equipment == null ? null : StatsPayload(equipment.Stats),
                    use = template?.Params == null ? null : new
                    {
                        healHp = template.Params.HealHp,
                        healPct = template.Params.HealPct,
                        cooldownMs = template.Params.CooldownMs,
                        cooldownGroup = template.Params.CooldownGroup
                    }
                };
            }),
            stats = StatsPayload(owner.EquipmentStats)
        }
    };

    /// <summary>Every <see cref="Stats"/> field, camelCased for the wire (matching this file's existing packet-field casing convention — <see cref="System.Text.Json.JsonSerializer"/> is called with no naming policy elsewhere, so nested C# PascalCase fields would otherwise leak through unconverted) — shared by <see cref="BuildInventoryPacket"/>'s per-item and owner-total stats.</summary>
    private static object StatsPayload(Stats stats) => new
    {
        health = stats.Health,
        attackDamage = stats.AttackDamage,
        abilityPower = stats.AbilityPower,
        armor = stats.Armor,
        magicResist = stats.MagicResist,
        attackSpeed = stats.AttackSpeed,
        attackRating = stats.AttackRating,
        defenceRating = stats.DefenceRating,
        dodgeRating = stats.DodgeRating,
        accuracyRating = stats.AccuracyRating,
        blockingRating = stats.BlockingRating,
        penetrationRating = stats.PenetrationRating,
        moveSpeedBonus = stats.MoveSpeedBonus
    };

    /// <summary><paramref name="viewer"/> is null for a broadcast spawn with no single addressee (e.g. self-spawn fanned out to many different nearby viewers — see <see cref="WebSocketHandler"/>'s "Spawned" handling), in which case no <c>questIndicator</c> is computed at all (there's no one viewer to compute it for). When present and <paramref name="actor"/> is an NPC, carries that NPC's <see cref="QuestController.GetIndicatorFor"/> result for <paramref name="viewer"/> — omitted entirely (not sent as "None") when there's nothing to show, same "0/null = not used" convention this file already follows elsewhere.</summary>
    public static object BuildSpawnPacket(IActor actor, PlayerActor viewer = null)
    {
        var motion = actor.Movement;
        var payload = new Dictionary<string, object>
        {
            ["objectId"] = actor.Id,
            ["name"] = actor.Type == EntityType.player ? actor.AsPlayer().Name : actor.AsNpc().Template.Name,
            ["hp"] = actor.Health.Hp,
            ["maxHp"] = actor.Health.MaxHp,
            // Public info (unlike gold/exp) — sent for every player/NPC spawn, self and others alike.
            ["level"] = actor.Type == EntityType.player ? actor.AsPlayer().Level : actor.AsNpc().Level
        };
        if (actor.Type == EntityType.npc)
        {
            payload["templateId"] = actor.AsNpc().Template.TemplateId;
            payload["kind"] = actor.AsNpc().Template.Params.Kind.ToString();
            payload["canAggro"] = actor.AsNpc().Template.Params.CanAggro;
            payload["description"] = actor.AsNpc().Template.InspectText;
            payload["imageLink"] = actor.AsNpc().Template.ImageLink;
            payload["blobLink"] = actor.AsNpc().Template.BlobLink;
            payload["ringLink"] = actor.AsNpc().Template.RingLink;
            payload["size"] = actor.AsNpc().Template.Params.EffectiveSize;
            var sprite = actor.AsNpc().Template.Params.Sprite;
            if (sprite != null && !string.IsNullOrWhiteSpace(sprite.Set))
                payload["sprite"] = new { set = sprite.Set, scale = sprite.Scale, brightness = sprite.Brightness, contrast = sprite.Contrast, hue = sprite.Hue };
            if (viewer != null)
            {
                var indicator = QuestController.GetIndicatorFor(viewer, actor.AsNpc());
                if (indicator != QuestIndicator.None) payload["questIndicator"] = indicator.ToString();
            }
        }
        else
        {
            // PvP flag/PK status — public info, same as level above, rides along on every player spawn
            // (self and other players alike) so a client that just came into view of an already-Flagged/PK
            // player sees the right nameplate color immediately, not just on the next FlagStateChanged
            // broadcast (see PlayerFlagChanged's own doc comment for that ongoing-change path).
            var flag = actor.AsPlayer().Flag;
            payload["isFlagged"] = flag.IsFlagged;
            payload["isPk"] = flag.IsPk;
            payload["flagExpiresAt"] = flag.FlagExpiresAtMs;
        }

        if (motion.IsMoving)
        {
            payload["isMoving"]    = true;
            payload["start"]       = new { x = motion.StartPos.X, y = motion.StartPos.Y, z = motion.StartPos.Z };
            payload["dest"]        = new { x = motion.DestPos.X,  y = motion.DestPos.Y,  z = motion.DestPos.Z };
            payload["startTime"]   = motion.StartTimeMs;
            payload["arrivalTime"] = motion.ArrivalTimeMs;
        }
        else
        {
            payload["isMoving"] = false;
            payload["pos"]      = new { x = motion.Pos.X, y = motion.Pos.Y, z = motion.Pos.Z };
        }

        return new { type = actor.Type == EntityType.npc ? "NpcSpawn" : "PlayerSpawn", payload };
    }

    public static object BuildDespawnPacketPlayer(int objectId) =>
        new { type = "PlayerDespawn", payload = new { objectId } };

    public static object BuildDespawnPacketNpc(int objectId) =>
        new { type = "NpcDespawn", payload = new { objectId } };

    /// <summary>A ground item appearing in the world (loot drop, or the initial sync for a newly-connecting client). Carries name/stackable inline for the same reason <see cref="BuildInventoryPacket"/> does.</summary>
    public static object BuildLootSpawnPacket(ItemEntity itemEntity)
    {
        var template = GameData.GetItem(itemEntity.TemplateId);
        return new
        {
            type = "LootSpawn",
            payload = new
            {
                objectId = itemEntity.Id,
                templateId = itemEntity.TemplateId,
                name = template?.Name,
                icon = template?.IconKey,
                stackable = template?.Stackable ?? false,
                count = itemEntity.Count,
                pos = new { x = itemEntity.Position.X, y = itemEntity.Position.Y, z = itemEntity.Position.Z }
            }
        };
    }

    public static object BuildLootDespawnPacket(int objectId) =>
        new { type = "LootDespawn", payload = new { objectId } };

    /// <summary>A gatherable node (e.g. a tree) appearing in the world — sent once per node per viewer, the moment it enters view (nodes never move, so there's no "isMoving" branch like <see cref="BuildSpawnPacket"/>'s). Carries name inline for the same reason <see cref="BuildLootSpawnPacket"/> does. imageLink/blobLink/ringLink are the same art token pipeline fields <see cref="BuildSpawnPacket"/> sends for NPCs — null until that node's art is generated, in which case CanvasView falls back to its old plain-shape rendering. size is <see cref="ResourceNodeTemplate.EffectiveSize"/> — the same "sprite height, also doubles as the client's click-hit radius" field <see cref="BuildSpawnPacket"/> sends for NPCs.</summary>
    public static object BuildResourceNodeSpawnPacket(ResourceNodeEntity node) => new
    {
        type = "ResourceNodeSpawn",
        payload = new
        {
            objectId = node.Id,
            templateId = node.Template.TemplateId,
            name = node.Template.Name,
            available = node.Available,
            pos = new { x = node.Position.X, y = node.Position.Y, z = node.Position.Z },
            imageLink = node.Template.ImageLink,
            blobLink = node.Template.BlobLink,
            ringLink = node.Template.RingLink,
            size = node.Template.EffectiveSize
        }
    };

    public static object BuildResourceNodeDespawnPacket(int objectId) =>
        new { type = "ResourceNodeDespawn", payload = new { objectId } };

    /// <summary>Still the "Fixture" wire shape/type-string for a <see cref="TriggerSubType.ShowLore"/> interactable — kept unchanged even though <see cref="InteractableEntity"/> now covers both the old Fixture and Machinery entities, so the client needs no changes.</summary>
    public static object BuildFixtureSpawnPacket(InteractableEntity fixture) => new
    {
        type = "FixtureSpawn",
        payload = new
        {
            objectId = fixture.Id,
            templateId = fixture.Template.TemplateId,
            name = fixture.Template.Name,
            pos = new { x = fixture.Position.X, y = fixture.Position.Y, z = fixture.Position.Z }
        }
    };

    public static object BuildFixtureDespawnPacket(int objectId) =>
        new { type = "FixtureDespawn", payload = new { objectId } };

    /// <summary>A fixture's lore text resolved — sent to the interacting player only, in response to <see cref="InteractableLoreRevealed"/>. Same shape as <see cref="BuildItemInspectedPacket"/>; the client can reuse that lore-popup UI.</summary>
    public static object BuildFixtureInteractedPacket(string fixtureName, string text) => new
    {
        type = "FixtureInteracted",
        payload = new { fixtureName, text }
    };

    /// <summary>Still the "Machinery" wire shape/type-string for a <see cref="TriggerSubType.ToggleHazard"/> interactable — see <see cref="BuildFixtureSpawnPacket"/>'s doc comment for why.</summary>
    public static object BuildMachinerySpawnPacket(InteractableEntity machine) => new
    {
        type = "MachinerySpawn",
        payload = new
        {
            objectId = machine.Id,
            templateId = machine.Template.TemplateId,
            name = machine.Template.Name,
            enabled = machine.Enabled,
            pos = new { x = machine.Position.X, y = machine.Position.Y, z = machine.Position.Z }
        }
    };

    public static object BuildMachineryDespawnPacket(int objectId) =>
        new { type = "MachineryDespawn", payload = new { objectId } };

    /// <summary>A lever/valve's state flipped — sent to every nearby player (not just whoever toggled it), so everyone watching sees it move, same as <see cref="BuildResourceNodeUpdatePacket"/>'s broadcast-not-owner-only reasoning. See <see cref="InteractableToggled"/>.</summary>
    public static object BuildMachineryTogglePacket(InteractableEntity machine) =>
        new { type = "MachineryToggle", payload = new { objectId = machine.Id, enabled = machine.Enabled } };

    /// <summary>A trail sign's clue text resolved — sent to the discovering player only, in response to <see cref="TrackSignDiscovered"/>. Same shape as <see cref="BuildItemInspectedPacket"/>/<see cref="BuildFixtureInteractedPacket"/>; the client can reuse that lore-popup UI.</summary>
    public static object BuildTrackSignDiscoveredPacket(string clueText) => new
    {
        type = "TrackSignDiscovered",
        payload = new { text = clueText }
    };

    /// <summary>A node was just gathered (<c>available</c> goes false) — see <see cref="ResourceNodeAvailabilityChanged"/>. Its respawn timer elapsing no longer flips this same packet's <c>available</c> back true: the node despawns/relocates instead (<see cref="BuildResourceNodeDespawnPacket"/> followed by a fresh <see cref="BuildResourceNodeSpawnPacket"/> elsewhere).</summary>
    public static object BuildResourceNodeUpdatePacket(ResourceNodeEntity node) =>
        new { type = "ResourceNodeUpdate", payload = new { objectId = node.Id, available = node.Available } };

    /// <summary>An actor's channeled interaction against a gatherable target actually began (in range, timer running) — see <see cref="InteractionStarted"/>. The client uses <paramref name="durationMs"/> to render a channel cue for that long; it isn't told explicitly if the channel is later cancelled (see <see cref="InteractMovementController.Cancel"/>) or fails — the cue simply expiring on its own timeout covers both, same as how a combat swing arc is purely timestamp-driven.</summary>
    public static object BuildInteractionStartedPacket(int actorId, int targetId, long durationMs) => new
    {
        type = "GatherStart",
        payload = new { actorId, objectId = targetId, durationMs }
    };

    /// <summary>A player's gold balance — sent to that player only, on self-spawn and after every change (see <see cref="GoldChanged"/>).</summary>
    public static object BuildGoldPacket(int gold) => new { type = "GoldUpdate", payload = new { gold } };

    /// <summary>A player's mana balance — sent to that player only, on self-spawn and after every change (skill cast cost/refund — see <see cref="ManaChanged"/>). Same owner-only shape/lifecycle as <see cref="BuildGoldPacket"/>.</summary>
    public static object BuildManaPacket(int mp, int maxMp) => new { type = "ManaUpdate", payload = new { mp, maxMp } };

    /// <summary>
    /// A player's server-side Auto-battle status — sent to that player only (see <see cref="AutoBattleChanged"/>):
    /// <c>{enabled, status: "seeking"|"fighting"|"paused"|"stopped", reason, targetId?, skills?, ack?}</c>. The
    /// optional fields are left out entirely when absent (not sent as null): <c>targetId</c> only while fighting,
    /// <c>skills</c> (the accepted rotation) on a toggle's answer and on an attach, <c>ack</c> (the request's
    /// <c>clientTime</c>) only on a toggle's answer. <c>reason</c> is always present, "" when there is none.
    /// </summary>
    public static object BuildAutoBattlePacket(bool enabled, string status, string reason, int? targetId, IReadOnlyList<int>? skills = null, long? ack = null)
    {
        var payload = new Dictionary<string, object> { ["enabled"] = enabled, ["status"] = status, ["reason"] = reason ?? "" };
        if (targetId.HasValue) payload["targetId"] = targetId.Value;
        if (skills != null) payload["skills"] = skills;
        if (ack.HasValue) payload["ack"] = ack.Value;
        return new { type = "AutoBattleStatus", payload };
    }

    /// <summary>
    /// Sent to a connection right before it is closed because another connection took its character over (<see cref="ConnectionManager.NotifyReplacedAsync"/>):
    /// <c>{reason}</c> is human-readable, informational only. A client must treat it as "do not reconnect automatically" — the
    /// character is playing on the other connection now, and reconnecting would just take it back, kicking that one in turn.
    /// </summary>
    public static object BuildSessionReplacedPacket(string reason) => new { type = "SessionReplaced", payload = new { reason } };

    /// <summary>The answer to <c>RequestBotReachability</c> / <c>ReportWriteAccess</c>: whether the Telegram bot can write to this player first (<see cref="BotContactService.IsReachable"/>). Pull only: the server never pushes it.</summary>
    public static object BuildBotReachabilityPacket(bool reachable, bool blocked = false) =>
        new { type = "BotReachability", serverTime = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), payload = new { reachable, blocked } };

    /// <summary><see cref="BuildAutoBattlePacket(bool, string, string, int?, IReadOnlyList{int}?, long?)"/> for the CURRENT state of <paramref name="player"/>'s driver (last published status + accepted rotation) — what a connection that attaches to an already-running character should be told.</summary>
    public static object BuildAutoBattlePacket(PlayerActor player)
    {
        var st = player.AutoBattle;
        return BuildAutoBattlePacket(st.PublishedEnabled, st.PublishedStatus, st.PublishedReason, st.PublishedTargetId, st.SkillIds.ToArray());
    }

    /// <summary>A player's level/XP progress — sent to that player only, on self-spawn and after every change (a kill, a quest reward, or the level-up itself — see <see cref="PlayerExpChanged"/>). Same owner-only shape/lifecycle as <see cref="BuildGoldPacket"/>/<see cref="BuildManaPacket"/> — <c>level</c> also rides along on every <see cref="BuildSpawnPacket"/> (public info), this is the private exp/expToNext progress plus the same level for convenience.</summary>
    public static object BuildExpPacket(int level, int exp, int expToNext, int maxLevel) => new { type = "ExpUpdate", payload = new { level, exp, expToNext, maxLevel } };

    /// <summary>A player just gained a level — sent to that player only (see <see cref="PlayerLeveledUp"/>), alongside (not instead of) <see cref="BuildExpPacket"/> — lets the client show a level-up flourish without diffing the level field itself.</summary>
    public static object BuildLevelUpPacket(int newLevel) => new { type = "LevelUp", payload = new { level = newLevel } };

    /// <summary>The WoW-style "!"/"?" icon a viewer should see above an NPC just changed — sent to that viewer only, in response to <see cref="NpcQuestIndicatorChanged"/>. <c>indicator</c> is null (not the string "None") when there's nothing to show, so the client can treat null as "clear the icon" the same way it treats any other null field as "nothing here."</summary>
    public static object BuildNpcQuestIndicatorPacket(int npcId, QuestIndicator indicator) => new
    {
        type = "NpcQuestIndicator",
        payload = new { npcId, indicator = indicator == QuestIndicator.None ? null : indicator.ToString() }
    };

    /// <summary>
    /// Every <see cref="SkillCastTemplate"/> row — the skill hotbar's data source. Sent once per connection
    /// alongside the rest of the post-Spawned initial burst (inventory/gold/quests — see
    /// <see cref="WebSocketHandler"/>'s "Spawned" handling), so the client can render meaningful hotbar
    /// buttons and compute local cooldown countdowns without a separate lookup, same "carry the catalog
    /// data inline" reasoning <see cref="BuildInventoryPacket"/> already documents for items. Not
    /// per-character, so this is the full, unfiltered <see cref="GameData.GetSkillCasts"/> table every time;
    /// which of these the player has learned is the separate <see cref="BuildLearnedSkillsPacket"/>, and
    /// <c>unlockLevel</c> (0 = known from the start, N = learned at level N, -1 = never by level, grant only)
    /// lets the client label a locked slot "Lv N" or hide a grant-only skill. <c>tooltipLines</c> is a
    /// flat, depth-tagged line list composed from the skill's own <see cref="BattleContext"/> effect tree
    /// (see <see cref="SkillTooltipCache"/>/<see cref="SkillTooltipFormatter"/>), not hand-authored — null
    /// for a skill with no describable effect (e.g. blink, purely positional), same "null hides the
    /// tooltip" convention <see cref="NpcTemplate.InspectText"/> already follows.
    /// </summary>
    public static object BuildSkillCatalogPacket() => new
    {
        type = "SkillCatalog",
        payload = GameData.GetSkillCasts().Select(ct => new
        {
            templateId = ct.TemplateId,
            skillId = ct.SkillId,
            name = ct.Name,
            @class = ct.Class,
            tooltipLines = SkillTooltipCache.Get(ct.TemplateId),
            manaCost = ct.ManaCost,
            castTimeMs = ct.CastTimeMs,
            cooldownMs = ct.CooldownMs,
            range = ct.Range,
            isGroundTargeted = ct.Params.IsGroundTargeted,
            requiresTarget = ct.Params.RequiresTarget,
            isProjectile = ct.Params.IsProjectile,
            projectileSpeed = ct.Params.ProjectileSpeed,
            radius = ct.Params.Radius,
            unlockLevel = ct.Params.UnlockLevel,
            castShape = ct.Params.CastShape.ToString()
        })
    };

    /// <summary>The ids of every player skill <paramref name="player"/> currently knows (<see cref="SkillBookController.LearnedIds"/>) — sent to the owner only, right after <see cref="BuildSkillCatalogPacket"/> in the spawn burst and again whenever the set changes (see <see cref="SkillLearned"/>). Always the whole list, same "resend the snapshot" treatment as <see cref="BuildInventoryPacket"/>.</summary>
    public static object BuildLearnedSkillsPacket(PlayerActor player) => new
    {
        type = "LearnedSkills",
        payload = new { skills = SkillBookController.LearnedIds(player) }
    };

    /// <summary>The owner just learned a skill — sent to that player only (see <see cref="SkillLearned"/>), alongside a fresh <see cref="BuildLearnedSkillsPacket"/>; lets the client show a "new skill" toast. <c>source</c> is "level" or "quest"; <c>level</c> is the owner's level at that moment.</summary>
    public static object BuildSkillLearnedPacket(SkillLearned e) => new
    {
        type = "SkillLearned",
        payload = new { skillId = e.Skill.TemplateId, name = e.Skill.Name, source = e.Source, level = e.Level }
    };

    /// <summary>
    /// The owner's Discovery Log: every ZoneEnter/PointEnter place of their map (<see cref="ProgressionController.DiscoveryRows"/>, ascending id) with the XP it pays
    /// and whether this character has found it. <c>total</c> = entries.Count, <c>discovered</c> = how many are found. Owner-only; sent in the spawn burst
    /// (after <see cref="BuildLearnedSkillsPacket"/>) and again after every <see cref="PlayerDiscovered"/> — always the whole log, never a delta.
    /// </summary>
    public static object BuildDiscoveryLogPacket(PlayerActor player)
    {
        var entries = ProgressionController.DiscoveryRows(player.MapId).Select(row => new
        {
            id = row.TemplateId,
            name = row.Name,
            xp = ProgressionController.PlaceXp(row),
            discovered = player.HasMilestone(MilestoneKind.Discovery, row.TemplateId)
        }).ToList();
        return new { type = "DiscoveryLog", payload = new { total = entries.Count, discovered = entries.Count(e => e.discovered), entries } };
    }

    /// <summary>The owner just found a new place (<see cref="PlayerDiscovered"/>): a one-shot "you discovered X, +N XP" notice, sent just before the refreshed <see cref="BuildDiscoveryLogPacket"/>. <c>id</c> is the trigger template id (the log entry id); <c>xp</c> is the XP actually granted (0 at the level cap), unlike <c>DiscoveryLog.entries[].xp</c>, which is the place's nominal value.</summary>
    public static object BuildDiscoveryUnlockedPacket(PlayerDiscovered e) => new
    {
        type = "DiscoveryUnlocked",
        payload = new { id = e.Place.TemplateId, name = e.Place.Name, xp = e.Xp }
    };

    /// <summary>The owner's achievements: every row of <see cref="Achievements.All"/> in table order with whether this character has unlocked it; <c>title</c> is the title it grants (null: none). Owner-only; sent in the spawn burst and again after every <see cref="AchievementUnlocked"/>. Always the whole list.</summary>
    public static object BuildAchievementLogPacket(PlayerActor player) => new
    {
        type = "AchievementLog",
        payload = new
        {
            entries = Achievements.All.Select(a => new
            {
                id = a.Id,
                name = a.Name,
                description = a.Description,
                unlocked = player.HasMilestone(MilestoneKind.Achievement, a.Id),
                title = a.Title
            })
        }
    };

    /// <summary>The owner just unlocked an achievement (<see cref="AchievementUnlocked"/>): a one-shot toast, sent just before the refreshed <see cref="BuildAchievementLogPacket"/>. <c>title</c> is null when the achievement grants none.</summary>
    public static object BuildAchievementUnlockedPacket(AchievementUnlocked e) => new
    {
        type = "AchievementUnlocked",
        payload = new { id = e.Achievement.Id, name = e.Achievement.Name, title = e.Achievement.Title }
    };

    /// <summary>
    /// Every buff <see cref="BattleContext"/> knows about — display name + tooltip lines (see
    /// <see cref="BuffTooltipCache"/>), keyed by buffId. Sent once per connection alongside
    /// <see cref="BuildSkillCatalogPacket"/> (see <see cref="WebSocketHandler"/>'s "Spawned" handling), so
    /// BuffBarView.js/SelectedTargetView.js can render a hover tooltip for any buffId a BuffApplied packet
    /// ever names, without a per-buff round trip. <c>tooltipLines</c> is null for a buff with nothing
    /// describable (e.g. the engine-default status-effect buffs root/fear/charging/hazard_slow — no
    /// Stats/Triggers of their own), same "null hides the tooltip" convention
    /// <see cref="BuildSkillCatalogPacket"/>'s own tooltipLines already follows.
    /// </summary>
    public static object BuildBuffCatalogPacket() => new
    {
        type = "BuffCatalog",
        payload = BuffTooltipCache.All.Select(kv => new
        {
            buffId = kv.Key,
            name = kv.Value.Name,
            tooltipLines = kv.Value.Lines
        })
    };

    /// <summary>
    /// A merchant's stock plus the viewer's own gold — sent to the viewer only, in response to opening the
    /// shop panel and again after every purchase (see <see cref="MerchantOpened"/>). Carries each item's
    /// name/price inline for the same reason <see cref="BuildInventoryPacket"/> does. Purely formats
    /// <paramref name="purchasableStock"/> as given — it's already been filtered down to what this viewer
    /// may buy by <see cref="MerchantController"/> (the gameplay layer decides that, not this one). Every
    /// listed item is unlimited (see <see cref="MerchantController.TryBuy"/>), so no quantity is sent.
    /// </summary>
    public static object BuildShopPacket(NpcActor merchant, int gold, System.Collections.Generic.IReadOnlyDictionary<int, int> purchasableStock) => new
    {
        type = "ShopOpen",
        payload = new
        {
            merchantId = merchant.Id,
            npcName = merchant.Template.Name,
            npcDescription = merchant.Template.InspectText,
            gold,
            items = purchasableStock.Keys.Select(templateId =>
            {
                var template = GameData.GetItem(templateId);
                return new { templateId, name = template?.Name, icon = template?.IconKey, price = template?.Price ?? 0 };
            })
        }
    };

    /// <summary>
    /// A crafting station's recipes for the viewer - sent to the viewer only, when the panel opens and again after every craft
    /// (see <see cref="CraftOpened"/>). Per recipe: the result item, <c>minLevel</c>/<c>meetsLevel</c>, and each ingredient's
    /// <c>need</c> vs the viewer's <c>have</c> (unequipped stacks); <c>canCraft</c> is <see cref="CraftingController.CanCraft"/>, the
    /// same rule the craft itself applies (range aside), so a client can grey the row without guessing.
    /// </summary>
    public static object BuildCraftPacket(NpcActor station, PlayerActor viewer, System.Collections.Generic.IReadOnlyList<RecipeTemplate> recipes) => new
    {
        type = "CraftOpen",
        payload = new
        {
            npcId = station.Id,
            npcName = station.Template.Name,
            recipes = recipes.Select(r => new
            {
                recipeId = r.TemplateId,
                name = r.Name,
                resultTemplateId = r.ResultItemTemplateId,
                resultItemName = GameData.GetItem(r.ResultItemTemplateId)?.Name,
                resultItemIcon = GameData.GetItem(r.ResultItemTemplateId)?.IconKey,
                minLevel = r.MinLevel,
                meetsLevel = CraftingController.MeetsLevel(viewer, r),
                canCraft = CraftingController.CanCraft(viewer, r),
                ingredients = r.GetIngredients().Select(i => new
                {
                    templateId = i.ItemTemplateId,
                    name = GameData.GetItem(i.ItemTemplateId)?.Name,
                    icon = GameData.GetItem(i.ItemTemplateId)?.IconKey,
                    need = i.Count,
                    have = InventoryController.CountUnequipped(viewer, i.ItemTemplateId)
                })
            })
        }
    };

    /// <summary>
    /// This NPC's quest business for the viewer — sent to the viewer only, in response to talking to the
    /// NPC (see <see cref="NpcDialogueOpened"/>). <c>offerable</c> is quests not yet accepted whose
    /// prerequisite (if any) is already completed and that this NPC GIVES; <c>active</c> is the accepted quests
    /// this NPC FINISHES (<see cref="QuestController.TurnInNpcId"/>: the giver unless the quest names another
    /// turn-in NPC — so a giver whose accepted quest finishes elsewhere lists nothing for it), each carrying its
    /// own live progress, a <c>readyToTurnIn</c> flag the client uses to decide whether to show a "turn in"
    /// button, and the <c>completionText</c> (null when the quest has none) / <c>rewardExp</c> /
    /// <c>turnInNpcName</c> the completion screen needs. <c>isMerchant</c> lets the client also offer the existing shop
    /// panel from the same dialogue rather than requiring a second right-click. <c>offerable</c> entries also
    /// carry <c>text</c>/<c>imageLink</c> (<see cref="QuestTemplate.Text"/>/<see cref="QuestTemplate.ImageLink"/>,
    /// both usually null) — the WoW-style full spoken-offer paragraph and its scene illustration, shown only
    /// for a not-yet-accepted quest by deliberate design; <c>active</c> entries never carry them. <c>offerable</c>
    /// entries also carry the same <c>objectiveKind</c>/<c>objectiveTargetName</c>/reward fields <c>active</c>
    /// entries do, so the single-quest offer window can state what to do and what it pays before the player
    /// commits, not just after accepting.
    /// <paramref name="focusQuestId"/>, when set (only by <see cref="NpcInteractionController"/>'s gossip-menu
    /// quest pick — see <see cref="NpcDialogueOpened.FocusQuestId"/>), narrows both <c>offerable</c>/<c>active</c>
    /// down to that one quest id, so the panel shows only what the player actually picked out of the gossip
    /// list rather than this NPC's whole business; null (every other caller) is the ordinary unfiltered shape.
    /// </summary>
    public static object BuildDialoguePacket(NpcActor npc, PlayerActor viewer, int? focusQuestId = null)
    {
        var givenQuests = QuestController.QuestsGivenBy(npc).Where(q => focusQuestId == null || q.Id == focusQuestId.Value);
        var finishedQuests = QuestController.QuestsFinishedBy(npc).Where(q => focusQuestId == null || q.Id == focusQuestId.Value);

        var offerable = givenQuests
            .Where(q => QuestController.IsOfferable(viewer, q))
            .Select(q => OfferableEntry(viewer, q));

        var active = finishedQuests
            .Where(q => QuestController.IsActive(viewer, q))
            .Select(q =>
            {
                var progress = viewer.Quests[q.Id];
                return new
                {
                    questId = q.Id,
                    repeatable = q.IsRepeatable,
                    name = q.Name,
                    description = QuestController.ActiveDialogueText(q),
                    objectiveKind = q.ObjectiveKind.ToString(),
                    objectiveTargetName = QuestController.ObjectiveTargetName(q),
                    progress = QuestController.ProgressValue(viewer, q, progress),
                    target = QuestController.ObjectiveTarget(q),
                    readyToTurnIn = QuestController.IsObjectiveComplete(viewer, q, progress),
                    completionText = string.IsNullOrWhiteSpace(q.CompletionText) ? null : q.CompletionText,
                    turnInNpcName = QuestTurnInNpcName(q),
                    rewardGold = q.RewardGold,
                    rewardExp = q.RewardExp,
                    rewardItemName = q.RewardItemTemplateId > 0 ? GameData.GetItem(q.RewardItemTemplateId)?.Name : null,
                rewardItemIcon = q.RewardItemTemplateId > 0 ? GameData.GetItem(q.RewardItemTemplateId)?.IconKey : null,
                    rewardItemCount = q.RewardItemCount,
                    rewardSkillName = RewardSkillName(q)
                };
            });

        return new
        {
            type = "NpcDialogue",
            payload = new
            {
                npcId = npc.Id,
                npcName = npc.Template.Name,
                isMerchant = npc.Template.Params.Kind == NpcKind.Merchant,
                offerable,
                active
            }
        };
    }

    /// <summary>
    /// The WoW-style greeting-plus-option-list menu opened instead of a single panel when an NPC has either
    /// zero or more than one interaction available right now — sent to the viewer only, in response to
    /// <see cref="NpcGossipOpened"/>. <paramref name="greetingText"/> is <see cref="NpcParams.GreetingText"/>
    /// verbatim (often null/empty — the client hides the greeting line entirely rather than rendering it
    /// empty). Each option carries its own <c>indicator</c> (null, not the string "None", when there's
    /// nothing to show, mirroring the null-hides-the-icon convention this codebase already uses elsewhere for
    /// optional client-rendered flags) so a <see cref="GossipOptionKind.Quest"/> row's icon matches the exact
    /// gold-!/gray-?/etc the player already saw floating above this NPC. <c>questId</c> is null for the
    /// non-quest <see cref="GossipOptionKind.Merchant"/> rows.
    /// </summary>
    public static object BuildNpcGossipPacket(NpcActor npc, PlayerActor viewer, IReadOnlyList<GossipOption> options, string greetingText) => new
    {
        type = "NpcGossip",
        payload = new
        {
            npcId = npc.Id,
            npcName = npc.Template.Name,
            greetingText,
            options = options.Select(o => new { kind = o.Kind.ToString(), questId = o.QuestId, name = o.Name, indicator = o.Indicator == null || o.Indicator == QuestIndicator.None ? null : o.Indicator.ToString() })
        }
    };

    /// <summary>One unit of a bag item was used — sent to the owner only (see <see cref="ItemUsed"/>), right before the refreshed "Inventory". <c>cooldownMs</c>/<c>cooldownGroup</c> (group null when the item has no cooldown) let the client run its cooldown overlay for every item of that group; <c>healed</c> is the HP the use actually gained (0 for a non-healing item), so the client can print "name: +N HP" without correlating the following ActorHealed.</summary>
    public static object BuildItemUsedPacket(ItemUsed e) => new
    {
        type = "ItemUsed",
        payload = new { objectId = e.ItemInstanceId, templateId = e.Template.TemplateId, name = e.Template.Name, cooldownMs = e.CooldownMs, cooldownGroup = e.CooldownGroup, healed = e.Healed }
    };

    /// <summary>A use request was refused — sent to the owner only (see <see cref="ItemUseRejected"/>); <c>reason</c> is "cooldown", "dead", "notUsable" or "fullHp". Nothing was consumed.</summary>
    public static object BuildItemUseRejectedPacket(ItemUseRejected e) => new
    {
        type = "ItemUseRejected",
        payload = new { objectId = e.ItemInstanceId, reason = e.Reason }
    };

    /// <summary>An actor regained HP — broadcast to everyone nearby (see <see cref="ActorHealed"/>) so HP bars update; <c>amount</c> is the HP gained, <c>hp</c>/<c>maxHp</c> the values after.</summary>
    public static object BuildActorHealedPacket(ActorHealed e) => new
    {
        type = "ActorHealed",
        payload = new { objectId = e.Actor.Id, amount = e.Amount, hp = e.Hp, maxHp = e.MaxHp }
    };

    /// <summary>An inspected item's lore text — sent to the owner only, in response to <see cref="ItemInspected"/>. One-shot (not resent on reconnect like inventory/quest log); the client shows it as a toast/lore popup.</summary>
    public static object BuildItemInspectedPacket(string itemName, string text) => new
    {
        type = "ItemInspected",
        payload = new { itemName, text }
    };

    /// <summary>The viewer's whole quest list (active + completed) — each entry also carries <c>repeatable</c> (the quest's <see cref="QuestTemplate.Repeat"/> != None) and <c>timesCompleted</c>; a completed repeatable stays here as "Completed" until it is re-accepted, which a client shows as "done today" — sent to the owner only, on self-spawn and after every change (see <see cref="PlayerQuestsChanged"/>), same "resend the whole snapshot" treatment <see cref="BuildInventoryPacket"/> gets.</summary>
    public static object BuildQuestLogPacket(PlayerActor viewer) => new
    {
        type = "QuestLog",
        payload = new
        {
            quests = viewer.Quests.Select(kv =>
            {
                var quest = GameData.GetQuest(kv.Key);
                if (quest == null) return null;
                var progress = kv.Value;
                return new
                {
                    questId = kv.Key,
                    repeatable = quest.IsRepeatable,
                    timesCompleted = progress.TimesCompleted,
                    name = quest.Name,
                    description = progress.State == QuestState.Active ? QuestController.ActiveDialogueText(quest) : quest.Description,
                    state = progress.State.ToString(),
                    objectiveKind = quest.ObjectiveKind.ToString(),
                    objectiveTargetName = QuestController.ObjectiveTargetName(quest),
                    progress = QuestController.ProgressValue(viewer, quest, progress),
                    target = QuestController.ObjectiveTarget(quest),
                    turnInNpcName = QuestTurnInNpcName(quest),
                    readyToTurnIn = progress.State == QuestState.Active && QuestController.IsObjectiveComplete(viewer, quest, progress)
                };
            }).Where(q => q != null)
        }
    };

    /// <summary>One quest as an offer window shows it, before the player commits: the shared shape of an <c>NpcDialogue</c> <c>offerable[]</c> entry and an <c>AutoQuestOffers</c> entry, so one client window serves both.</summary>
    private static object OfferableEntry(PlayerActor viewer, QuestTemplate q) => new
    {
        questId = q.Id, repeatable = q.IsRepeatable, name = q.Name, description = q.Description, minLevel = q.MinLevel, meetsLevel = viewer.Level >= q.MinLevel, text = q.Text, imageLink = q.ImageLink,
        objectiveKind = q.ObjectiveKind.ToString(),
        objectiveTargetName = QuestController.ObjectiveTargetName(q),
        turnInNpcName = QuestTurnInNpcName(q),
        rewardGold = q.RewardGold,
        rewardExp = q.RewardExp,
        rewardItemName = q.RewardItemTemplateId > 0 ? GameData.GetItem(q.RewardItemTemplateId)?.Name : null,
        rewardItemIcon = q.RewardItemTemplateId > 0 ? GameData.GetItem(q.RewardItemTemplateId)?.IconKey : null,
        rewardItemCount = q.RewardItemCount,
        rewardSkillName = RewardSkillName(q)
    };

    /// <summary>The auto quests the game offers the viewer right now (<see cref="QuestController.AutoOffersFor"/>), each in the <c>NpcDialogue</c> <c>offerable[]</c> shape — sent to the owner only, in the spawn burst and whenever the set changes (<see cref="AutoQuestsOffered"/>); the whole list every time, empty when nothing is offered (the client replaces its copy and drops its row).</summary>
    public static object BuildAutoQuestOffersPacket(PlayerActor viewer) => new
    {
        type = "AutoQuestOffers",
        payload = new { quests = QuestController.AutoOffersFor(viewer).Select(q => OfferableEntry(viewer, q)) }
    };

    /// <summary>The name of the skill <paramref name="quest"/> teaches on turn-in (<see cref="QuestTemplate.RewardSkillTemplateId"/>), or null when it teaches none (or the id does not resolve) — the skill twin of the <c>rewardItemName</c> projection.</summary>
    private static string RewardSkillName(QuestTemplate quest) => quest.RewardSkillTemplateId > 0 ? GameData.GetSkillCast(quest.RewardSkillTemplateId)?.Name : null;

    /// <summary>The player-facing name of the NPC <paramref name="quest"/> is handed in to (<see cref="QuestController.TurnInNpcId"/>: the giver unless the quest names another finisher). Null only if the template id does not resolve.</summary>
    private static string QuestTurnInNpcName(QuestTemplate quest) => GameData.GetNpc(QuestController.TurnInNpcId(quest))?.Name;

    /// <summary>Tells the viewer's client to close its dialogue window with the NPC <paramref name="npcId"/> — sent to the viewer only, in response to <see cref="NpcDialogueClosed"/> (after a successful quest accept or turn-in).</summary>
    public static object BuildDialogueClosePacket(int npcId) => new
    {
        type = "NpcDialogueClose",
        payload = new { npcId }
    };
}
