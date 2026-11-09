// A zero-dependency MCP server over stdio: newline-delimited JSON-RPC 2.0 (the framing every MCP stdio client uses),
// written by hand because the repo's other MCP server needs an SDK in node_modules that a worktree or a fresh clone does
// not have. Everything the server knows comes from the command registry (mcp/tools.js).
//
//   createMcpServer(options) -> { handleLine(text), handleMessage(object) }   pure request -> response, no process access
//   serveStdio(server, { input, output, log }) -> Promise                       the line loop; resolves when input ended and every reply is written
//   runStdioServer()                                                            wires the two to the process (mcp/server.js calls it)
//
// Rules: stdout carries ONLY JSON-RPC lines (ASCII-only: non-ASCII is escaped as \uXXXX, still valid JSON), logs go to
// stderr; a malformed line gets error -32700 and the server keeps running; notifications get no reply; tools/call
// requests run ONE AT A TIME in arrival order (a queue), so two quick calls cannot fight over a work-dir lock.

import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { getDefaultRegistry } from '../lib/commands/_registry.js';
import { unicodeEscape, asciiSafe } from '../lib/kernel/diagnostics.js';
import { resolveRoots } from '../lib/doc/paths.js';
import { buildToolbox, runTool, toListEntry } from './tools.js';

export const SERVER_NAME = 'webmmorpg-map-agent';
/** Newest first: a client asking for one of these is answered with the same version, anything else with the newest. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
export const RPC_ERRORS = { PARSE: -32700, INVALID_REQUEST: -32600, METHOD_NOT_FOUND: -32601, INVALID_PARAMS: -32602, INTERNAL: -32603 };

const INSTRUCTIONS = [
  'Design WebMmorpg maps in a work dir, then publish: map_init (territory) -> map_apply (batchJson; map_catalog lists the ops, map_describe shows one) -> map_validate -> map_preview -> map_compile -> map_publish; map_undo / map_redo step the history.',
  'Every tool returns the result envelope as JSON text { ok, command, map, rev, result, diagnostics, artifacts }; a failed command also sets isError.',
  'map_preview writes a PNG and returns its path (summary.png): open it with your image reader. An envelope over 20000 characters is written to a file (artifacts, kind full-result) and the compact summary stays inline.',
].join(' ');

const PACKAGE_JSON = new URL('../package.json', import.meta.url);

function packageVersion() {
  try {
    return JSON.parse(fs.readFileSync(PACKAGE_JSON, 'utf8')).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** A JSON-RPC failure to answer a request with. */
