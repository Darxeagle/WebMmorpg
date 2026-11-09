/// <summary>
/// The only subscriber to <see cref="GameEventBus"/>: translates gameplay domain events into the
/// wire JSON packets clients expect and sends them via <see cref="ConnectionManager"/>. All packet
/// shapes/type strings live here — gameplay code never sees them. Events carry the live entity/actor
/// object involved rather than a bare id, so no registry lookup is needed here — this class just
/// unpacks the object into the plain values (id, position, etc.) the packet/snapshot builders expect.
/// The bus itself is synchronous, so each handler fires its send off (fire-and-forget) rather than
/// being awaited by the bus.
/// </summary>
public class GameEventBroadcaster
{
    private readonly GameEventBus _events;
    private readonly ConnectionManager _connections;
    private readonly SpatialGridController _grid;

    public GameEventBroadcaster(GameEventBus events, ConnectionManager connections, SpatialGridController grid)
    {
        _events = events;
        _connections = connections;
        _grid = grid;

        _events.Subscribe<ActorMoveStarted>(OnMoveStarted);
        _events.Subscribe<ActorMoveStopped>(OnMoveStopped);
        _events.Subscribe<ActorBecameVisible>(OnBecameVisible);
        _events.Subscribe<ActorBecameHidden>(OnBecameHidden);
        _events.Subscribe<ActorDespawned>(OnDespawned);
        _events.Subscribe<ActorTeleported>(OnTeleported);
        _events.Subscribe<AttackSwingStarted>(OnAttackSwingStarted);
        _events.Subscribe<ActorDamaged>(OnActorDamaged);
        _events.Subscribe<AttackEnded>(OnAttackEnded);
        _events.Subscribe<ProjectileLaunched>(OnProjectileLaunched);
        _events.Subscribe<ProjectileResolved>(OnProjectileResolved);
        _events.Subscribe<SkillshotLaunched>(OnSkillshotLaunched);
        _events.Subscribe<SkillshotResolved>(OnSkillshotResolved);
        _events.Subscribe<ItemAdded>(e => SendInventory(e.Owner));
        _events.Subscribe<ItemRemoved>(e => SendInventory(e.Owner));
        _events.Subscribe<ItemEquipped>(e => SendInventory(e.Owner));
        _events.Subscribe<ItemUnequipped>(e => SendInventory(e.Owner));
        _events.Subscribe<ItemInspected>(e => _ = _connections.SendToCharacterJsonAsync(e.Owner.Id, PacketFactory.BuildItemInspectedPacket(e.ItemName, e.Text)));
        _events.Subscribe<ItemUsed>(e => _ = _connections.SendToCharacterJsonAsync(e.Owner.Id, PacketFactory.BuildItemUsedPacket(e)));
        _events.Subscribe<ItemUseRejected>(e => _ = _connections.SendToCharacterJsonAsync(e.Owner.Id, PacketFactory.BuildItemUseRejectedPacket(e)));
        _events.Subscribe<ActorHealed>(OnActorHealed);
        _events.Subscribe<InteractableLoreRevealed>(e => _ = _connections.SendToCharacterJsonAsync(e.Owner.Id, PacketFactory.BuildFixtureInteractedPacket(e.Name, e.Text)));
        _events.Subscribe<InteractableToggled>(OnInteractableToggled);
        _events.Subscribe<TrackSignDiscovered>(e => _ = _connections.SendToCharacterJsonAsync(e.Player.Id, PacketFactory.BuildTrackSignDiscoveredPacket(e.ClueText)));
        _events.Subscribe<LootRemoved>(OnLootRemoved);
        _events.Subscribe<ResourceNodeAvailabilityChanged>(OnResourceNodeAvailabilityChanged);
        _events.Subscribe<InteractionStarted>(OnInteractionStarted);
        _events.Subscribe<GoldChanged>(e => _ = _connections.SendToCharacterJsonAsync(e.Owner.Id, PacketFactory.BuildGoldPacket(e.Gold)));
        _events.Subscribe<ChatMessageSent>(OnChatMessageSent);
        _events.Subscribe<MerchantOpened>(e => _ = _connections.SendToCharacterJsonAsync(e.Viewer.Id, PacketFactory.BuildShopPacket(e.Merchant, e.Viewer.Gold, e.PurchasableStock)));
        _events.Subscribe<CraftOpened>(e => _ = _connections.SendToCharacterJsonAsync(e.Viewer.Id, PacketFactory.BuildCraftPacket(e.Station, e.Viewer, e.Recipes)));
        _events.Subscribe<NpcDialogueOpened>(e => _ = _connections.SendToCharacterJsonAsync(e.Viewer.Id, PacketFactory.BuildDialoguePacket(e.Npc, e.Viewer, e.FocusQuestId)));
        _events.Subscribe<NpcDialogueClosed>(e => _ = _connections.SendToCharacterJsonAsync(e.Viewer.Id, PacketFactory.BuildDialogueClosePacket(e.Npc.Id)));
        _events.Subscribe<PlayerQuestsChanged>(e => _ = _connections.SendToCharacterJsonAsync(e.Owner.Id, PacketFactory.BuildQuestLogPacket(e.Owner)));
        _events.Subscribe<AutoQuestsOffered>(e => _ = _connections.SendToCharacterJsonAsync(e.Owner.Id, PacketFactory.BuildAutoQuestOffersPacket(e.Owner)));
        _events.Subscribe<NpcGossipOpened>(e => _ = _connections.SendToCharacterJsonAsync(e.Viewer.Id, PacketFactory.BuildNpcGossipPacket(e.Npc, e.Viewer, e.Options, e.GreetingText)));
        _events.Subscribe<ManaChanged>(e => _ = _connections.SendToCharacterJsonAsync(e.Owner.Id, PacketFactory.BuildManaPacket(e.Mp, e.MaxMp)));
        _events.Subscribe<PlayerExpChanged>(e => _ = _connections.SendToCharacterJsonAsync(e.Owner.Id, PacketFactory.BuildExpPacket(e.Level, e.Exp, e.ExpToNext, e.MaxLevel)));
        _events.Subscribe<PlayerLeveledUp>(e => _ = _connections.SendToCharacterJsonAsync(e.Owner.Id, PacketFactory.BuildLevelUpPacket(e.NewLevel)));
        _events.Subscribe<SkillLearned>(OnSkillLearned);
        _events.Subscribe<PlayerDiscovered>(OnPlayerDiscovered);
        _events.Subscribe<AchievementUnlocked>(OnAchievementUnlocked);
        _events.Subscribe<NpcQuestIndicatorChanged>(e => _ = _connections.SendToCharacterJsonAsync(e.Viewer.Id, PacketFactory.BuildNpcQuestIndicatorPacket(e.Npc.Id, e.Indicator)));
        _events.Subscribe<CastStarted>(OnCastStarted);
        _events.Subscribe<CastInterrupted>(OnCastInterrupted);
        _events.Subscribe<GroundTargetIndicatorShown>(OnGroundTargetIndicatorShown);
        _events.Subscribe<SkillEffectShown>(OnSkillEffectShown);
        _events.Subscribe<BuffApplied>(OnBuffApplied);
        _events.Subscribe<BuffExpired>(OnBuffExpired);
        _events.Subscribe<PlayerFlagChanged>(OnPlayerFlagChanged);
        _events.Subscribe<AutoBattleChanged>(e => _ = _connections.SendToCharacterJsonAsync(e.Owner.Id, PacketFactory.BuildAutoBattlePacket(e.Enabled, e.Status, e.Reason, e.TargetId, e.Skills, e.Ack)));
    }

