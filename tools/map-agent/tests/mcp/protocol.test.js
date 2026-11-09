// The JSON-RPC / MCP layer in-process (createMcpServer, serveStdio, encodeMessage): negotiation, framing rules, error
// codes, the one-at-a-time call queue, ASCII-only output. The real-process conversation is server.subprocess.test.js.

import fs from 'node:fs';
import { PassThrough } from 'node:stream';
import { describe, it, expect } from 'vitest';
import { tempRoots } from '../helpers/tmp.js';
import { loadRegistry } from '../../lib/commands/_registry.js';
import { createMcpServer, serveStdio, encodeMessage, PROTOCOL_VERSIONS, RPC_ERRORS, SERVER_NAME } from '../../mcp/protocol.js';

const PACKAGE = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A server on a registry with stub commands: slow (records start/end), fast, boom (throws a plain Error). */
async function makeServer() {
  const dirs = tempRoots();
  const events = [];
  const logs = [];
  const stub = (name, run) => ({ name, summary: `stub ${name}`, params: { n: { type: 'integer' } }, mutates: false, run });
  const registry = await loadRegistry({
    extra: [
      stub('slow', async (ctx, args) => {
        events.push(`slow${args.n ?? ''}:start`);
        await sleep(60);
        events.push(`slow${args.n ?? ''}:end`);
        return { result: { n: args.n ?? null } };
      }),
      stub('fast', async (ctx, args) => {
        events.push(`fast${args.n ?? ''}`);
        return { result: { n: args.n ?? null } };
      }),
      stub('boom', async () => {
        throw new Error('kaboom with a non-ASCII \u00e9');
      }),
    ],
  });
  const server = createMcpServer({ registry, env: { MAP_AGENT_ROOT: dirs.root, MAP_AGENT_SHARED: dirs.shared }, cwd: dirs.base, log: (m) => logs.push(m) });
  const rpc = (method, params, id = 1) => server.handleMessage({ jsonrpc: '2.0', id, method, params });
  return { dirs, server, events, logs, rpc };
}

const parseText = (response) => JSON.parse(response.result.content[0].text);

