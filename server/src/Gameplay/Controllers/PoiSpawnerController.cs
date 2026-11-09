using System.Collections.Generic;
using System.Linq;
using Microsoft.Extensions.Logging;

/// <summary>
/// Gameplay-owned policy for the map's monster "points of interest" — the corner camps that go beyond
/// any other wildlife placed across the same zones. Each POI
/// gets its own respawn/behavior mechanic instead of the plain per-monster timer every other NPC uses:
/// <list type="bullet">
/// <item><b>Wave camp</b> (<see cref="SpawnWaveCamp"/>) — a fixed roster where every kill schedules that
/// same monster's own reinforcement after a delay (an ordinary respawn, just camp-tracked instead of
/// <see cref="NpcController"/>'s default timer), but every few kills also rushes some of the camp's
/// *other* currently-dead members back early — the more the camp is fought over, the faster it refills.</item>
/// <item><b>Pack ambush</b> (<see cref="SpawnPackAmbush"/>) — a fixed roster that shares aggro (hitting
/// one alerts nearby idle packmates, see <see cref="OnActorDamaged"/>) and only respawns as a whole once
/// every member is dead — a half-cleared pack stays half-cleared until it's finished off.</item>
/// <item><b>Guarded boss</b> (<see cref="SpawnGuardedBoss"/>) — a boss with its own long
/// <see cref="PoiSpawnerParams.RespawnMs"/> (see <see cref="OnActorDied"/>'s boss branch) plus a guard
/// roster that only respawns while the boss is alive; kill the boss and its guards stay dead until it
/// returns, then the camp repopulates around it.</item>
/// <item><b>Scatter</b> (<see cref="SpawnScatter"/>) — no shared roster at all; each monster respawns
/// entirely on its own, after its row's own <see cref="PoiSpawnerParams.RespawnMs"/> (see
/// <see cref="OnSoloMemberDied"/>).</item>
/// </list>
/// Deliberately separate from <see cref="NpcController"/> (which owns ordinary spawn/despawn/respawn
/// lifecycle) — same single-responsibility split as <see cref="NpcBehaviorController"/>, so camp policy
/// and lifecycle policy change independently. Reuses <see cref="NpcController.Spawn"/>/
/// <see cref="NpcController.Respawn"/> for the actual entity creation/reset rather than duplicating
/// <see cref="EntityRegistry"/> access itself. Fully synchronous/self-scheduling like every other
/// Gameplay controller — no async, no per-tick "iterate everything" loop.
/// </summary>
public class PoiSpawnerController
{
    private readonly EntityRegistry _entities;
    private readonly NpcController _npcs;
    private readonly TickScheduler _scheduler;
    private readonly TickClock _clock;
    private readonly EffectsController _effects;
    private readonly AggroController _aggro;
    private readonly ILogger<PoiSpawnerController> _logger;
    private int _nextSpawnerId = 1;

    private class WaveCamp
    {
        public readonly List<int> MemberIds = new();
        public int SurgeSize;
        public int KillsPerSurge;
        public long ReinforcementDelayMs;
        public int KillsSinceSurge;
    }

    private class Pack
    {
        public long RespawnMs;
        public double AlertRadius;
        public readonly List<int> MemberIds = new();
        public int AliveCount;
        // Morale break (0 threshold = off, the default — see PoiSpawnerParams.PackMoraleThreshold).
        public double MoraleThreshold;
        public long BreakMs;
        public bool Broken;
        public Position LastAttackerPosition; // updated on every hit in OnActorDamaged; read once morale breaks, since OnPackMemberDied (via ActorDied) has no attacker of its own
    }

    private class BossLair
    {
        public int BossId;
        public readonly List<int> GuardIds = new();
        public long GuardRespawnMs;
        public long BossRespawnMs;
        public bool BossAlive = true;
    }

    /// <summary>Scatter's per-row respawn delay — no roster, just "how long until this one comes back" for whichever single member died.</summary>
    private class SoloRespawn
    {
        public long RespawnMs;
    }