    /// <summary>A skill was learned (level unlock or quest grant): the owner gets the one-shot "SkillLearned" notice, then the whole refreshed "LearnedSkills" list — in that order, so the client already knows the new id when the toast shows.</summary>
    private void OnSkillLearned(SkillLearned e)
    {
        _ = _connections.SendToCharacterJsonAsync(e.Owner.Id, PacketFactory.BuildSkillLearnedPacket(e));
        _ = _connections.SendToCharacterJsonAsync(e.Owner.Id, PacketFactory.BuildLearnedSkillsPacket(e.Owner));
    }

    /// <summary>A Discovery Log place was found: the owner gets the one-shot "DiscoveryUnlocked" notice, then the whole refreshed "DiscoveryLog" (same notice-then-snapshot order as <see cref="OnSkillLearned"/>).</summary>
    private void OnPlayerDiscovered(PlayerDiscovered e)
    {
        _ = _connections.SendToCharacterJsonAsync(e.Owner.Id, PacketFactory.BuildDiscoveryUnlockedPacket(e));
        _ = _connections.SendToCharacterJsonAsync(e.Owner.Id, PacketFactory.BuildDiscoveryLogPacket(e.Owner));
    }

    /// <summary>An achievement unlocked: the owner gets the one-shot "AchievementUnlocked" toast, then the whole refreshed "AchievementLog".</summary>
    private void OnAchievementUnlocked(AchievementUnlocked e)
    {
        _ = _connections.SendToCharacterJsonAsync(e.Owner.Id, PacketFactory.BuildAchievementUnlockedPacket(e));
        _ = _connections.SendToCharacterJsonAsync(e.Owner.Id, PacketFactory.BuildAchievementLogPacket(e.Owner));
    }