describe('initialize', () => {
  it('answers with the requested protocol version when it is supported, with tools capability and server info', async () => {
    const { rpc } = await makeServer();
    expect(PROTOCOL_VERSIONS).toEqual(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']);
    for (const version of PROTOCOL_VERSIONS) {
      const res = await rpc('initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 't', version: '1' } }, `id-${version}`);
      expect(res.id).toBe(`id-${version}`);
      expect(res.jsonrpc).toBe('2.0');
      expect(res.result.protocolVersion).toBe(version);
      expect(res.result.capabilities).toEqual({ tools: {} });
      expect(res.result.serverInfo).toEqual({ name: 'webmmorpg-map-agent', version: PACKAGE.version });
    }
    expect(SERVER_NAME).toBe('webmmorpg-map-agent');
  });

  it('answers an unknown, missing or malformed version with the newest one', async () => {
    const { rpc } = await makeServer();
    for (const params of [{ protocolVersion: '2099-01-01' }, { protocolVersion: '2023-01-01' }, {}, undefined, null, 'x', { protocolVersion: 7 }]) {
      const res = await rpc('initialize', params);
      expect(res.result.protocolVersion, JSON.stringify(params)).toBe('2025-11-25');
    }
  });

  it('carries short usage instructions that name the loop and the preview rule', async () => {
    const { rpc } = await makeServer();
    const { instructions } = (await rpc('initialize', {})).result;
    expect(instructions).toMatch(/map_init/);
    expect(instructions).toMatch(/map_apply/);
    expect(instructions).toMatch(/PNG/);
    expect(instructions).toMatch(/^[\x00-\x7f]*$/);
    expect(instructions.length).toBeLessThan(1200);
  });
});

describe('framing and error codes', () => {
  it('never answers a notification (no id), known or not', async () => {
    const { server } = await makeServer();
    for (const method of ['notifications/initialized', 'notifications/cancelled', 'notifications/roots/list_changed', 'whatever', 'tools/list', 'ping']) {
      expect(await server.handleMessage({ jsonrpc: '2.0', method, params: {} }), method).toBe(null);
    }
  });

  it('ping answers {} and echoes the id as given (number or string)', async () => {
    const { rpc } = await makeServer();
    expect(await rpc('ping', undefined, 7)).toEqual({ jsonrpc: '2.0', id: 7, result: {} });
    expect(await rpc('ping', undefined, 'abc')).toEqual({ jsonrpc: '2.0', id: 'abc', result: {} });
  });

  it('an unknown method is -32601 with the id of the request', async () => {
    const { rpc } = await makeServer();
    const res = await rpc('resources/list', {}, 41);
    expect(res).toEqual({ jsonrpc: '2.0', id: 41, error: { code: -32601, message: 'Method not found: resources/list' } });
    expect(RPC_ERRORS.METHOD_NOT_FOUND).toBe(-32601);
  });

  it('a line that is not JSON is -32700 with id null, and the next line is served normally', async () => {
    const { server } = await makeServer();
    for (const line of ['{nope', 'not json at all', '{"jsonrpc":"2.0","id":1,"method":"ping"', '']) {
      const res = await server.handleLine(line);
      expect(res.id, line).toBe(null);
      expect(res.error.code, line).toBe(-32700);
      expect(res.error.message).toMatch(/^Parse error: /);
    }
    expect(await server.handleLine('{"jsonrpc":"2.0","id":2,"method":"ping"}')).toEqual({ jsonrpc: '2.0', id: 2, result: {} });
  });

  it('a BOM in front of a line is tolerated', async () => {
    const { server } = await makeServer();
    expect(await server.handleLine('\ufeff{"jsonrpc":"2.0","id":3,"method":"ping"}')).toEqual({ jsonrpc: '2.0', id: 3, result: {} });
  });

  it('valid JSON that is not a request is -32600; a reply from the client is ignored', async () => {
    const { server } = await makeServer();
    for (const message of [[], [{ jsonrpc: '2.0', id: 1, method: 'ping' }], 7, 'text', null]) {
      const res = await server.handleMessage(message);
      expect(res, JSON.stringify(message)).toMatchObject({ id: null, error: { code: -32600 } });
    }
    expect(await server.handleMessage({ jsonrpc: '2.0', id: 5 })).toMatchObject({ id: 5, error: { code: -32600 } });
    expect(await server.handleMessage({ jsonrpc: '2.0', id: 5, method: 12 })).toMatchObject({ id: 5, error: { code: -32600 } });
    expect(await server.handleMessage({ jsonrpc: '2.0', id: 9, result: {} })).toBe(null);
    expect(await server.handleMessage({ jsonrpc: '2.0', id: 9, error: { code: 1, message: 'x' } })).toBe(null);
  });
});

describe('tools/list', () => {
  it('lists name, description and inputSchema of every tool, nothing else', async () => {
    const { rpc } = await makeServer();
    const { tools } = (await rpc('tools/list')).result;
    expect(tools.length).toBeGreaterThan(14);
    for (const tool of tools) {
      expect(Object.keys(tool).sort()).toEqual(['description', 'inputSchema', 'name']);
      expect(tool.name).toMatch(/^map_[a-z]+$/);
      expect(tool.inputSchema.type).toBe('object');
    }
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['map_slow', 'map_fast', 'map_boom', 'map_apply']));
    expect((await rpc('tools/list', { cursor: 'ignored' })).result.tools).toHaveLength(tools.length);
  });
});

