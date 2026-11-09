# map-agent over MCP

`mcp/server.js` is a hand-written MCP server (newline-delimited JSON-RPC 2.0 over stdio) that exposes the map-agent
commands as tools. It has **zero dependencies** (Node built-ins only, nothing in `node_modules`), so it starts in a
fresh clone or a git worktree where the repo's other MCP server (`webmmorpg-headless-client`, which needs an uncommitted
SDK install) fails with "Connection closed". The CLI (`node tools/map-agent/bin/map-agent.mjs`) stays the fallback: same
commands, same results.

## Register it

The repo's `.mcp.json` already has it:

```json
"webmmorpg-map-agent": { "command": "node", "args": ["tools/map-agent/mcp/server.js"] }
```

Claude Code asks once to approve a project-scoped server; restart the session after the file changes. The relative path is
resolved from the project directory the session was opened in. For another client, point it at the absolute path of
`tools/map-agent/mcp/server.js` with `command: node`. To try it by hand: `node tools/map-agent/mcp/server.js`, then type
JSON-RPC lines.

## Where the maps live

The server reads two environment variables, the same ones and the same defaults as the CLI:

| variable | meaning | default |
|---|---|---|
| `MAP_AGENT_ROOT` | work root, one `<map>/` working copy each | `tools/map-agent/work` |
| `MAP_AGENT_SHARED` | shared maps dir that `map_publish` writes into | `<repo>/shared/maps` |

Relative values resolve against the server's working directory. There is no `root` / `shared` tool argument: a call cannot
redirect the roots (passing one is an `unknown property` error). The first line on stderr names the roots in use.

## The tools

One tool per command of the registry, generated from it, so the list can never drift from the CLI:

- **`map_<command>`** for every `lib/commands/<command>.js`: `map_init`, `map_info`, `map_territory`, `map_apply`,
  `map_validate`, `map_query` (also `what: "palette"`: the named ground colours with what each is for, the recommended `feather` / `edge` / `height` / `shade` and how many zones of the map use it, and `what: "decor"`: the decor types, groups -> types -> description, base colour, what they block), `map_preview`, `map_compile`, `map_bake` (runs Godot with a real window, 15-60 s per map, writes only into the work copy), `map_publish` (a parchment-look map is baked with Godot first, like `map_bake`; `skipBake` publishes without the bake, `dryRun` runs no Godot), `map_undo`, `map_redo`, `map_history`,
  `map_list` (and any command added later). The description is the command summary; the `inputSchema` is generated from
  the command's `params`. The arguments are the CLI flags in camelCase (`--allow-existing` is `allowExisting`, `--dry-run`
  is `dryRun`), and the positional ones (`map`, `batch`, `what` ...) are ordinary named arguments.
- **`map_catalog`** (no arguments) lists every placement op with its summary and required params, i.e. `apply --catalog`.
- **`map_describe`** `{ "op": "zone.add", "schema": false }` shows one op in full with an example, i.e. `apply --describe`.

Unlike the command line, arguments may be objects. `map_apply` takes the whole batch inline as **`batchJson`**:
`{ "label": "...", "seed": 1, "territory": "warn", "prune": false, "ops": [ ... ] }` (`version` and `map` may be left out).
Exactly one of `batch` (a file path), `op` (one op as a JSON string) and `batchJson`. It is validated exactly like a batch file.

Calls run **one at a time**, in the order they arrive (a queue), so two quick calls never fight over a work-dir lock.
`ping` and `tools/list` are not queued behind a running call (they are answered as soon as the server's event loop is free;
a long synchronous step such as a big bake can still delay them for a moment).

## Results

Every call returns one text block: the result envelope as 2-space JSON, ASCII only (non-ASCII is written as `\uXXXX`).

```json
{ "ok": true, "command": "apply", "map": "demo", "rev": 2,
  "result": { "summary": { "applied": true, "counts": { "created": 3, "changed": 0, "deleted": 0 }, "opLines": ["0 spawn.set spawn +1"] }, "...": "..." },
  "diagnostics": [], "artifacts": [] }
```

- `ok: false` also sets **`isError: true`** on the tool result; the message of every diagnostic is path-qualified
  (`ops[3].points[2].x: expected integer, got "abc"`) and carries a `hint`.
- An unknown tool name or a malformed `tools/call` is a protocol error (`-32602`), not a tool error.
- An envelope over 20000 characters is written to a file; the reply keeps the compact `result.summary`, the first
  diagnostics, and the path (`artifacts`, kind `full-result`, usually `<root>/<map>/out/last-result.json`). Read that file
  only when the summary is not enough.
- **Previews never return an image.** `map_preview` writes a PNG (and a JSON sidecar) into the work dir and returns its
  path in `result.summary.png` and in `artifacts` (kind `png`). Open the path with your image reader (for Claude: the Read
  tool). One tool call = one text block, so the preview costs no image tokens until you choose to look.

Example (the arguments of `tools/call`, then the call the same agent makes next):

```json
{ "name": "map_init",    "arguments": { "map": "demo", "territory": "rect:4000x4000" } }
{ "name": "map_apply",   "arguments": { "map": "demo", "batchJson": { "label": "spawn and a camp", "ops": [
    { "op": "spawn.set", "as": "spawn", "at": [0, 1200] },
    { "op": "zone.add",  "as": "camp-a", "name": "Camp A", "shape": { "type": "blob", "cx": -900, "cy": 500, "r": 200 } } ] } } }
{ "name": "map_preview", "arguments": { "map": "demo" } }
```

## Protocol details

- Framing: one JSON object per line on stdin, one per line on stdout; stdout carries nothing else (logs go to stderr).
- `initialize` answers with the client's protocol version when it is `2025-11-25`, `2025-06-18`, `2025-03-26` or
  `2024-11-05`, otherwise with `2025-11-25`. Capabilities: `{ "tools": {} }`. Server name `webmmorpg-map-agent`, version
  from `package.json`, plus short usage `instructions`.
- Notifications (`notifications/initialized`, `notifications/cancelled` ...) get no reply. A malformed line gets error
  `-32700` with `id: null` and the server keeps running; an unknown method gets `-32601`. A running call cannot be cancelled.
- stdin closing ends the server (exit code 0) after the replies still owed are written.

## Troubleshooting

- **The server is not listed / "Connection closed"**: run `node tools/map-agent/mcp/server.js` in a terminal. It must print
  one line on stderr (`webmmorpg-map-agent ... work root ...`) and wait. Needs Node 20 or newer. No `npm install` is needed
  for it; the tests need `tools/map-editor/node_modules` (the map editor's vitest) as for the rest of map-agent.
- **Edited `.mcp.json` but nothing changed**: restart the Claude Code session and approve the project server (`/mcp`).
- **`-32603 cannot load the map-agent commands`** from `tools/list`: a file in `lib/commands/` is broken; the message names
  it. `initialize` and `ping` still work.
- **`DOC-005` could not acquire the lock**: another process (a CLI call, a second session) is working on the same work
  dir; retry, or give each session its own `MAP_AGENT_ROOT`.
- **A call seems stuck**: `map_compile`, `map_preview` and `map_validate` of a big map take seconds; the server is busy, not
  hung. Calls are queued, so a second call waits for the first.
- **`CLI-006 internal error`**: a bug in map-agent, not in your input; the stack is on the server's stderr.
- **Paths in a reply** are absolute paths on the machine the server runs on.

## Tests

`cd tools/map-agent && node ../map-editor/node_modules/vitest/vitest.mjs run tests/mcp` (never `npx vitest`). They speak raw
JSON-RPC to a real subprocess (no SDK) and run only in temp dirs.