    /// <summary>Inventory is private — always pushes the owner's full current list rather than a delta, so the client never needs to reconcile partial updates.</summary>
    private void SendInventory(PlayerActor owner) =>
        _ = _connections.SendToCharacterJsonAsync(owner.Id, PacketFactory.BuildInventoryPacket(owner));

    private void OnMoveStarted(ActorMoveStarted e)
    {
        var msg = new
        {
            type = "MoveStart",
            serverTime = e.StartTimeMs,
            payload = new
            {
                objectId    = e.Actor.Id,
                start       = new { x = e.Start.X, y = e.Start.Y, z = e.Start.Z },
                dest        = new { x = e.Dest.X,  y = e.Dest.Y,  z = e.Dest.Z },
                finalDest   = new { x = e.FinalDest.X, y = e.FinalDest.Y, z = e.FinalDest.Z },
                startTime   = e.StartTimeMs,
                arrivalTime = e.ArrivalTimeMs
            }
        };
        _ = _connections.SendToNearbyJsonAsync(e.Actor.MapId, e.Start, msg);
    }

    private void OnMoveStopped(ActorMoveStopped e)
    {
        var msg = new
        {
            type = "MoveStop",
            serverTime = System.DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            payload = new { objectId = e.Actor.Id, pos = new { x = e.Pos.X, y = e.Pos.Y, z = e.Pos.Z } }
        };
        _ = _connections.SendToNearbyJsonAsync(e.Actor.MapId, e.Pos, msg);
    }

    /// <summary>Same nearby-broadcast shape <see cref="OnMoveStarted"/> uses — routed off the sender's own position/map, no owner-only special case (see <see cref="ChatMessageSent"/>'s own doc comment).</summary>
    private void OnChatMessageSent(ChatMessageSent e)
    {
        var msg = new
        {
            type = "ChatReceived",
            payload = new { senderId = e.Sender.Id, senderName = e.Sender.Name, text = e.Text }
        };
        _ = _connections.SendToNearbyJsonAsync(e.Sender.MapId, e.Sender.Position, msg);
    }