    private readonly Dictionary<int, WaveCamp> _wavesBySpawnerId = new();
    private readonly Dictionary<int, Pack> _packsBySpawnerId = new();
    private readonly Dictionary<int, BossLair> _lairsByGuardSpawnerId = new();
    private readonly Dictionary<int, BossLair> _lairsByBossId = new();
    private readonly Dictionary<int, SoloRespawn> _soloBySpawnerId = new();

    public PoiSpawnerController(EntityRegistry entities, NpcController npcs, TickScheduler scheduler, TickClock clock,
        EffectsController effects, AggroController aggro, GameEventBus events, ILogger<PoiSpawnerController> logger)
    {
        _entities = entities;
        _npcs = npcs;
        _scheduler = scheduler;
        _clock = clock;
        _effects = effects;
        _aggro = aggro;
        _logger = logger;

        events.Subscribe<ActorDied>(OnActorDied);
        events.Subscribe<ActorRespawned>(OnActorRespawned);
        events.Subscribe<ActorDamaged>(OnActorDamaged);
    }

    /// <summary>
    /// Sets up every authored POI camp — reads <see cref="GameData.GetPoiSpawners"/> (the "PointsOfInterest"
    /// Google Sheet tab, synced like every other balance table) and dispatches each row to
    /// <see cref="SpawnWaveCamp"/>/<see cref="SpawnPackAmbush"/>/<see cref="SpawnGuardedBoss"/> by its
    /// <see cref="PoiSpawnerKind"/> — which zone gets which mechanic (and its tuning numbers) is config,
    /// not code, same as every other spawn table in this game. Call once at startup, after
    /// <see cref="NpcController.SpawnFlavorNpcs"/> (needs
    /// <see cref="GameData.Load"/> and <see cref="MapData.Load"/> to have already run). <paramref name="mapIdOverride"/> is test-only, same rationale as <see cref="NpcController.Spawn"/>'s.
    /// </summary>
    public void SpawnPointsOfInterest(string mapIdOverride = null)
    {
        foreach (var t in GameData.GetPoiSpawners())
        {
            var mapId = mapIdOverride ?? t.LocationMapId;
            switch (t.Kind)
            {
                case PoiSpawnerKind.WaveCamp:
                    SpawnWaveCamp(mapId, t.ZoneName, GameData.GetNpc(t.TemplateId), t.Params.Population, t.Params.SurgeSize, t.Params.KillsPerSurge, t.Params.ReinforcementDelayMs);
                    break;
                case PoiSpawnerKind.PackAmbush:
                    SpawnPackAmbush(mapId, t.ZoneName, GameData.GetNpc(t.TemplateId), t.Params.PackSize, t.Params.PackRespawnMs, t.Params.AlertRadius, t.Params.PackMoraleThreshold, t.Params.PackBreakMs);
                    break;
                case PoiSpawnerKind.GuardedBoss:
                    SpawnGuardedBoss(mapId, t.ZoneName, GameData.GetNpc(t.TemplateId), t.Params.GuardCount, GameData.GetNpc(t.Params.BossTemplateId), t.Params.GuardRespawnMs, t.Params.RespawnMs);
                    break;
                case PoiSpawnerKind.Scatter:
                    SpawnScatter(mapId, t.ZoneName, GameData.GetNpc(t.TemplateId), t.Params.Population, t.Params.RespawnMs);
                    break;
            }
        }
    }

