using System;
using System.Net.WebSockets;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.Logging;

public class WebSocketHandler
{
    private readonly JwtService _jwt;
    private readonly SessionStore _sessions;
    private readonly ConnectionManager _connections;
    private readonly CharacterService _characters;
    private readonly MovementService _movement;
    private readonly CombatService _combat;
    private readonly InventoryService _inventory;
    private readonly LootService _loot;
    private readonly MerchantService _merchant;
    private readonly CraftingService _crafting;
    private readonly QuestService _quests;
    private readonly NpcInteractionService _interactions;
    private readonly GatherService _gather;
    private readonly InteractableService _interactables;
    private readonly SkillService _skills;
    private readonly ChatService _chat;
    private readonly AutoBattleService _autoBattle;
    private readonly EntityRegistry _actors;
    private readonly ILogger<WebSocketHandler> _logger;
    private readonly LevelingConfig _leveling;
    private readonly BotContactService _botContacts;

    /// <summary>
    /// Which incoming packet types mean "the player is doing something by hand" to the server-side Auto-battle driver
    /// (see <see cref="AutoBattleController.NoteManualAction"/>), checked BEFORE a packet is dispatched and before any
    /// of its cancels run. <see cref="ManualActionKind.Move"/>: the movement packets — the driver steps aside until a
    /// while after the last one. <see cref="ManualActionKind.Action"/>: everything else that starts or replaces a cast,
    /// a gather or an interaction, or leaves the map — a short hold, then the world's real state decides. Deliberately
    /// NOT here: AttackStop/CastSkillStop/GatherStop (the client sends AttackStop on every kill and selection clear;
    /// the driver heals a cancelled swing within a tick), chat, equip/use/inspect, buy/sell, quest packets, Ping — an open
    /// window or dialog does not pause Auto-battle.
    /// </summary>
    private static readonly Dictionary<string, ManualActionKind> ManualActionKinds = new()
    {
        ["MoveRequest"] = ManualActionKind.Move,
        ["MoveDir"] = ManualActionKind.Move,
        ["StopMove"] = ManualActionKind.Move,
        ["AttackStart"] = ManualActionKind.Action,
        ["CastSkillStart"] = ManualActionKind.Action,
        ["GatherStart"] = ManualActionKind.Action,
        ["PickupItem"] = ManualActionKind.Action,
        ["TalkToNpc"] = ManualActionKind.Action,
        ["InteractNpc"] = ManualActionKind.Action,
        ["OpenShop"] = ManualActionKind.Action,
        ["OpenCraft"] = ManualActionKind.Action,
        ["InteractFixture"] = ManualActionKind.Action,
        ["InteractMachinery"] = ManualActionKind.Action,
    };

    public WebSocketHandler(JwtService jwt, SessionStore sessions, ConnectionManager connections, CharacterService characters, MovementService movement, CombatService combat, InventoryService inventory, LootService loot, MerchantService merchant, CraftingService crafting, QuestService quests, NpcInteractionService interactions, GatherService gather, InteractableService interactables, SkillService skills, ChatService chat, AutoBattleService autoBattle, EntityRegistry actors, ILogger<WebSocketHandler> logger, LevelingConfig leveling, BotContactService botContacts)
    {
        _jwt = jwt;
        _sessions = sessions;
        _connections = connections;
        _characters = characters;
        _movement = movement;
        _combat = combat;
        _inventory = inventory;
        _loot = loot;
        _merchant = merchant;
        _crafting = crafting;
        _quests = quests;
        _interactions = interactions;
        _gather = gather;
        _interactables = interactables;
        _skills = skills;
        _chat = chat;
        _autoBattle = autoBattle;
        _actors = actors;
        _logger = logger;
        _leveling = leveling;
        _botContacts = botContacts;
    }