    private void OnBecameVisible(ActorBecameVisible e)
    {
        if (e.Entity is IActor actor)
            _ = _connections.SendToCharacterJsonAsync(e.Viewer.Id, PacketFactory.BuildSpawnPacket(actor, e.Viewer as PlayerActor));
        else if (e.Entity is ItemEntity item)
            _ = _connections.SendToCharacterJsonAsync(e.Viewer.Id, PacketFactory.BuildLootSpawnPacket(item));
        else if (e.Entity is ResourceNodeEntity node)
            _ = _connections.SendToCharacterJsonAsync(e.Viewer.Id, PacketFactory.BuildResourceNodeSpawnPacket(node));
        else if (e.Entity is InteractableEntity interactable)
            _ = _connections.SendToCharacterJsonAsync(e.Viewer.Id, interactable.Template.SubType == TriggerSubType.ToggleHazard
                ? PacketFactory.BuildMachinerySpawnPacket(interactable)
                : PacketFactory.BuildFixtureSpawnPacket(interactable));
    }

    private void OnBecameHidden(ActorBecameHidden e)
    {
        if (e.Entity.Type == EntityType.player)
            _ = _connections.SendToCharacterJsonAsync(e.Viewer.Id, PacketFactory.BuildDespawnPacketPlayer(e.Entity.Id));
        else if (e.Entity.Type == EntityType.npc)
            _ = _connections.SendToCharacterJsonAsync(e.Viewer.Id, PacketFactory.BuildDespawnPacketNpc(e.Entity.Id));
        else if (e.Entity.Type == EntityType.item)
            _ = _connections.SendToCharacterJsonAsync(e.Viewer.Id, PacketFactory.BuildLootDespawnPacket(e.Entity.Id));
        else if (e.Entity.Type == EntityType.resourceNode)
            _ = _connections.SendToCharacterJsonAsync(e.Viewer.Id, PacketFactory.BuildResourceNodeDespawnPacket(e.Entity.Id));
        else if (e.Entity.Type == EntityType.fixture)
            _ = _connections.SendToCharacterJsonAsync(e.Viewer.Id, PacketFactory.BuildFixtureDespawnPacket(e.Entity.Id));
        else if (e.Entity.Type == EntityType.machinery)
            _ = _connections.SendToCharacterJsonAsync(e.Viewer.Id, PacketFactory.BuildMachineryDespawnPacket(e.Entity.Id));
    }

    private void OnLootRemoved(LootRemoved e) =>
        _ = _connections.SendToNearbyJsonAsync(e.ItemEntity.MapId, e.LastPos, PacketFactory.BuildLootDespawnPacket(e.ItemEntity.Id));

    private void OnResourceNodeAvailabilityChanged(ResourceNodeAvailabilityChanged e) =>
        _ = _connections.SendToNearbyJsonAsync(e.Node.MapId, e.Node.Position, PacketFactory.BuildResourceNodeUpdatePacket(e.Node));

    private void OnInteractableToggled(InteractableToggled e) =>
        _ = _connections.SendToNearbyJsonAsync(e.Target.MapId, e.Target.Position, PacketFactory.BuildMachineryTogglePacket(e.Target));

    /// <summary>Only a <see cref="ResourceNodeEntity"/> target has a client-facing packet today — a future non-resource-node <see cref="IGatherable"/> would need its own branch here, same as <see cref="OnBecameVisible"/> branches on entity type.</summary>
    private void OnInteractionStarted(InteractionStarted e)
    {
        if (e.Target is ResourceNodeEntity node)
            _ = _connections.SendToNearbyJsonAsync(node.MapId, node.Position, PacketFactory.BuildInteractionStartedPacket(e.Actor.Id, node.Id, node.DurationMs));
    }

    private void OnDespawned(ActorDespawned e)
    {
        if (e.Entity.Type == EntityType.player)
            _ = _connections.SendToNearbyJsonAsync(e.Entity.MapId, e.LastPos, PacketFactory.BuildDespawnPacketPlayer(e.Entity.Id));
        else if (e.Entity.Type == EntityType.resourceNode)
            _ = _connections.SendToNearbyJsonAsync(e.Entity.MapId, e.LastPos, PacketFactory.BuildResourceNodeDespawnPacket(e.Entity.Id));
        else
            _ = _connections.SendToNearbyJsonAsync(e.Entity.MapId, e.LastPos, PacketFactory.BuildDespawnPacketNpc(e.Entity.Id));
    }

