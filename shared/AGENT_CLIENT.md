# Headless client (`headlessClient/`)

A headless WebMmorpg client, built to be driven by an agent instead of a human at a browser. It speaks
the exact same protocol the real client (`clientJS/`) does — REST auth, then the `/ws` JSON packet
protocol (`server/src/Network/WebSocketHandler.cs`/`PacketFactory.cs`) — and exposes that as an MCP
server, so an agent can play the game as a genuine player: same commands, same information (only what a
real client's packets tell it), no reading server source or `server/src/Data/config/*.json` to shortcut
understanding the world.

## Why it's `shared/`-adjacent

It sits alongside `shared/BattleSystem`/`shared/GameData.Contracts` conceptually (a third thing both the
server and a client — real or headless — have to agree on: the wire protocol), even though it lives at
the repo root (`headlessClient/`) as its own Node project, separate from the C# solution.

## Parts (loosely coupled, mirroring the real client's own model/controller split)

- **Auth** (`src/authClient.js`) — fully automatic, one account per `agentId`. First run for a given
  `agentId` mints a random local test account and persists it to `.agent-accounts/<agentId>.json`
  (gitignored); every later run for that id logs into the same account, same as a real player staying
  logged in. No credentials ever asked for or typed.
- **Transport** (`src/connection.js`) — raw WebSocket connection to `ws://localhost:5000/ws` (override with `WEBMMORPG_WS_URL` / `WEBMMORPG_HTTP_BASE`), same
  `{type, payload}` envelope and ping cadence as `clientJS/src/net/networkClient.js`.
- **World model** (`src/worldModel.js`) — the agent's own copy of "what a player's client would know":
  own hp/mana/gold/position/map, every nearby entity keyed by `objectId` (NPCs, players, loot, resource
  nodes, fixtures, machinery), inventory, quest log, skill catalog, open shop/dialogue
  state. Built *only* from packets received — never from a server-side lookup. Unrecognized packet types
  still land in a `lastEvents` ring buffer rather than being silently dropped.
- **Commands** (`src/commands.js`) — the exact outgoing shape for every command a player has access to
  (move, attack, gather, cast a skill, interact, equip/inspect/unequip/pick up an item, shop, talk to an
  NPC, accept/turn in/cancel a quest), read straight from `WebSocketHandler.cs`'s own switch —
  this *is* the player's command vocabulary, not a subset invented for testing.
- **Orchestrator** (`src/agentClient.js`) — auth → connect → `Auth` → character list/auto-create/select
  → `Spawned` (the same bootstrap sequence a real client runs right after login), then exposes one
  method per command plus `getState()`.
- **MCP server** (`src/mcpServer.js`) — one MCP tool per command plus `get_world_state`/`wait`/
  `list_active_agents`. Every action tool sends its command, gives the server a beat to respond, and
  returns the resulting world state directly, so a single tool call is "do the thing and see what
  happened."

## Multiple agents at once

Every tool takes an optional `agentId`; the server keeps a `Map<agentId, AgentClient>`, lazily
bootstrapping a new account/character/connection the first time a given id is used. Two different
`agentId`s are two fully independent players in the same live world, and if they're near each other
they'll see each other exactly like two humans would — verified in `headlessClient/smoke-test.js` (agent
B's world model picks up agent A's `MoveStart` broadcast). Single-agent use doesn't need to know this
exists at all — omit `agentId` and it falls back to `WEBMMORPG_AGENT_ID`/`"default"`.

See `headlessClient/README.md` for how to run it.