    /// <summary>
    /// Spawns a fixed roster of <paramref name="population"/> <paramref name="template"/> monsters in
    /// <paramref name="zoneName"/>. A normal kill schedules that same monster's own reinforcement after
    /// <paramref name="reinforcementDelayMs"/> (see <see cref="OnWaveMemberDied"/>) — but every
    /// <paramref name="killsPerSurge"/> kills camp-wide also rushes up to <paramref name="surgeSize"/> of
    /// the camp's *other* currently-dead members back immediately, ahead of their own timer, so a camp
    /// under sustained pressure refills faster than one left alone. Always reuses the roster's own fixed
    /// <see cref="NpcActor"/> instances via <see cref="NpcController.Respawn"/> rather than ever spawning
    /// new ones — <see cref="EntityRegistry"/> never removes a dead NPC (it resets "in place" on respawn,
    /// see its class doc comment), so repeatedly creating fresh instances here would leak a growing pile
    /// of permanently-dead husks over a long-running server. No-ops (logs a warning) if the map or zone
    /// isn't loaded, same as <see cref="NpcController.ResolveZoneSpawns"/> bailing to its fallback.
    /// </summary>
    public void SpawnWaveCamp(string mapId, string zoneName, NpcTemplate template, int population, int surgeSize, int killsPerSurge, long reinforcementDelayMs)
    {
        if (MapData.GetZoneByName(mapId, zoneName) == null)
        {
            _logger.LogWarning("PoiSpawnerController: zone '{Zone}' not found, skipping wave camp", zoneName);
            return;
        }

        var spawnerId = _nextSpawnerId++;
        var camp = new WaveCamp { SurgeSize = surgeSize, KillsPerSurge = killsPerSurge, ReinforcementDelayMs = reinforcementDelayMs };
        _wavesBySpawnerId[spawnerId] = camp;

        for (var i = 0; i < population; i++)
        {
            var pos = MapData.RandomPointInZone(mapId, zoneName);
            if (pos == null) continue;
            var npc = _npcs.Spawn(template, pos, mapId, MapData.GetZoneByName(mapId, zoneName));
            npc.SpawnerId = spawnerId;
            camp.MemberIds.Add(npc.Id);
        }
    }

    /// <summary>
    /// Spawns a fixed pack of <paramref name="packSize"/> <paramref name="template"/> monsters in
    /// <paramref name="zoneName"/> that share aggro (damaging one alerts idle packmates within
    /// <paramref name="alertRadius"/>, see <see cref="OnActorDamaged"/>) and only respawn once the whole
    /// pack is dead, together, after <paramref name="packRespawnMs"/>. If <paramref name="moraleThreshold"/>
    /// is above 0, the pack also breaks early — once its living ratio drops to/below that threshold, every
    /// surviving member flees the last attacker's position for <paramref name="breakMs"/> instead of
    /// fighting on (see <see cref="TryBreakMorale"/>); 0 (the default) leaves the pack fighting to the last
    /// member, same as before this existed.
    /// </summary>
    public void SpawnPackAmbush(string mapId, string zoneName, NpcTemplate template, int packSize, long packRespawnMs, double alertRadius, double moraleThreshold = 0, long breakMs = 0)
    {
        if (MapData.GetZoneByName(mapId, zoneName) == null)
        {
            _logger.LogWarning("PoiSpawnerController: zone '{Zone}' not found, skipping pack ambush", zoneName);
            return;
        }

        var spawnerId = _nextSpawnerId++;
        var pack = new Pack { RespawnMs = packRespawnMs, AlertRadius = alertRadius, MoraleThreshold = moraleThreshold, BreakMs = breakMs };
        _packsBySpawnerId[spawnerId] = pack;

        for (var i = 0; i < packSize; i++)
        {
            var pos = MapData.RandomPointInZone(mapId, zoneName);
            if (pos == null) continue;
            var npc = _npcs.Spawn(template, pos, mapId, MapData.GetZoneByName(mapId, zoneName));
            npc.SpawnerId = spawnerId;
            pack.MemberIds.Add(npc.Id);
        }
        pack.AliveCount = pack.MemberIds.Count;
    }

