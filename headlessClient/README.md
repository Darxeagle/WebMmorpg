# headlessClient

A headless WebMmorpg client for an agent to play through. It plays exactly the way a real player's
client does — the same REST auth flow, the same `/ws` packet protocol, the same command vocabulary
(move, attack, cast a skill, talk to an NPC, accept/turn in a quest, shop, craft, chat, gather...) — and
learns about the world purely from the packets that come back, never by reading server source or
`server/src/Data/config/*.json` directly.

## Parts (loosely coupled, matching the real browser client's own model/controller split)

- `src/authClient.js` — REST auth. Fully automatic: the first run for a given `agentId` mints a random
  local test account and persists it to `.agent-accounts/<agentId>.json` (gitignored); every later run
  for that same `agentId` reuses the same account, same as a real player staying logged into one account.
- `src/connection.js` — the raw WebSocket transport (`ws://localhost:5000/ws`), mirrors
  `clientJS/src/net/networkClient.js`'s shape (the Godot twin `clientGodot/src/net/network_client.gd` is frozen).
- `src/worldModel.js` — the in-memory model: own state (hp/mana/gold/position/map), every nearby entity
  keyed by `objectId`, in-flight/recently-resolved projectiles and skillshots keyed by their own id,
  inventory, quest log, skill catalog, shop/dialogue state, and a `lastEvents` ring buffer
  catching anything not specially modeled — nothing the server sends is ever silently dropped.
- `src/commands.js` — the exact `{type, payload}` shape for every command a player can issue, read
  straight from `server/src/Network/WebSocketHandler.cs`'s own switch on message type.
- `src/agentClient.js` — one instance = one player. Orchestrates auth → connect → character
  list/auto-create/select → `Spawned`, then exposes one method per command plus `getState()`.
- `src/mcpServer.js` — the MCP server entrypoint. One tool per player command, plus `get_world_state`,
  `wait`, and `list_active_agents`. Every action tool sends its command, gives the server a beat to
  respond, and returns the resulting world state directly — no separate follow-up read needed.

## Multiple agents playing at once

Every tool takes an optional `agentId`. Each distinct `agentId` gets its own persisted account, its own
character, its own WebSocket connection, and its own `WorldModel` — all inside the *same* MCP server
process (one `Map<agentId, AgentClient>`, lazily populated on first use per id). Omit it and everything
falls back to `WEBMMORPG_AGENT_ID`/`"default"`, so single-agent use needs to think about none of this.

Two agents with different `agentId`s are two genuinely independent players in the same live world — if
they're near each other on the same map, each one's `get_world_state` will show the other as a normal
`player`-kind entity (verified in `smoke-test.js`: agent B's world model picks up agent A's `MoveStart`
broadcast same as it would for a human player standing nearby). Pick a stable, descriptive `agentId` per
concurrent player (`"scout"`, `"merchant-tester"`) and reuse it across calls — a new value spins up a
brand new character. `list_active_agents` shows every id this process currently has connected.

Character names are derived from `agentId` by default (sanitized to the server's "3-16 letters/digits/
underscores" rule — anything else gets replaced), so an `agentId` like `"quest-tester-2"` becomes a valid
character name automatically without needing a separate name.

## Running

Needs the real server running first (`.claude/launch.json`'s `server` config, `dotnet run --project
server/src`, listening on `http://localhost:5000`).

```bash
node src/mcpServer.js
```

Register it with Claude Code as an MCP server (stdio) pointed at that command — then any agent/subagent
in a session with it connected can call its tools directly (`get_world_state`, `move`, `attack_start`,
...), passing `agentId` if more than one of them is playing at once. Override `WEBMMORPG_HTTP_BASE` /
`WEBMMORPG_WS_URL` / `WEBMMORPG_AGENT_ID` env vars if the server runs somewhere other than localhost:5000,
or to change the fallback identity used when a tool call omits `agentId`. The same two URL variables point `npm test`
(the live integration suite) and `smoke-test.js` at another server, e.g. the throw-away `server-test` on port 5099:
`WEBMMORPG_HTTP_BASE=http://localhost:5099 WEBMMORPG_WS_URL=ws://localhost:5099/ws npm test`.

## What `get_world_state` shows beyond the raw slices

`self.hp/maxHp/level/pos` are copied from the character's own entity (the server has no separate own-state packet); the experience bar is
`self.exp`, the buff tooltips `self.buffCatalog`; nearby chat is `chat` (newest last, 50 kept); an NPC at 0 hp is a body and carries
`corpse: true` until `NpcDespawn` (a body is never a valid target). A fresh character knows only its level-0 skills (see `self.skillCatalog[].status`):
the integration tests that cast a skill pick one the character has learned and skip, saying why, when there is none.