    public async Task HandleAsync(WebSocket ws)
    {
        var buffer = new byte[8192];
        var seg = new ArraySegment<byte>(buffer);
        int accountId = 0;
        string sessionId = null;
        ConnectionInfo ci = null; // set once Auth succeeds; the cleanup below needs it (null = never registered)

        try
        {
            // read first message (expect Auth)
            var result = await ws.ReceiveAsync(seg, CancellationToken.None);
            if (result.MessageType != WebSocketMessageType.Text)
            {
                await ws.CloseAsync(WebSocketCloseStatus.ProtocolError, "expected auth", CancellationToken.None);
                return;
            }

            var json = System.Text.Encoding.UTF8.GetString(buffer, 0, result.Count);
            using var doc = JsonDocument.Parse(json);
            if (!doc.RootElement.TryGetProperty("type", out var t) || t.GetString() != "Auth")
            {
                await ws.CloseAsync(WebSocketCloseStatus.PolicyViolation, "expected Auth", CancellationToken.None);
                return;
            }

            var payload = doc.RootElement.GetProperty("payload");
            string accessToken = payload.GetProperty("accessToken").GetString();
            sessionId = payload.TryGetProperty("sessionId", out var s) ? s.GetString() : null;

            var principal = _jwt.ValidateToken(accessToken);
            accountId = int.Parse(principal.FindFirst("sub").Value);
            var sess = await _sessions.GetSessionAsync(sessionId);
            if (sess == null || sess.AccountId != accountId)
            {
                var fail = new { type = "AuthResult", serverTime = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), success = false, message = "invalid session" };
                await SendJsonAsync(ws, fail);
                await ws.CloseAsync(WebSocketCloseStatus.PolicyViolation, "invalid session", CancellationToken.None);
                return;
            }

            // Account-level only: no character is selected yet, so ci.CharacterId stays 0 and no actor
            // exists. The client lists/creates characters next, then picks one via SelectCharacter —
            // that's the only place a PlayerActor gets spawned. ci.CharacterId (kept by the ConnectionManager's
            // route) is the one record of which character this connection plays.
            ci = new ConnectionInfo { Socket = ws, AccountId = accountId, CharacterId = 0, SessionId = sessionId, LastSeenMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() };
            _connections.Register(ci);

            // botReachable / botStartUrl: whether the Telegram bot can write to this player and where its Start link is (null = show no banner / no link).
            // botBlocked: the player blocked the bot (only ever true next to botReachable false): the client shows its banner at once.
            var bot = await _botContacts.GetAuthFieldsAsync(accountId);
            var ok = new { type = "AuthResult", serverTime = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), success = true, botReachable = bot.BotReachable, botBlocked = bot.BotBlocked, botStartUrl = bot.BotStartUrl };
            await _connections.SendToConnectionAsync(ci, ok);
            await _botContacts.TouchLastSeenAsync(accountId, DateTimeOffset.UtcNow); // the nudge's "away since"; a Telegram account only, never throws