    /// <summary>Spawns a boss at <paramref name="zoneName"/>'s centroid — its own <paramref name="bossRespawnMs"/> handles its timed respawn (see <see cref="OnActorDied"/>'s boss branch; the boss gets its own <see cref="NpcActor.SpawnerId"/> purely so <see cref="NpcController.HandleDeath"/> backs off in favor of that, same as every other spawner-owned NPC) — guarded by <paramref name="guardCount"/> <paramref name="guardTemplate"/> monsters that only respawn (after <paramref name="guardRespawnMs"/> each) while the boss is alive. Kill the boss and any guard that dies afterward stays down until the boss itself respawns (<see cref="OnActorRespawned"/>), at which point the whole camp repopulates around it.</summary>
    public void SpawnGuardedBoss(string mapId, string zoneName, NpcTemplate guardTemplate, int guardCount, NpcTemplate bossTemplate, long guardRespawnMs, long bossRespawnMs)
    {
        if (MapData.GetZoneByName(mapId, zoneName) == null)
        {
            _logger.LogWarning("PoiSpawnerController: zone '{Zone}' not found, skipping guarded boss", zoneName);
            return;
        }

        var bossPos = MapData.GetZoneCentroid(mapId, zoneName);
        if (bossPos == null) return;
        var boss = _npcs.Spawn(bossTemplate, bossPos, mapId, MapData.GetZoneByName(mapId, zoneName));

        var spawnerId = _nextSpawnerId++;
        var lair = new BossLair { BossId = boss.Id, GuardRespawnMs = guardRespawnMs, BossRespawnMs = bossRespawnMs };
        _lairsByGuardSpawnerId[spawnerId] = lair;
        _lairsByBossId[boss.Id] = lair;
        boss.SpawnerId = _nextSpawnerId++; // a spawnerId of its own, unused by any dict here — its only job is making NpcController.HandleDeath back off

        for (var i = 0; i < guardCount; i++)
        {
            var pos = MapData.RandomPointInZone(mapId, zoneName);
            if (pos == null) continue;
            var guard = _npcs.Spawn(guardTemplate, pos, mapId, MapData.GetZoneByName(mapId, zoneName));
            guard.SpawnerId = spawnerId;
            lair.GuardIds.Add(guard.Id);
        }
    }

    /// <summary>
    /// Scatters <paramref name="population"/> <paramref name="template"/> monsters once across
    /// <paramref name="zoneName"/> — no shared roster, so each one respawns entirely on its own after
    /// <paramref name="respawnMs"/> (see <see cref="OnSoloMemberDied"/>), same as any other camp-less
    /// monster (e.g. a plain <c>NpcController.Spawn</c>) except the respawn delay is this
    /// row's own instead of <c>NpcController</c>'s fixed default. This is the generic, data-driven
    /// equivalent of that hardcoded ambient-wildlife scatter — a new location gets its own flavor monsters
    /// spread through open space (not just clustered at POI camp markers) purely from a "PointsOfInterest"
    /// sheet row, no NpcController code change.
    /// </summary>
    public void SpawnScatter(string mapId, string zoneName, NpcTemplate template, int population, long respawnMs)
    {
        if (MapData.GetZoneByName(mapId, zoneName) == null)
        {
            _logger.LogWarning("PoiSpawnerController: zone '{Zone}' not found, skipping scatter", zoneName);
            return;
        }

        var spawnerId = _nextSpawnerId++;
        _soloBySpawnerId[spawnerId] = new SoloRespawn { RespawnMs = respawnMs };

        for (var i = 0; i < population; i++)
        {
            var pos = MapData.RandomPointInZone(mapId, zoneName);
            if (pos == null) continue;
            var npc = _npcs.Spawn(template, pos, mapId, MapData.GetZoneByName(mapId, zoneName));
            npc.SpawnerId = spawnerId;
        }
    }