describe('tools/call', () => {
  it('runs a command and returns its envelope as pretty JSON text', async () => {
    const { rpc } = await makeServer();
    const res = await rpc('tools/call', { name: 'map_fast', arguments: { n: 3 } });
    expect(res.result.isError).toBe(false);
    expect(res.result.content).toHaveLength(1);
    expect(res.result.content[0].type).toBe('text');
    expect(res.result.content[0].text).toBe(JSON.stringify(parseText(res), null, 2)); // 2-space JSON
    expect(parseText(res)).toEqual({ ok: true, command: 'fast', map: null, rev: null, result: { n: 3 }, diagnostics: [], artifacts: [] });
  });

  it('a missing "arguments" is the same as {}', async () => {
    const { rpc } = await makeServer();
    expect(parseText(await rpc('tools/call', { name: 'map_fast' })).result).toEqual({ n: null });
    expect(parseText(await rpc('tools/call', { name: 'map_fast', arguments: null })).result).toEqual({ n: null });
  });

  it('an unknown tool and a malformed call are protocol errors (-32602)', async () => {
    const { rpc } = await makeServer();
    const unknown = await rpc('tools/call', { name: 'map_nope', arguments: {} });
    expect(unknown.error.code).toBe(-32602);
    expect(unknown.error.message).toMatch(/^Unknown tool: map_nope \(tools: map_/);
    expect(unknown.result).toBeUndefined();
    for (const params of [undefined, {}, { name: 5 }, 'map_fast', { arguments: {} }]) {
      const res = await rpc('tools/call', params);
      expect(res.error.code, JSON.stringify(params)).toBe(-32602);
      expect(res.error.message).toMatch(/params\.name/);
    }
    // the bare command name is not a tool: the prefix is part of the name
    expect((await rpc('tools/call', { name: 'fast', arguments: {} })).error.code).toBe(-32602);
  });

  it('invalid arguments are a tool error (isError) with the path-qualified CLI-002 message, not a protocol error', async () => {
    const { rpc } = await makeServer();
    const wrongType = await rpc('tools/call', { name: 'map_fast', arguments: { n: 'x' } });
    expect(wrongType.error).toBeUndefined();
    expect(wrongType.result.isError).toBe(true);
    expect(parseText(wrongType)).toMatchObject({ ok: false, result: null, diagnostics: [{ code: 'CLI-002', message: 'n: expected integer, got "x"' }] });
    const notObject = parseText(await rpc('tools/call', { name: 'map_fast', arguments: [1, 2] }));
    expect(notObject.diagnostics[0].message).toBe('args: expected object, got array');
  });

  it('root and shared are not tool arguments: they cannot redirect the work root', async () => {
    const { rpc } = await makeServer();
    for (const key of ['root', 'shared']) {
      const res = await rpc('tools/call', { name: 'map_list', arguments: { [key]: 'C:/somewhere/else' } });
      expect(res.result.isError).toBe(true);
      expect(parseText(res).diagnostics[0].message).toBe(`${key}: unknown property`);
    }
    const tools = (await rpc('tools/list')).result.tools;
    for (const tool of tools) for (const key of ['root', 'shared']) expect(Object.keys(tool.inputSchema.properties), tool.name).not.toContain(key);
  });

  it('a crashing command is a CLI-006 tool error with no stack in the reply; the server keeps serving', async () => {
    const { rpc, logs } = await makeServer();
    const res = await rpc('tools/call', { name: 'map_boom', arguments: {} });
    expect(res.result.isError).toBe(true);
    const envelope = parseText(res);
    expect(envelope.diagnostics[0].code).toBe('CLI-006');
    expect(envelope.diagnostics[0].message).toMatch(/kaboom with a non-ASCII /);
    expect(res.result.content[0].text).not.toMatch(/\n\s+at /); // the stack goes to the log, not to the client
    expect(logs.join('\n')).toMatch(/internal error in "boom"/);
    expect((await rpc('ping')).result).toEqual({});
  });

  it('runs calls one at a time, in the order they arrived, even when sent without waiting', async () => {
    const { server, events } = await makeServer();
    const send = (id, name, n) => server.handleMessage({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: { n } } });
    const replies = await Promise.all([send(1, 'map_slow', 1), send(2, 'map_fast', 2), send(3, 'map_slow', 3), send(4, 'map_fast', 4)]);
    expect(events).toEqual(['slow1:start', 'slow1:end', 'fast2', 'slow3:start', 'slow3:end', 'fast4']);
    expect(replies.map((r) => r.id)).toEqual([1, 2, 3, 4]);
    expect(replies.every((r) => r.result.isError === false)).toBe(true);
  });

  it('a failing call does not stall the queue behind it', async () => {
    const { server, events } = await makeServer();
    const send = (id, name, args) => server.handleMessage({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    const replies = await Promise.all([send(1, 'map_boom', {}), send(2, 'map_nope', {}), send(3, 'map_fast', { n: 9 })]);
    expect(replies[0].result.isError).toBe(true);
    expect(replies[1].error.code).toBe(-32602);
    expect(replies[2].result.isError).toBe(false);
    expect(events).toEqual(['fast9']);
  });

  it('ping and tools/list are answered while a slow call is running', async () => {
    const { server, rpc, events } = await makeServer();
    const slow = server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'map_slow', arguments: { n: 1 } } });
    const ping = await rpc('ping', undefined, 2);
    expect(ping.result).toEqual({});
    expect(events).not.toContain('slow1:end'); // the slow call was still running when ping was answered
    expect((await slow).result.isError).toBe(false);
  });
});

