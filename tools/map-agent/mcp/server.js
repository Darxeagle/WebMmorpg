#!/usr/bin/env node
// MCP entry: node tools/map-agent/mcp/server.js
// A zero-dependency MCP server (newline-delimited JSON-RPC 2.0 over stdio) whose tools are generated from the map-agent
// command registry. All logic lives in protocol.js / tools.js so the tests can call it in-process; this file only wires it
// to the process. Work root / shared maps dir: env MAP_AGENT_ROOT / MAP_AGENT_SHARED (same defaults as the CLI).

import { runStdioServer } from './protocol.js';

await runStdioServer();