    /// <summary>
    /// Routes a spawner-owned NPC's death to whichever camp owns it — the boss itself (tracked separately,
    /// keyed by its own id rather than a <see cref="NpcActor.SpawnerId"/>) flips <see cref="BossLair.BossAlive"/>
    /// off and schedules its own respawn on <see cref="BossLair.BossRespawnMs"/>, same single-target pattern
    /// as <see cref="OnSoloMemberDied"/>. A Pack death is deliberately NOT handled here — see
    /// <see cref="OnActorDamaged"/>, which reacts to the same kill but carries the attacker
    /// <see cref="TryBreakMorale"/> needs, and fires first for it anyway.
    /// </summary>
    private void OnActorDied(ActorDied e)
    {
        var n = e.Actor;

        if (_lairsByBossId.TryGetValue(n.Id, out var lairByBoss))
        {
            lairByBoss.BossAlive = false;
            var bossId = n.Id;
            var respawnTick = _clock.CurrentTick + TickMath.ToTicks(lairByBoss.BossRespawnMs, _clock.TickLengthMs);
            _scheduler.Schedule(respawnTick, () =>
            {
                if (_entities.GetNpc(bossId)?.IsDead() == true) _npcs.Respawn(bossId);
            });
            return;
        }

        if (n.SpawnerId is not int spawnerId) return;

        if (_wavesBySpawnerId.TryGetValue(spawnerId, out var camp)) { OnWaveMemberDied(camp, n.Id); return; }
        if (_lairsByGuardSpawnerId.TryGetValue(spawnerId, out var lair)) { OnGuardDied(lair, n.Id); return; }
        if (_soloBySpawnerId.TryGetValue(spawnerId, out var solo)) OnSoloMemberDied(solo, n.Id);
    }

    private void OnSoloMemberDied(SoloRespawn solo, int deadId)
    {
        var respawnTick = _clock.CurrentTick + TickMath.ToTicks(solo.RespawnMs, _clock.TickLengthMs);
        _scheduler.Schedule(respawnTick, () =>
        {
            if (_entities.GetNpc(deadId)?.IsDead() == true) _npcs.Respawn(deadId);
        });
    }

    private void OnWaveMemberDied(WaveCamp camp, int deadId)
    {
        camp.KillsSinceSurge++;

        var reinforceTick = _clock.CurrentTick + TickMath.ToTicks(camp.ReinforcementDelayMs, _clock.TickLengthMs);
        _scheduler.Schedule(reinforceTick, () =>
        {
            if (_entities.GetNpc(deadId)?.IsDead() == true) _npcs.Respawn(deadId);
        });

        if (camp.KillsSinceSurge < camp.KillsPerSurge) return;
        camp.KillsSinceSurge = 0;

        // Rush up to SurgeSize of the camp's other currently-dead members back early, ahead of their own
        // pending reinforcement timer above — deadId itself is excluded, it's already scheduled.
        var toRush = camp.MemberIds.Where(id => id != deadId)
            .Select(id => _entities.GetNpc(id))
            .Where(n => n != null && n.IsDead())
            .Take(camp.SurgeSize);
        foreach (var n in toRush) _npcs.Respawn(n.Id);
    }

    private void OnPackMemberDied(Pack pack)
    {
        pack.AliveCount--;
        if (pack.AliveCount > 0)
        {
            TryBreakMorale(pack); // survivors keep fighting/wandering until the whole pack is wiped, unless this drops them below morale first
            return;
        }

        pack.Broken = false; // next generation starts unbroken
        var respawnTick = _clock.CurrentTick + TickMath.ToTicks(pack.RespawnMs, _clock.TickLengthMs);
        _scheduler.Schedule(respawnTick, () =>
        {
            foreach (var id in pack.MemberIds) _npcs.Respawn(id);
            pack.AliveCount = pack.MemberIds.Count;
        });
    }

