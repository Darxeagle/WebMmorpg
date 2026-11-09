// A raw JSON-RPC client over a REAL subprocess of mcp/server.js: no SDK, newline-delimited JSON on stdin/stdout.
// It records every stdout line verbatim (so the tests can assert the stream is only ASCII JSON-RPC) and stderr.

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const SERVER = fileURLToPath(new URL('../../mcp/server.js', import.meta.url));
export const LATEST = '2025-11-25';

const live = new Set();

/** Kills every server a test left running (call from afterEach). */
export function killAll() {
  for (const rpc of live) rpc.kill();
  live.clear();
}

/**
 * Starts mcp/server.js with the work root / shared dir in the environment (never the real ones).
 * @param {{ root: string, shared: string, base?: string }} dirs
 * @param {{ env?: Record<string, string>, cwd?: string, timeoutMs?: number }} [options]
 */
export function startServer(dirs, { env = {}, cwd, timeoutMs = 90_000 } = {}) {
  const child = spawn(process.execPath, [SERVER], {
    cwd: cwd ?? dirs.base ?? dirs.root,
    env: { ...process.env, MAP_AGENT_ROOT: dirs.root, MAP_AGENT_SHARED: dirs.shared, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const messages = [];
  const lines = [];
  const badLines = [];
  let stdout = '';
  let stderr = '';
  let buffer = '';
  const waiters = [];
  const consumed = new Set(); // indexes of messages some waiter already took
  let nextId = 1;

  const settle = () => {
    for (const w of [...waiters]) {
      const index = messages.findIndex((m, i) => !consumed.has(i) && w.test(m));
      if (index >= 0) {
        consumed.add(index);
        waiters.splice(waiters.indexOf(w), 1);
        clearTimeout(w.timer);
        w.resolve(messages[index]);
      }
    }
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      lines.push(line);
      try {
        messages.push(JSON.parse(line));
      } catch {
        badLines.push(line);
      }
    }
    settle();
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const exited = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })));
  child.stdin.on('error', () => {}); // a server that exited early: the test sees it through exited / the missing reply

  const rpc = {
    child,
    messages,
    lines,
    badLines,
    get stdout() {
      return stdout;
    },
    get stderr() {
      return stderr;
    },
    exited,
    /** Writes one JSON-RPC message as a line. */
    send(message) {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    },
    /** Writes text as one line, as is. */
    sendRaw(text) {
      child.stdin.write(`${text}\n`);
    },
    notify(method, params) {
      rpc.send({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) });
    },
    /** Resolves with the first not yet consumed message matching `test`. */
    waitFor(test, ms = timeoutMs) {
      return new Promise((resolve, reject) => {
        const waiter = {
          test,
          resolve,
          timer: setTimeout(() => {
            waiters.splice(waiters.indexOf(waiter), 1);
            reject(new Error(`no matching message within ${ms} ms; got ${lines.length} line(s); stderr: ${stderr.slice(0, 500)}`));
          }, ms),
        };
        waiters.push(waiter);
        settle();
      });
    },
    /** Sends a request without waiting; returns { id, reply } where reply is the promise of the response. */
    start(method, params) {
      const id = nextId++;
      rpc.send({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) });
      return { id, reply: rpc.waitFor((m) => m.id === id) };
    },
    request(method, params) {
      return rpc.start(method, params).reply;
    },
    /** tools/call; returns the response plus the parsed envelope (null when the call had no text result). */
    async call(name, args) {
      return rpc.parseCall(await rpc.request('tools/call', { name, arguments: args }));
    },
    parseCall(response) {
      const result = response.result;
      const text = result?.content?.[0]?.text;
      let envelope = null;
      try {
        envelope = text === undefined ? null : JSON.parse(text);
      } catch {
        /* a test asserts on text */
      }
      return { response, result, text, envelope, isError: result?.isError };
    },
    async initialize(protocolVersion = LATEST) {
      const response = await rpc.request('initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'raw-test-client', version: '1.0.0' } });
      rpc.notify('notifications/initialized');
      return response;
    },
    /** Closes stdin and resolves with { code, signal } once the process has exited (kills it after `ms`). */
    async end(ms = 30_000) {
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), ms);
      const result = await exited;
      clearTimeout(timer);
      live.delete(rpc);
      return result;
    },
    kill() {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
    },
  };
  live.add(rpc);
  return rpc;
}