    /// <summary>
    /// An instant same-map reposition (death respawn today) — broadcasts BOTH ends, unlike the grid's own
    /// <see cref="ActorBecameVisible"/>/<see cref="ActorBecameHidden"/> diffing (<see cref="SpatialGridController.Update"/>),
    /// which only fires for a viewer whose visibility of the actor actually flips. A viewer who stays
    /// continuously in range across both <paramref name="e"/>'s <c>OldPos</c> and <c>NewPos</c> (a plausible
    /// case for a short jump, e.g. dying and respawning within the same village) never gets a BecameVisible
    /// or BecameHidden for this move at all under that mechanism — nothing tells their client the position
    /// changed, so it stays rendered stale until some unrelated packet happens to correct it. Sending both a
    /// despawn near the old position and a fresh spawn near the new one, unconditionally, covers that case
    /// (at the cost of an occasional harmless duplicate packet for a viewer who DID cross the boundary and
    /// already got one from the grid diff — an accepted tradeoff over the missing-update case).
    /// </summary>
    private void OnTeleported(ActorTeleported e)
    {
        var despawnPacket = e.Actor.Type == EntityType.player
            ? PacketFactory.BuildDespawnPacketPlayer(e.Actor.Id)
            : PacketFactory.BuildDespawnPacketNpc(e.Actor.Id);
        _ = _connections.SendToNearbyJsonAsync(e.MapId, e.OldPos, despawnPacket);

        if (e.Actor.Type == EntityType.npc)
        {
            // Can't fan this out via one shared SendToNearbyJsonAsync packet like the player branch below —
            // each nearby viewer needs its OWN questIndicator computed for this NPC (see BuildSpawnPacket's
            // viewer param), so loop nearby players individually instead of building the packet once.
            var npc = e.Actor.AsNpc();
            foreach (var entity in _grid.GetNearby(e.MapId, e.NewPos))
                if (entity is PlayerActor viewer)
                    _ = _connections.SendToCharacterJsonAsync(viewer.Id, PacketFactory.BuildSpawnPacket(npc, viewer));
        }
        else
        {
            _ = _connections.SendToNearbyJsonAsync(e.MapId, e.NewPos, PacketFactory.BuildSpawnPacket(e.Actor));
        }
    }

    private void OnAttackSwingStarted(AttackSwingStarted e)
    {
        var pos = e.Attacker.Position;
        if (pos == null) return;
        var msg = new
        {
            type = "AttackSwingStart",
            payload = new
            {
                attackerId = e.Attacker.Id, targetId = e.Target.Id,
                windupStart = e.WindupStartMs, hitFrame = e.HitFrameMs, swingEnd = e.SwingEndMs,
                isRanged = e.IsRanged
            }
        };
        _ = _connections.SendToNearbyJsonAsync(e.Attacker.MapId, pos, msg);
    }

    private void OnProjectileLaunched(ProjectileLaunched e)
    {
        var msg = new
        {
            type = "ProjectileLaunch",
            payload = new
            {
                projectileId = e.ProjectileId, attackerId = e.Attacker.Id, targetId = e.Target.Id,
                origin = new { x = e.Origin.X, y = e.Origin.Y, z = e.Origin.Z },
                launchTime = e.LaunchMs, speed = e.SpeedUnitsPerSec,
                radius = e.Radius, color = e.Color, outlineColor = e.OutlineColor
            }
        };
        _ = _connections.SendToNearbyJsonAsync(e.Attacker.MapId, e.Origin, msg);
    }

    private void OnProjectileResolved(ProjectileResolved e)
    {
        var pos = e.Attacker.Position ?? e.Target.Position;
        if (pos == null) return;
        var mapId = e.Attacker.MapId ?? e.Target.MapId;
        var msg = new { type = "ProjectileEnd", payload = new { projectileId = e.ProjectileId, hit = e.Hit } };
        _ = _connections.SendToNearbyJsonAsync(mapId, pos, msg);
    }