    /// <summary>
    /// Once <paramref name="pack"/>'s living ratio drops to/below <see cref="Pack.MoraleThreshold"/> (a
    /// no-op while it's 0, the default), every surviving member breaks off combat and flees
    /// <see cref="Pack.LastAttackerPosition"/> for <see cref="Pack.BreakMs"/> — via
    /// <see cref="EffectsController.ApplyFearFromPosition"/> (not the actor-sourced
    /// <see cref="EffectsController.ApplyBuffByDuration"/> a single hit's Fear uses — see
    /// <see cref="CombatController.ApplyFearIfInflicted"/> — since whichever attacker tipped the pack's
    /// morale threshold may be long gone by the time it actually breaks), triggered here by roster losses
    /// instead of a template's <see cref="NpcTemplate.InflictsFearMs"/>. Fires at most once per pack "life" (
    /// <see cref="Pack.Broken"/> resets on a full-wipe respawn) — a pack that's already broken doesn't
    /// re-flee every further kill.
    /// </summary>
    private void TryBreakMorale(Pack pack)
    {
        if (pack.MoraleThreshold <= 0 || pack.Broken) return;
        if ((double)pack.AliveCount / pack.MemberIds.Count > pack.MoraleThreshold) return;

        pack.Broken = true;

        foreach (var id in pack.MemberIds)
        {
            var member = _entities.GetNpc(id);
            if (member == null || member.IsDead()) continue;

            _effects.ApplyFearFromPosition(member, pack.LastAttackerPosition, pack.BreakMs);
        }
    }

    private void OnGuardDied(BossLair lair, int guardId)
    {
        if (!lair.BossAlive) return; // stays dead until the boss itself respawns (see OnActorRespawned)

        var respawnTick = _clock.CurrentTick + TickMath.ToTicks(lair.GuardRespawnMs, _clock.TickLengthMs);
        _scheduler.Schedule(respawnTick, () =>
        {
            if (lair.BossAlive) _npcs.Respawn(guardId); // re-check: the boss may have died again while this was pending
        });
    }

    private void OnActorRespawned(ActorRespawned e)
    {
        if (!_lairsByBossId.TryGetValue(e.Actor.Id, out var lair)) return;
        lair.BossAlive = true;

        foreach (var guardId in lair.GuardIds)
        {
            var guard = _entities.GetNpc(guardId);
            if (guard != null && guard.IsDead()) _npcs.Respawn(guardId);
        }
    }

    /// <summary>
    /// Two pack-only reactions to a hit, both keyed off <see cref="NpcActor.SpawnerId"/>: on a killing blow
    /// (<see cref="ActorDamaged.TargetDied"/>), routes to <see cref="OnPackMemberDied"/> directly — NOT via
    /// <see cref="OnActorDied"/> (see its doc comment) — since this event is the only one carrying
    /// <see cref="ActorDamaged.Attacker"/>, which <see cref="TryBreakMorale"/> needs as the flee source, and
    /// it fires before <see cref="ActorDied"/> for the same kill (<see cref="NpcController.HandleDeath"/>
    /// publishes the death from inside its own <see cref="ActorDamaged"/> handler, nested inside this same
    /// publish). Otherwise (a non-lethal hit), wakes any nearby idle (not already fighting) packmate onto
    /// the same attacker — <paramref name="e"/>'s own target already retaliates on its own via its normal
    /// <see cref="WanderBehavior.OnDamaged"/>/<see cref="AttackBehavior"/> path, so this only handles the
    /// *other* members.
    /// </summary>
    private void OnActorDamaged(ActorDamaged e)
    {
        if (e.Target is not NpcActor n || n.SpawnerId is not int spawnerId) return;
        if (!_packsBySpawnerId.TryGetValue(spawnerId, out var pack)) return;

        if (e.Attacker != null) pack.LastAttackerPosition = e.Attacker.Position;

        if (e.TargetDied)
        {
            OnPackMemberDied(pack);
            return;
        }
        if (e.Attacker == null) return; // nothing to alert toward without a live attacker

        var mates = pack.MemberIds.Select(_entities.GetNpc).OfType<NpcActor>();
        _aggro.AlertAllies(mates, n, e.Attacker, pack.AlertRadius);
    }
}