describe('a registry that cannot be loaded', () => {
  it('initialize and ping still work; tools/list and tools/call say why (-32603) instead of crashing', async () => {
    const logs = [];
    const server = createMcpServer({ registry: Promise.reject(new Error('lib/commands/x.js: bad')), log: (m) => logs.push(m) });
    const call = (method, params) => server.handleMessage({ jsonrpc: '2.0', id: 1, method, params });
    expect((await call('initialize', {})).result.serverInfo.name).toBe('webmmorpg-map-agent');
    expect((await call('ping')).result).toEqual({});
    const list = await call('tools/list');
    expect(list.error.code).toBe(-32603);
    expect(list.error.message).toMatch(/cannot load the map-agent commands: lib\/commands\/x\.js: bad/);
    expect((await call('tools/call', { name: 'map_list', arguments: {} })).error.code).toBe(-32603);
    expect(logs.join('\n')).toMatch(/cannot load the commands/);
  });
});

describe('ASCII-only output', () => {
  it('encodeMessage escapes every non-ASCII code unit and stays valid JSON that round-trips', () => {
    const message = { jsonrpc: '2.0', id: 1, result: { text: 'caf\u00e9 \u4e2d\u6587 \ud83d\ude00 \u2028 end', nested: ['\u017c'] } };
    const line = encodeMessage(message);
    expect(line).toMatch(/^[\x00-\x7f]*$/);
    expect(line).not.toContain('\n');
    expect(JSON.parse(line)).toEqual(message);
    expect(encodeMessage({ a: 1 })).toBe('{"a":1}');
  });

  it('an unknown method with non-ASCII characters is answered with an escaped line', async () => {
    const { rpc } = await makeServer();
    const res = await rpc('m\u00e9thode/\u4e2d', {});
    expect(res.error.message).toBe('Method not found: m\u00e9thode/\u4e2d');
    expect(encodeMessage(res)).toMatch(/^[\x00-\x7f]*$/);
  });

  it('tool results are ASCII already (the envelope text escapes non-ASCII)', async () => {
    const { rpc } = await makeServer();
    const res = await rpc('tools/call', { name: 'map_boom', arguments: {} });
    expect(res.result.content[0].text).toMatch(/^[\x00-\x7f]*$/);
    expect(res.result.content[0].text).toContain('\\u00e9');
  });
});

describe('serveStdio', () => {
  /** Runs `input` lines through a server on PassThrough streams; resolves with the output lines once serving ended. */
  async function serve(lines, { endAfterMs } = {}) {
    const { server } = await makeServer();
    const input = new PassThrough();
    const output = new PassThrough();
    let text = '';
    output.setEncoding('utf8');
    output.on('data', (c) => (text += c));
    const done = serveStdio(server, { input, output, log: () => {} });
    for (const line of lines) input.write(line);
    if (endAfterMs) await sleep(endAfterMs);
    input.end();
    await done;
    return { text, messages: text.split('\n').filter(Boolean).map((l) => JSON.parse(l)) };
  }

  it('answers each line, skips blank lines, accepts CRLF, and resolves after the input ended', async () => {
    const { text, messages } = await serve(['{"jsonrpc":"2.0","id":1,"method":"ping"}\r\n', '\n', '   \n', '{"jsonrpc":"2.0","method":"notifications/initialized"}\n', 'junk\n', '{"jsonrpc":"2.0","id":2,"method":"ping"}\n']);
    expect(text.endsWith('\n')).toBe(true);
    expect(messages.map((m) => m.id).sort()).toEqual([1, 2, null]);
    expect(messages.find((m) => m.id === null).error.code).toBe(-32700);
    expect(messages.filter((m) => m.result)).toHaveLength(2);
  });

  it('handles a line split across chunks', async () => {
    const { messages } = await serve(['{"jsonrpc":"2.0","id"', ':1,"method":"ping"}', '\n']);
    expect(messages).toEqual([{ jsonrpc: '2.0', id: 1, result: {} }]);
  });

  it('writes the reply of a call that is still running when the input ends, then resolves', async () => {
    const { messages } = await serve([`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'map_slow', arguments: { n: 5 } } })}\n`]);
    expect(messages).toHaveLength(1);
    expect(messages[0].result.isError).toBe(false);
  });

  it('keeps the replies of several in-flight calls in order and writes nothing but JSON lines', async () => {
    const call = (id, name) => `${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {} } })}\n`;
    const { text, messages } = await serve([call(1, 'map_slow') + call(2, 'map_fast') + call(3, 'map_slow')]);
    expect(messages.map((m) => m.id)).toEqual([1, 2, 3]);
    for (const line of text.split('\n').filter(Boolean)) expect(() => JSON.parse(line)).not.toThrow();
  });
});