    private void OnSkillshotLaunched(SkillshotLaunched e)
    {
        var msg = new
        {
            type = "SkillshotLaunch",
            payload = new
            {
                skillshotId = e.SkillshotId, casterId = e.Caster.Id,
                origin = new { x = e.Origin.X, y = e.Origin.Y, z = e.Origin.Z },
                aimPoint = new { x = e.AimPoint.X, y = e.AimPoint.Y, z = e.AimPoint.Z },
                launchTime = e.LaunchMs, speed = e.SpeedUnitsPerSec,
                radius = e.Radius, color = e.Color, outlineColor = e.OutlineColor
            }
        };
        _ = _connections.SendToNearbyJsonAsync(e.Caster.MapId, e.Origin, msg);
    }

    private void OnSkillshotResolved(SkillshotResolved e)
    {
        var pos = e.Caster.Position;
        if (pos == null) return;
        var msg = new { type = "SkillshotEnd", payload = new { skillshotId = e.SkillshotId, hit = e.Hit } };
        _ = _connections.SendToNearbyJsonAsync(e.Caster.MapId, pos, msg);
    }

    private void OnActorDamaged(ActorDamaged e)
    {
        // An attacker that is already gone (a DoT outliving its caster) still must not hide a death: the hit is announced from the target's own spot, attackerId 0.
        var pos = e.Attacker?.Position ?? e.Target.Position;
        if (pos == null) return;
        var msg = new
        {
            type = "CombatHit",
            payload = new { attackerId = e.Attacker?.Id ?? 0, targetId = e.Target.Id, damage = e.Damage, targetHp = e.TargetHpAfter, targetMaxHp = e.TargetMaxHp, isDead = e.TargetDied }
        };
        _ = _connections.SendToNearbyJsonAsync(e.Attacker?.MapId ?? e.Target.MapId, pos, msg);
    }

    /// <summary>An HP gain (potion, level-up, regeneration) — nearby broadcast off the healed actor's own position, same fan-out as <see cref="OnActorDamaged"/>'s CombatHit (the healed player is included, so their own HP bar updates too).</summary>
    private void OnActorHealed(ActorHealed e)
    {
        var pos = e.Actor.Position;
        if (pos == null) return;
        _ = _connections.SendToNearbyJsonAsync(e.Actor.MapId, pos, PacketFactory.BuildActorHealedPacket(e));
    }

    private void OnAttackEnded(AttackEnded e)
    {
        var pos = e.Attacker?.Position;
        if (pos == null) return; // attacker gone (e.g. disconnected) — no one to broadcast "near"
        var msg = new
        {
            type = "CombatStop",
            payload = new { attackerId = e.Attacker.Id, targetId = e.Target.Id, reason = e.Reason }
        };
        _ = _connections.SendToNearbyJsonAsync(e.Attacker.MapId, pos, msg);
    }

    private void OnCastStarted(CastStarted e)
    {
        var pos = e.Caster.Position;
        if (pos == null) return;
        var msg = new
        {
            type = "CastStarted",
            payload = new
            {
                casterId = e.Caster.Id,
                skillId = e.CastTemplate.TemplateId,
                castStart = e.CastStartMs,
                castEnd = e.CastEndMs,
                targetId = e.TargetActor?.Id,
                pos = e.Pos == null ? null : new { x = e.Pos.X, y = e.Pos.Y, z = e.Pos.Z }
            }
        };
        _ = _connections.SendToNearbyJsonAsync(e.Caster.MapId, pos, msg);
    }

    private void OnCastInterrupted(CastInterrupted e)
    {
        var pos = e.Caster.Position;
        if (pos == null) return;
        var msg = new
        {
            type = "CastInterrupted",
            payload = new { casterId = e.Caster.Id, skillId = e.CastTemplate.TemplateId, reason = e.Reason }
        };
        _ = _connections.SendToNearbyJsonAsync(e.Caster.MapId, pos, msg);
    }