            // receive loop
            while (!ws.CloseStatus.HasValue)
            {
                result = await ws.ReceiveAsync(seg, CancellationToken.None);
                if (result.MessageType == WebSocketMessageType.Close) break;
                if (_connections.IsSuperseded(ci)) break; // another connection took our character over and is closing us: nothing we send may touch the world any more
                if (result.MessageType != WebSocketMessageType.Text) continue;

                // Every packet past the initial Auth is re-validated against the session store —
                // a session revoked mid-connection (logout elsewhere, ban, TTL expiry) must not
                // keep being trusted just because the socket handshake once succeeded.
                var currentSession = await _sessions.GetSessionAsync(sessionId);
                if (currentSession == null || currentSession.AccountId != accountId)
                {
                    _logger.LogWarning("Session {sid} no longer valid; closing ws for account {aid}", sessionId, accountId);
                    await ws.CloseAsync(WebSocketCloseStatus.PolicyViolation, "session expired", CancellationToken.None);
                    break;
                }

                var msg = System.Text.Encoding.UTF8.GetString(buffer, 0, result.Count);
                try
                {
                    using var mdoc = JsonDocument.Parse(msg);
                    var mtype = mdoc.RootElement.GetProperty("type").GetString();
                    var characterId = ci.CharacterId; // read per packet from the connection's one record; 0 until a character is selected

                    // Auto-battle pause hook: enqueued here, ahead of the packet's own cancels/commands, so the
                    // single-threaded command queue arms the driver's pause before anything else of this packet runs.
                    if (characterId != 0 && mtype != null && ManualActionKinds.TryGetValue(mtype, out var manualKind))
                        _autoBattle.NoteManualAction(characterId, manualKind);

                    if (mtype == "Ping")
                    {
                        var pong = new { type = "Pong", serverTime = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() };
                        await _connections.SendToConnectionAsync(ci, pong);
                        ci.LastSeenMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                        continue;
                    }

                    if (mtype == "RequestCharacterList")
                    {
                        var list = await _characters.ListCharactersAsync(accountId);
                        await _connections.SendToConnectionAsync(ci, new { type = "CharacterList", payload = new { characters = list } });
                        continue;
                    }

                    // The two bot packets are account-level, like the character list: usable before a character is selected. Both are answered with
                    // BotReachability, and only for a Telegram account (a null answer = the account has no Telegram id: nothing is sent).
                    if (mtype == "RequestBotReachability")
                    {
                        await ReplyBotReachabilityAsync(ci, await _botContacts.GetStateAsync(accountId));
                        continue;
                    }

                    if (mtype == "ReportWriteAccess")
                    {
                        bool allowed = mdoc.RootElement.GetProperty("payload").GetProperty("allowed").GetBoolean();
                        await ReplyBotReachabilityAsync(ci, await _botContacts.ReportWriteAccessStateAsync(accountId, allowed, DateTimeOffset.UtcNow));
                        continue;
                    }

                    if (mtype == "CreateCharacter")
                    {
                        var cp0 = mdoc.RootElement.GetProperty("payload");
                        string name = cp0.GetProperty("name").GetString();
                        var createResult = await _characters.CreateCharacterAsync(accountId, name);
                        await _connections.SendToConnectionAsync(ci, new { type = "CharacterCreateResult", success = createResult.Success, message = createResult.Message, character = createResult.Character });
                        continue;
                    }

                    if (mtype == "SelectCharacter")
                    {
                        var cp = mdoc.RootElement.GetProperty("payload");
                        int newCharacterId = cp.GetProperty("characterId").GetInt32();

                        if (!await _characters.ValidateCharacterOwnershipAsync(newCharacterId, accountId))
                        {
                            await _connections.SendToConnectionAsync(ci, new { type = "CharacterSelectResult", success = false, message = "character not found" });
                            continue;
                        }

                        // The whole hand-over — let the connection's previous character go (kept running as an orphan if its
                        // Auto-battle is on, removed otherwise), route the new one here, take it over from any other connection
                        // still holding it, attach to its existing actor (an orphan, or the one that connection was playing)
                        // or load one — is CharacterService.SelectAsync. Only one character is ever active per connection;
                        // ci.CharacterId is 0 the first time this fires on a connection (no character selected yet since Auth).
                        var selectedActor = await _characters.SelectAsync(ci, newCharacterId);
                        // mapId lets the client load the right map's geometry before it ever renders —
                        // it has no other way to learn "which map is this character on" up front.
                        var mapId = selectedActor.MapId ?? WorldConfig.DefaultMap;
                        await _connections.SendToConnectionAsync(ci, new { type = "CharacterSelectResult", success = true, characterId = newCharacterId, mapId });
                        continue;
                    }

                    if (mtype == "Spawned")
                    {
                        // client says "I've appeared" — tell it about everyone already nearby
                        // (one packet per character), and tell everyone already nearby about
                        // this new arrival. The actor itself was already loaded at Auth/SelectCharacter.
                        var myPos = _movement.GetCurrentPosition(characterId);
                        if (myPos == null) continue; // actor not active (shouldn't happen — loaded at Auth/SelectCharacter)
                        var selfActor = _actors.GetActor(characterId);
                        if (selfActor == null) continue;
                        var selfPlayer = _actors.GetPlayer(characterId);

                        foreach (var nearbyId in _connections.GetNearbyCharacterIds(selfActor.MapId, myPos))
                        {
                            if (nearbyId == characterId) continue;
                            var nearbyActor = _actors.GetActor(nearbyId);
                            if (nearbyActor != null)
                            {
                                await _connections.SendToConnectionAsync(ci, PacketFactory.BuildSpawnPacket(nearbyActor, selfPlayer));
                                continue;
                            }
                            var nearbyItem = _actors.GetGroundItem(nearbyId);
                            if (nearbyItem != null)
                                await _connections.SendToConnectionAsync(ci, PacketFactory.BuildLootSpawnPacket(nearbyItem));
                        }

                        await _connections.SendToNearbyJsonAsync(selfActor.MapId, myPos, PacketFactory.BuildSpawnPacket(selfActor));

                        if (selfPlayer != null)
                        {
                            await _connections.SendToConnectionAsync(ci, PacketFactory.BuildInventoryPacket(selfPlayer));
                            await _connections.SendToConnectionAsync(ci, PacketFactory.BuildGoldPacket(selfPlayer.Gold));
                            await _connections.SendToConnectionAsync(ci, PacketFactory.BuildManaPacket(selfPlayer.Mana.Mp, selfPlayer.Mana.MaxMp));
                            var expBar = _leveling.ExpBar(selfPlayer.Level, selfPlayer.Exp);
                            await _connections.SendToConnectionAsync(ci, PacketFactory.BuildExpPacket(selfPlayer.Level, expBar.Exp, expBar.ExpToNext, _leveling.MaxLevel));
                            await _connections.SendToConnectionAsync(ci, PacketFactory.BuildQuestLogPacket(selfPlayer));
                            await _connections.SendToConnectionAsync(ci, PacketFactory.BuildAutoQuestOffersPacket(selfPlayer));
                            await _connections.SendToConnectionAsync(ci, PacketFactory.BuildSkillCatalogPacket());
                            await _connections.SendToConnectionAsync(ci, PacketFactory.BuildLearnedSkillsPacket(selfPlayer));
                            await _connections.SendToConnectionAsync(ci, PacketFactory.BuildDiscoveryLogPacket(selfPlayer));
                            await _connections.SendToConnectionAsync(ci, PacketFactory.BuildAchievementLogPacket(selfPlayer));
                            await _connections.SendToConnectionAsync(ci, PacketFactory.BuildBuffCatalogPacket());
                            // ALWAYS tells the client where Auto-battle stands (enabled:false for a fresh spawn, the running
                            // state for a character it just re-attached to), so it never has to assume OFF. Last, after
                            // the catalogs it refers to.
                            await _connections.SendToConnectionAsync(ci, PacketFactory.BuildAutoBattlePacket(selfPlayer));
                        }
                        continue;
                    }

                    if (mtype == "MoveRequest")
                    {
                        // A manual move always wins over an in-progress attack loop: cancel it
                        // defensively here rather than trusting the client to always send
                        // AttackStop first (closes the race where the auto-attack cast's next approach
                        // re-check would otherwise yank the player back toward the old target). The
                        // weapon's actual attack speed is still enforced regardless — SkillsController
                        // tracks each cast's cooldown independently of whether it ever got to resolve.
                        // Same reasoning extends to an in-progress gather channel: walking off should
                        // interrupt it rather than silently resolve later from wherever it was cancelled.
                        // A skill cast (approaching or mid-cast-bar) is cancelled the same way — moving is
                        // as much an interruption as an explicit CastSkillStop.
                        CancelChanneledActions(characterId);

                        var payload2 = mdoc.RootElement.GetProperty("payload");
                        var d = payload2.GetProperty("dest");
                        var dest = new Position(d.GetProperty("x").GetInt32(), d.GetProperty("y").GetInt32(), d.TryGetProperty("z", out var zp) ? zp.GetInt32() : 0);
                        await _movement.HandleMoveRequestAsync(characterId, dest);
                        continue;
                    }

                    if (mtype == "MoveDir")
                    {
                        // On-screen joystick: walk one bounded leg in a compass direction (0 = east/+X, 90 =
                        // south/+Y, clockwise — see MovementController.MoveInDirection); the client re-sends
                        // while the stick is held. Parsed BEFORE the cancels so a malformed packet is just
                        // dropped by the catch below instead of ending a fight for nothing (GetDouble also
                        // accepts a whole float like 90.0; any whole number is wrapped into 0..359).
                        var dirEl = mdoc.RootElement.GetProperty("payload").GetProperty("dir");
                        var dirDeg = (int)(((Math.Round(dirEl.GetDouble()) % 360.0) + 360.0) % 360.0);

                        // Same cancel-first rule as MoveRequest above (there is deliberately no "keep
                        // attacking" flag): a stick move interrupts attack, gather and cast.
                        CancelChanneledActions(characterId);
                        await _movement.HandleMoveDirAsync(characterId, dirDeg);
                        continue;
                    }

                    if (mtype == "StopMove")
                    {
                        // Joystick release: stop right where the character is. Cancels nothing — unlike
                        // MoveRequest/MoveDir it isn't a new action, just the end of the walk.
                        await _movement.StopMoveAsync(characterId);
                        continue;
                    }

                    if (mtype == "SetAutoBattle")
                    {
                        // Server-side Auto-battle toggle: { enabled: bool, skills?: [templateId...] } — idempotent;
                        // skills omitted/null keeps the previous rotation, [] means basic attack only. Parsed
                        // defensively like the neighbours (a malformed packet is dropped by the catch below).
                        // EVERY request is answered with an AutoBattleStatus carrying ack = the request's clientTime.
                        var abPayload = mdoc.RootElement.GetProperty("payload");
                        var abEnabled = abPayload.GetProperty("enabled").GetBoolean();
                        List<int> abSkills = null;
                        if (abPayload.TryGetProperty("skills", out var abSkillsEl) && abSkillsEl.ValueKind == JsonValueKind.Array)
                        {
                            abSkills = new List<int>();
                            foreach (var skillEl in abSkillsEl.EnumerateArray())
                                if (skillEl.ValueKind == JsonValueKind.Number && skillEl.TryGetInt32(out var abSkillId)) abSkills.Add(abSkillId);
                        }
                        long? abAck = mdoc.RootElement.TryGetProperty("clientTime", out var abTimeEl) && abTimeEl.ValueKind == JsonValueKind.Number && abTimeEl.TryGetInt64(out var abTime) ? abTime : null;

                        if (_actors.GetPlayer(characterId) == null)
                            // No live actor (no character selected yet, or it is being torn down): nothing to drive, but never leave the request unanswered.
                            await _connections.SendToConnectionAsync(ci, PacketFactory.BuildAutoBattlePacket(false, AutoBattleController.StatusStopped, AutoBattleController.ReasonError, null, ack: abAck));
                        else
                            await _autoBattle.SetAutoBattleAsync(characterId, abEnabled, abSkills, abAck);
                        continue;
                    }

                    if (mtype == "AttackStart")
                    {
                        // Same "one channeled action at a time" rule MoveRequest enforces in the other
                        // direction — can't be mid-gather/mid-cast and also swinging.
                        _gather.CancelGather(characterId);
                        _skills.CancelCast(characterId);
                        var payload3 = mdoc.RootElement.GetProperty("payload");
                        int targetId = payload3.GetProperty("targetId").GetInt32();
                        bool force = payload3.TryGetProperty("force", out var forceEl) && forceEl.GetBoolean();
                        await _combat.HandleAttackStartAsync(characterId, targetId, force);
                        continue;
                    }

                    if (mtype == "AttackStop")
                    {
                        _combat.CancelAttack(characterId);
                        continue;
                    }

                    if (mtype == "GatherStart")
                    {
                        // Same "one channeled action at a time" rule in the other direction.
                        _combat.CancelAttack(characterId);
                        _skills.CancelCast(characterId);
                        var p = mdoc.RootElement.GetProperty("payload");
                        int nodeId = p.GetProperty("objectId").GetInt32();
                        await _gather.GatherStartAsync(characterId, nodeId);
                        continue;
                    }

                    if (mtype == "GatherStop")
                    {
                        _gather.CancelGather(characterId);
                        continue;
                    }

                    if (mtype == "CastSkillStart")
                    {
                        // Same "one channeled action at a time" rule AttackStart/GatherStart already enforce
                        // against each other.
                        _combat.CancelAttack(characterId);
                        _gather.CancelGather(characterId);
                        var p = mdoc.RootElement.GetProperty("payload");
                        int skillId = p.GetProperty("skillId").GetInt32();
                        int? targetId = p.TryGetProperty("targetId", out var targetEl) && targetEl.ValueKind != JsonValueKind.Null ? targetEl.GetInt32() : (int?)null;
                        Position pos = null;
                        if (p.TryGetProperty("pos", out var posEl) && posEl.ValueKind != JsonValueKind.Null)
                            pos = new Position(posEl.GetProperty("x").GetInt32(), posEl.GetProperty("y").GetInt32(), posEl.TryGetProperty("z", out var pz) ? pz.GetInt32() : 0);
                        bool skillForce = p.TryGetProperty("force", out var skillForceEl) && skillForceEl.GetBoolean();
                        await _skills.HandleCastStartAsync(characterId, skillId, targetId, pos, skillForce);
                        continue;
                    }

                    if (mtype == "CastSkillStop")
                    {
                        _skills.CancelCast(characterId);
                        continue;
                    }

                    if (mtype == "ChatMessage")
                    {
                        // Unlike MoveRequest/AttackStart/GatherStart/CastSkillStart, chatting doesn't
                        // interrupt whatever the player's currently doing — no CancelAttack/CancelGather/
                        // CancelCast here, same as Ping.
                        var p0 = mdoc.RootElement.GetProperty("payload");
                        string text = p0.GetProperty("text").GetString();
                        await _chat.SendMessageAsync(characterId, text);
                        continue;
                    }

                    if (mtype == "InteractFixture" || mtype == "InteractMachinery")
                    {
                        var p = mdoc.RootElement.GetProperty("payload");
                        int objectId = p.GetProperty("objectId").GetInt32();
                        await _interactables.InteractAsync(characterId, objectId);
                        continue;
                    }

                    if (mtype == "EquipItem")
                    {
                        var p = mdoc.RootElement.GetProperty("payload");
                        int itemId = p.GetProperty("objectId").GetInt32();
                        await _inventory.EquipItemAsync(characterId, itemId);
                        continue;
                    }

                    if (mtype == "UseItem")
                    {
                        var p = mdoc.RootElement.GetProperty("payload");
                        int itemId = p.GetProperty("objectId").GetInt32();
                        await _inventory.UseItemAsync(characterId, itemId);
                        continue;
                    }

                    if (mtype == "InspectItem")
                    {
                        var p = mdoc.RootElement.GetProperty("payload");
                        int itemId = p.GetProperty("objectId").GetInt32();
                        await _inventory.InspectItemAsync(characterId, itemId);
                        continue;
                    }

                    if (mtype == "UnequipItem")
                    {
                        var p = mdoc.RootElement.GetProperty("payload");
                        if (Enum.TryParse<EquipSlot>(p.GetProperty("slot").GetString(), out var slot))
                            await _inventory.UnequipItemAsync(characterId, slot);
                        continue;
                    }

                    if (mtype == "PickupItem")
                    {
                        var p = mdoc.RootElement.GetProperty("payload");
                        int groundItemId = p.GetProperty("objectId").GetInt32();
                        await _loot.PickupItemAsync(characterId, groundItemId);
                        continue;
                    }

                    if (mtype == "OpenShop")
                    {
                        var p = mdoc.RootElement.GetProperty("payload");
                        int merchantId = p.GetProperty("merchantId").GetInt32();
                        await _merchant.OpenShopAsync(characterId, merchantId);
                        continue;
                    }

                    if (mtype == "BuyItem")
                    {
                        var p = mdoc.RootElement.GetProperty("payload");
                        int merchantId = p.GetProperty("merchantId").GetInt32();
                        int templateId = p.GetProperty("templateId").GetInt32();
                        int count = p.GetProperty("count").GetInt32();
                        await _merchant.BuyItemAsync(characterId, merchantId, templateId, count);
                        continue;
                    }

                    if (mtype == "SellItem")
                    {
                        var p = mdoc.RootElement.GetProperty("payload");
                        int merchantId = p.GetProperty("merchantId").GetInt32();
                        int itemId = p.GetProperty("objectId").GetInt32();
                        int count = p.GetProperty("count").GetInt32();
                        await _merchant.SellItemAsync(characterId, merchantId, itemId, count);
                        continue;
                    }

                    if (mtype == "OpenCraft")
                    {
                        var p = mdoc.RootElement.GetProperty("payload");
                        int npcId = p.GetProperty("npcId").GetInt32();
                        await _crafting.OpenCraftAsync(characterId, npcId);
                        continue;
                    }

                    if (mtype == "CraftItem")
                    {
                        var p = mdoc.RootElement.GetProperty("payload");
                        int npcId = p.GetProperty("npcId").GetInt32();
                        int recipeId = p.GetProperty("recipeId").GetInt32();
                        await _crafting.CraftItemAsync(characterId, npcId, recipeId);
                        continue;
                    }

                    if (mtype == "TalkToNpc")
                    {
                        var p = mdoc.RootElement.GetProperty("payload");
                        int npcId = p.GetProperty("npcId").GetInt32();
                        int? questId = p.TryGetProperty("questId", out var qEl) && qEl.ValueKind != JsonValueKind.Null ? qEl.GetInt32() : (int?)null;
                        await _quests.TalkToNpcAsync(characterId, npcId, questId);
                        continue;
                    }

                    if (mtype == "InteractNpc")
                    {
                        var p = mdoc.RootElement.GetProperty("payload");
                        int npcId = p.GetProperty("npcId").GetInt32();
                        await _interactions.InteractAsync(characterId, npcId);
                        continue;
                    }

                    if (mtype == "AcceptQuest")
                    {
                        var p = mdoc.RootElement.GetProperty("payload");
                        int npcId = p.GetProperty("npcId").GetInt32();
                        int questId = p.GetProperty("questId").GetInt32();
                        await _quests.AcceptQuestAsync(characterId, npcId, questId);
                        continue;
                    }

                    if (mtype == "AcceptAutoQuest")
                    {
                        var p = mdoc.RootElement.GetProperty("payload");
                        int questId = p.GetProperty("questId").GetInt32();
                        await _quests.AcceptAutoQuestAsync(characterId, questId);
                        continue;
                    }

                    if (mtype == "TurnInQuest")
                    {
                        var p = mdoc.RootElement.GetProperty("payload");
                        int npcId = p.GetProperty("npcId").GetInt32();
                        int questId = p.GetProperty("questId").GetInt32();
                        await _quests.TurnInQuestAsync(characterId, npcId, questId);
                        continue;
                    }

                    if (mtype == "CancelQuest")
                    {
                        var p = mdoc.RootElement.GetProperty("payload");
                        int questId = p.GetProperty("questId").GetInt32();
                        await _quests.CancelQuestAsync(characterId, questId);
                        continue;
                    }

                    _logger.LogDebug("ws msg from acc {aid} char {cid}: {msg}", accountId, characterId, msg);
                }
                catch (Exception e)
                {
                    // Any exception thrown while handling a single message (malformed payload,
                    // missing property, etc.) must not kill the whole connection — that silently
                    // despawns the player and looks to the client like the game just froze.
                    _logger.LogWarning(e, "Bad message from ws acc {aid} char {cid}: {msg}", accountId, ci.CharacterId, e.Message);
                }
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning("ws handler error: {0}", ex.Message);
            try
            {
                var fail = new { type = "AuthResult", serverTime = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), success = false, message = "auth failed" };
                await SendJsonAsync(ws, fail);
            }
            catch { }
        }
        finally
        {
            // Forget this connection and close its socket; if — and only if — it still owned its character's route, the
            // actor is detached: kept running as an orphan when its Auto-battle is on (a SetAutoBattle(false) sent just
            // before the close is ordered ahead of the detach by the single command queue), otherwise removed with its
            // attack/cast/gather cancelled, the despawn published and its state flushed. A connection that was superseded
            // (taken over by a newer one — the Godot client's auto-reconnect re-uses the session id, so that is the common
            // case, not a corner) leaves the actor strictly alone. Never registered (failed Auth): nothing to do.
            if (ci != null)
            {
                await _characters.DisconnectAsync(ws, ci);
                await _botContacts.TouchLastSeenAsync(accountId, DateTimeOffset.UtcNow);
            }
        }
    }

    /// <summary>The "walking away ends every channeled action" cancel: attack loop, gather channel, skill cast (in that order). Shared by <c>MoveRequest</c> and <c>MoveDir</c>; the handlers that cancel only the OTHER two actions (AttackStart/GatherStart/CastSkillStart) deliberately stay inline.</summary>
    private void CancelChanneledActions(int characterId)
    {
        _combat.CancelAttack(characterId);
        _gather.CancelGather(characterId);
        _skills.CancelCast(characterId);
    }

    private Task ReplyBotReachabilityAsync(ConnectionInfo ci, BotReachState? state) =>
        state == null ? Task.CompletedTask : _connections.SendToConnectionAsync(ci, PacketFactory.BuildBotReachabilityPacket(state.Reachable, state.Blocked));

    private static async Task SendJsonAsync(WebSocket ws, object obj)
    {
        var json = JsonSerializer.Serialize(obj);
        var buf = System.Text.Encoding.UTF8.GetBytes(json);
        await ws.SendAsync(new ArraySegment<byte>(buf), WebSocketMessageType.Text, true, CancellationToken.None);
    }
}