class RpcError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const reply = (id, result) => ({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

/** One compact JSON line, ASCII only. */
export function encodeMessage(message) {
  return JSON.stringify(message).replace(/[\u0080-￿]/g, unicodeEscape);
}

/**
 * @param {{ registry?: import('../lib/commands/_registry.js').Registry | Promise<import('../lib/commands/_registry.js').Registry>, env?: Record<string, string|undefined>, cwd?: string, now?: () => Date, log?: (msg: string) => void, maxInline?: number }} [options]
 *   `registry`: a custom registry (tests add stub commands via loadRegistry({ extra })); default: the real commands.
 */
export function createMcpServer({ registry, env = process.env, cwd = process.cwd(), now = () => new Date(), log = (msg) => process.stderr.write(`${msg}\n`), maxInline } = {}) {
  const version = packageVersion();
  const toolboxPromise = Promise.resolve(registry ?? getDefaultRegistry()).then(buildToolbox);
  toolboxPromise.catch(() => {}); // reported to the client by the request that needs the tools
  let queue = Promise.resolve();

  async function toolbox() {
    try {
      return await toolboxPromise;
    } catch (err) {
      log(`cannot load the commands: ${err && err.stack ? err.stack : err}`);
      throw new RpcError(RPC_ERRORS.INTERNAL, `cannot load the map-agent commands: ${asciiSafe(err && err.message ? err.message : err)} (a file in lib/commands/ is broken; run the tests to find it)`);
    }
  }

  async function callTool(params) {
    if (!isObject(params) || typeof params.name !== 'string') throw new RpcError(RPC_ERRORS.INVALID_PARAMS, 'tools/call needs params.name (a string)');
    const box = await toolbox();
    const tool = box.find(params.name);
    if (!tool) throw new RpcError(RPC_ERRORS.INVALID_PARAMS, `Unknown tool: ${params.name} (tools: ${box.tools.map((t) => t.name).join(', ')})`);
    const { text, isError } = await runTool(box, tool, params.arguments, { env, cwd, now, log, maxInline });
    return { content: [{ type: 'text', text }], isError };
  }

  /** @returns {Promise<unknown>} the `result` of the request; throws RpcError for a protocol-level failure */
  async function dispatch(method, params) {
    switch (method) {
      case 'initialize': {
        const asked = isObject(params) ? params.protocolVersion : undefined;
        return {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version },
          instructions: INSTRUCTIONS,
        };
      }
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: (await toolbox()).tools.map(toListEntry) };
      case 'tools/call': {
        // enqueue synchronously (before any await): calls run one at a time, in the order they arrived
        const run = queue.then(() => callTool(params));
        queue = run.catch(() => {});
        return run;
      }
      default:
        throw new RpcError(RPC_ERRORS.METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  }

  /**
   * One parsed JSON-RPC message -> its response object, or null when none is due (a notification, or a response from the client).
   * @param {unknown} message
   */
  async function handleMessage(message) {
    if (!isObject(message)) return fail(null, RPC_ERRORS.INVALID_REQUEST, 'Invalid Request: expected a JSON-RPC message object (batches are not supported)');
    const { id, method } = message;
    if (typeof method !== 'string') {
      if (id !== undefined && ('result' in message || 'error' in message)) return null; // a reply to a request we never send
      return fail(id ?? null, RPC_ERRORS.INVALID_REQUEST, 'Invalid Request: "method" must be a string');
    }
    if (id === undefined) return null; // notification (notifications/initialized, notifications/cancelled ...): never answered
    try {
      return reply(id, await dispatch(method, message.params));
    } catch (err) {
      if (err instanceof RpcError) return fail(id, err.code, err.message);
      log(`internal error in "${method}": ${err && err.stack ? err.stack : err}`);
      return fail(id, RPC_ERRORS.INTERNAL, `Internal error: ${asciiSafe(err && err.message ? err.message : err)}`);
    }
  }

  /** One raw input line -> its response object (or null). A line that is not JSON is answered with -32700 and id null. */
  async function handleLine(text) {
    let message;
    try {
      message = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    } catch (err) {
      return fail(null, RPC_ERRORS.PARSE, `Parse error: ${asciiSafe(err.message)}`);
    }
    return handleMessage(message);
  }

  return { handleLine, handleMessage };
}

/**
 * Reads lines from `input`, answers each on `output`. Resolves once `input` has ended and every reply has been written.
 * @param {{ handleLine: (text: string) => Promise<object|null> }} server
 * @param {{ input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream, log?: (msg: string) => void }} [io]
 */
export function serveStdio(server, { input = process.stdin, output = process.stdout, log = (msg) => process.stderr.write(`${msg}\n`) } = {}) {
  return new Promise((resolve) => {
    const pending = new Set();
    let broken = false;
    output.on('error', (err) => {
      // the client went away (EPIPE): nothing more can be said, but the loop must not crash
      if (!broken) log(`cannot write to the client: ${err.message}`);
      broken = true;
    });
    const lines = createInterface({ input, crlfDelay: Infinity });
    lines.on('line', (text) => {
      if (text.trim() === '') return;
      const task = server
        .handleLine(text)
        .then((response) => {
          if (response && !broken) output.write(`${encodeMessage(response)}\n`);
        })
        .catch((err) => log(`internal error: ${err && err.stack ? err.stack : err}`))
        .finally(() => pending.delete(task));
      pending.add(task);
    });
    lines.on('close', () => {
      Promise.allSettled([...pending]).then(() => resolve());
    });
  });
}

/** Serves the process's stdin/stdout until stdin ends. */
export async function runStdioServer() {
  // stdout is the protocol channel: a stray console.log anywhere in a command must not corrupt it
  console.log = (...args) => console.error(...args);
  console.info = console.log;
  console.debug = console.log;
  const log = (msg) => process.stderr.write(`${msg}\n`);
  const { root, shared } = resolveRoots({ env: process.env, cwd: process.cwd() });
  log(`${SERVER_NAME} ${packageVersion()} (MCP over stdio): work root ${root}, shared maps ${shared}`);
  await serveStdio(createMcpServer({ log }), { log });
}