    private void OnGroundTargetIndicatorShown(GroundTargetIndicatorShown e)
    {
        var msg = new
        {
            type = "GroundTargetIndicator",
            payload = new
            {
                casterId = e.Caster.Id,
                skillId = e.CastTemplate.TemplateId,
                pos = new { x = e.Pos.X, y = e.Pos.Y, z = e.Pos.Z },
                radius = e.CastTemplate.Params.Radius,
                expiresAt = e.ExpiresAtMs
            }
        };
        _ = _connections.SendToNearbyJsonAsync(e.Caster.MapId, e.Pos, msg);
    }

    /// <summary>
    /// <paramref name="e"/> carries no live actor (see <see cref="SkillEffectShown"/>'s own doc comment), so
    /// <paramref name="e"/>.MapId (threaded through from the caster at each publish site) is what routes this
    /// nearby, not <c>e.Caster.MapId</c> the way every other broadcaster handler resolves it. <c>expiresAt</c>
    /// is computed here (now + the skill's authored duration) rather than carried on the event itself — same
    /// "server settles the absolute self-expiring timestamp right before it goes on the wire" treatment
    /// <see cref="OnMoveStopped"/>'s own timestamp gets — and sent alongside the raw <c>durationMs</c> too,
    /// since the client's burst visual needs the total span (to compute expand/fade progress), not just the
    /// expiry instant <see cref="OnGroundTargetIndicatorShown"/>'s static decal is content with.
    /// </summary>
    private void OnSkillEffectShown(SkillEffectShown e)
    {
        var msg = new
        {
            type = "SkillEffectShown",
            payload = new
            {
                pos = new { x = e.Pos.X, y = e.Pos.Y, z = e.Pos.Z },
                radius = e.Radius,
                color = e.Color,
                durationMs = e.DurationMs,
                expiresAt = System.DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + e.DurationMs
            }
        };
        _ = _connections.SendToNearbyJsonAsync(e.MapId, e.Pos, msg);
    }

    private void OnBuffApplied(BuffApplied e)
    {
        var pos = e.Actor.Position;
        if (pos == null) return;
        var msg = new
        {
            type = "BuffApplied",
            // statusEffect: the buff definition's own StatusEffectKind tag (Root/Fear/Charging/Slow),
            // null for a plain stat/DoT buff with none — lets the client single out a movement-control
            // effect for a distinct chip treatment without hardcoding a buffId allowlist (see
            // BuffApplied's own doc comment). power: this instance's own resolved magnitude — meaningful
            // only for Slow today (a zone-based hazard's percentage, see BuffApplied's own doc comment),
            // 1 (a no-op) for everything else.
            payload = new { actorId = e.Actor.Id, buffId = e.BuffId, stacks = e.Stacks, appliedAt = e.AppliedAtMs, expiresAt = e.ExpiresAtMs, statusEffect = e.StatusEffect?.ToString(), power = e.Power }
        };
        _ = _connections.SendToNearbyJsonAsync(e.Actor.MapId, pos, msg);
    }

    private void OnBuffExpired(BuffExpired e)
    {
        var pos = e.Actor.Position;
        if (pos == null) return;
        var msg = new
        {
            type = "BuffExpired",
            payload = new { actorId = e.Actor.Id, buffId = e.BuffId }
        };
        _ = _connections.SendToNearbyJsonAsync(e.Actor.MapId, pos, msg);
    }

    /// <summary>See <see cref="PlayerFlagChanged"/>'s own doc comment for when this fires — broadcast nearby, same as <see cref="OnBuffApplied"/>, so everyone watching sees the purple/red nameplate change on anyone, not just the player themselves.</summary>
    private void OnPlayerFlagChanged(PlayerFlagChanged e)
    {
        var pos = e.Player.Position;
        if (pos == null) return;
        var msg = new
        {
            type = "FlagStateChanged",
            payload = new { actorId = e.Player.Id, isFlagged = e.IsFlagged, isPk = e.IsPk, flagExpiresAt = e.FlagExpiresAtMs }
        };
        _ = _connections.SendToNearbyJsonAsync(e.Player.MapId, pos, msg);
    }
}
