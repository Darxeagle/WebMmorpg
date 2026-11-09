// The REAL server: a subprocess of mcp/server.js spoken to with raw newline-delimited JSON-RPC over stdio (no SDK).
// Every test works in temp dirs (MAP_AGENT_ROOT / MAP_AGENT_SHARED point there; the cwd is a temp dir too).

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { tempRoots } from '../helpers/tmp.js';
import { loadRegistry } from '../../lib/commands/_registry.js';
import { DEFAULT_WORK_ROOT, DEFAULT_SHARED_DIR } from '../../lib/doc/paths.js';
import { startServer, killAll, LATEST } from './rpc.js';
import { inputSchemaProblems } from './jsonSchema.js';

afterEach(killAll);

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ASCII = /^[\x00-\x7f]*$/;
const WASH = { op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color: '#6f8a45' };
const SPAWN = { op: 'spawn.set', as: 'spawn', at: [0, 1200] };
const CAMP = { op: 'zone.add', as: 'camp-a', name: 'Camp A', shape: { type: 'blob', cx: -900, cy: 500, r: 200 } };
const listing = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);

// each test starts a node process and talks to it: under a loaded machine (the whole suite in parallel) that takes far
// longer than the default 5 s test timeout
describe('mcp/server.js (real subprocess, raw JSON-RPC)', { timeout: 90_000 }, () => {
  it('negotiates the protocol version and answers notifications with silence', async () => {
    const dirs = tempRoots();
    const rpc = startServer(dirs);
    for (const version of ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']) {
      const res = await rpc.initialize(version);
      expect(res.jsonrpc).toBe('2.0');
      expect(res.result.protocolVersion).toBe(version);
      expect(res.result.capabilities).toEqual({ tools: {} });
      expect(res.result.serverInfo.name).toBe('webmmorpg-map-agent');
      expect(res.result.serverInfo.version).toMatch(/^\d+\.\d+\.\d+$/);
    }
    expect((await rpc.initialize('2031-01-01')).result.protocolVersion).toBe(LATEST);
    expect((await rpc.initialize('')).result.protocolVersion).toBe(LATEST);
    // the notifications sent by initialize() got no reply: exactly one message per request so far
    const before = rpc.messages.length;
    expect(before).toBe(6);
    rpc.notify('notifications/cancelled', { requestId: 99 });
    rpc.notify('some/unknown/notification');
    const ping = await rpc.request('ping');
    expect(ping.result).toEqual({});
    expect(rpc.messages.length).toBe(before + 1);
    expect((await rpc.request('no/such/method')).error).toMatchObject({ code: -32601 });
    expect(await rpc.end()).toEqual({ code: 0, signal: null });
  });

  it('tools/list: every registry command is a map_<name> tool with a valid object inputSchema, plus map_catalog and map_describe', async () => {
    const dirs = tempRoots();
    const rpc = startServer(dirs);
    await rpc.initialize();
    const { tools } = (await rpc.request('tools/list')).result;
    const registry = await loadRegistry();
    const names = tools.map((t) => t.name);
    for (const command of registry.names()) expect(names, command).toContain(`map_${command}`);
    expect(names).toEqual(expect.arrayContaining(['map_catalog', 'map_describe']));
    expect(names).toHaveLength(registry.names().length + 2);
    for (const tool of tools) {
      expect(tool.description.length, tool.name).toBeGreaterThan(10);
      expect(tool.inputSchema.type, tool.name).toBe('object');
      expect(inputSchemaProblems(tool.inputSchema, tool.name), tool.name).toEqual([]);
    }
    expect(tools.find((t) => t.name === 'map_apply').inputSchema.properties.batchJson).toMatchObject({ type: 'object' });
    expect(tools.find((t) => t.name === 'map_describe').inputSchema.required).toEqual(['op']);
    await rpc.end();
  });

  it('a whole design conversation: init -> apply (inline batchJson) -> validate -> query -> preview -> compile -> publish', async () => {
    const dirs = tempRoots();
    const rpc = startServer(dirs);
    await rpc.initialize();

    const init = await rpc.call('map_init', { map: 'demo', territory: 'rect:4000x4000', name: 'Demo Map' });
    expect(init.isError).toBe(false);
    expect(init.envelope).toMatchObject({ ok: true, command: 'init', map: 'demo', rev: 1 });
    expect(fs.existsSync(path.join(dirs.root, 'demo', 'map.json'))).toBe(true);

    const apply = await rpc.call('map_apply', { map: 'demo', batchJson: { label: 'first design', ops: [WASH, SPAWN, CAMP] } });
    expect(apply.isError, apply.text).toBe(false);
    expect(apply.envelope).toMatchObject({ ok: true, command: 'apply', map: 'demo', rev: 2 });
    expect(apply.envelope.result.summary).toMatchObject({ applied: true, label: 'first design', counts: { created: 3, changed: 0, deleted: 0 } });
    expect(apply.envelope.result.summary.opLines).toEqual(['0 colorZone.add wash +1', '1 spawn.set spawn +1', '2 zone.add camp-a +1']);

    const validate = await rpc.call('map_validate', { map: 'demo' });
    expect(validate.isError, validate.text).toBe(false);
    expect(validate.envelope.result.summary).toMatchObject({ errors: 0 });

    const names = await rpc.call('map_query', { map: 'demo', what: 'names' });
    expect(names.isError).toBe(false);
    expect(names.envelope.result.summary.zoneNames.join(' ')).toContain('Camp A');
    expect(names.envelope.result.summary.pointNames.join(' ')).toContain('Spawn');

    // a preview returns a PATH (and text), never an image block
    const preview = await rpc.call('map_preview', { map: 'demo' });
    expect(preview.isError, preview.text).toBe(false);
    expect(preview.result.content).toHaveLength(1);
    expect(preview.result.content.every((block) => block.type === 'text')).toBe(true);
    const png = preview.envelope.artifacts.find((a) => a.kind === 'png');
    expect(png.path).toBe(path.join(dirs.root, 'demo', 'preview', 'overview.png'));
    expect(preview.envelope.result.summary.png).toBe(png.path);
    expect(fs.readFileSync(png.path).subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
    expect(fs.existsSync(preview.envelope.artifacts.find((a) => a.kind === 'preview-json').path)).toBe(true);

    const compile = await rpc.call('map_compile', { map: 'demo' });
    expect(compile.isError, compile.text).toBe(false);
    for (const kind of ['server-geojson', 'client-json']) expect(fs.existsSync(compile.envelope.artifacts.find((a) => a.kind === kind).path), kind).toBe(true);

    const dry = await rpc.call('map_publish', { map: 'demo', dryRun: true });
    expect(dry.isError, dry.text).toBe(false);
    expect(listing(dirs.shared)).toEqual([]); // a dry run writes nothing
    const publish = await rpc.call('map_publish', { map: 'demo', skipBake: true }); // (every map is parchment and is baked with Godot unless told not to: the test never starts Godot)
    expect(publish.isError, publish.text).toBe(false);
    expect(publish.envelope.result.summary).toMatchObject({ published: true });
    expect(listing(path.join(dirs.shared, 'demo'))).toEqual(['demo.client.json', 'demo.json', 'demo.render.png', 'demo.server.geojson', 'demo.territory.json']);
    expect(JSON.parse(fs.readFileSync(path.join(dirs.shared, 'demo', 'demo.json'), 'utf8')).name).toBe('Demo Map');

    const info = await rpc.call('map_info', { map: 'demo' });
    expect(info.envelope.result.compiled.fresh).toBe(true);
    const list = await rpc.call('map_list', {});
    expect(list.envelope.result.work.map((w) => w.map)).toEqual(['demo']);
    expect(list.envelope.result.published.map((p) => p.map)).toEqual(['demo']);
    expect(list.envelope.result.root).toBe(dirs.root);

    // undo / history work over the same channel
    const undo = await rpc.call('map_undo', { map: 'demo' });
    expect(undo.isError, undo.text).toBe(false);
    expect(undo.envelope.result.restored).toBe('init'); // the apply is undone: back to the freshly initialised map
    const history = await rpc.call('map_history', { map: 'demo' });
    expect(history.envelope.result.timeline.map((e) => e.label)).toContain('first design');

    // map_catalog / map_describe over the wire
    const catalog = await rpc.call('map_catalog', {});
    expect(catalog.envelope.result.ops.map((o) => o.name)).toContain('zone.add');
    const describe = await rpc.call('map_describe', { op: 'zone.add' });
    expect(describe.envelope.result).toMatchObject({ name: 'zone.add', kind: 'create' });

    expect(rpc.badLines).toEqual([]);
    expect(await rpc.end()).toEqual({ code: 0, signal: null });
  });

  it('errors: a failed command is isError with a path-qualified message; an unknown tool is a protocol error; the server keeps serving', async () => {
    const dirs = tempRoots();
    const rpc = startServer(dirs);
    await rpc.initialize();
    await rpc.call('map_init', { map: 'demo', territory: 'rect:2000x2000' });

    const bad = await rpc.call('map_apply', { map: 'demo', batchJson: { label: 'broken', ops: [WASH, { op: 'spawn.set', at: [10, 'y'] }, { op: 'bogus.add' }] } });
    expect(bad.isError).toBe(true);
    expect(bad.response.error).toBeUndefined();
    expect(bad.envelope).toMatchObject({ ok: false, command: 'apply', map: 'demo', result: null });
    const messages = bad.envelope.diagnostics.map((d) => d.message);
    expect(messages.some((m) => m.startsWith('ops[1].at: expected a point'))).toBe(true);
    expect(messages.some((m) => m.startsWith('ops[2].op: unknown op "bogus.add"'))).toBe(true);
    expect(bad.envelope.diagnostics.every((d) => d.code === 'CLI-005' && d.hint)).toBe(true);
    // the map is untouched by the failed batch
    expect((await rpc.call('map_info', { map: 'demo' })).envelope.rev).toBe(1);

    const ghost = await rpc.call('map_validate', { map: 'ghost' });
    expect(ghost.isError).toBe(true);
    expect(ghost.envelope.diagnostics[0].code).toBe('DOC-001');
    const wrong = await rpc.call('map_init', { map: 'demo2', territory: 'rect:2000x2000', padding: 'wide' });
    expect(wrong.isError).toBe(true);
    expect(wrong.envelope.diagnostics[0].message).toBe('padding: expected integer, got "wide"');
    const both = await rpc.call('map_apply', { map: 'demo', batchJson: { ops: [] }, op: '{"op":"note","text":"x"}' });
    expect(both.envelope.diagnostics[0].message).toMatch(/exactly one of a batch file/);
    const rootArg = await rpc.call('map_list', { root: path.join(dirs.base, 'elsewhere') });
    expect(rootArg.isError).toBe(true);
    expect(rootArg.envelope.diagnostics[0].message).toBe('root: unknown property');
    expect(fs.existsSync(path.join(dirs.base, 'elsewhere'))).toBe(false);

    const unknown = await rpc.request('tools/call', { name: 'map_frobnicate', arguments: {} });
    expect(unknown.error.code).toBe(-32602);
    expect(unknown.error.message).toMatch(/^Unknown tool: map_frobnicate/);
    expect((await rpc.request('ping')).result).toEqual({});
    expect((await rpc.call('map_info', { map: 'demo' })).isError).toBe(false);
    expect(await rpc.end()).toEqual({ code: 0, signal: null });
  });

  it('a malformed JSON line gets -32700 with id null, and the very next call works', async () => {
    const dirs = tempRoots();
    const rpc = startServer(dirs);
    await rpc.initialize();
    rpc.sendRaw('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":');
    const parseError = await rpc.waitFor((m) => m.id === null);
    expect(parseError.error.code).toBe(-32700);
    expect(parseError.error.message).toMatch(/^Parse error: /);
    rpc.sendRaw('[1,2,3]');
    expect((await rpc.waitFor((m) => m.id === null)).error.code).toBe(-32600);
    const list = await rpc.call('map_list', {});
    expect(list.isError).toBe(false);
    expect(list.envelope.result.work).toEqual([]);
    expect(await rpc.end()).toEqual({ code: 0, signal: null });
  });

  it('two calls in flight are serialised: init, apply, validate and info sent back to back all succeed, in order', async () => {
    const dirs = tempRoots();
    const rpc = startServer(dirs);
    await rpc.initialize();
    const call = (name, args) => rpc.start('tools/call', { name, arguments: args });
    // no await in between: without a queue apply would run before init has created the working copy
    const started = [
      call('map_init', { map: 'demo', territory: 'rect:4000x4000' }),
      call('map_apply', { map: 'demo', batchJson: { label: 'b1', ops: [WASH, SPAWN, CAMP] } }),
      call('map_apply', { map: 'demo', batchJson: { label: 'b2', ops: [{ op: 'zone.add', as: 'camp-b', name: 'Camp B', shape: { type: 'blob', cx: 900, cy: 500, r: 200 } }] } }),
      call('map_validate', { map: 'demo' }),
      call('map_info', { map: 'demo' }),
    ];
    const replies = await Promise.all(started.map((s) => s.reply));
    const parsed = replies.map((r) => rpc.parseCall(r));
    expect(parsed.map((p) => p.isError), parsed.map((p) => p.text).join('\n')).toEqual([false, false, false, false, false]);
    expect(parsed.map((p) => p.envelope.command)).toEqual(['init', 'apply', 'apply', 'validate', 'info']);
    expect(parsed.map((p) => p.envelope.rev)).toEqual([1, 2, 3, 3, 3]);
    // replies come back in the order the calls were sent
    const order = started.map((s) => rpc.messages.findIndex((m) => m.id === s.id));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(await rpc.end()).toEqual({ code: 0, signal: null });
  });

  it('a result over 20000 characters is spilled to a file; the compact summary and the path stay inline', async () => {
    const dirs = tempRoots();
    const rpc = startServer(dirs);
    await rpc.initialize();
    await rpc.call('map_init', { map: 'demo', territory: 'rect:4000x4000' });
    const ops = Array.from({ length: 300 }, (_, i) => ({ op: 'rect.add', cx: -1800 + (i % 30) * 120, cy: -1800 + Math.floor(i / 30) * 120, w: 60, h: 60 }));
    const res = await rpc.call('map_apply', { map: 'demo', batchJson: { label: 'many rects', ops } });
    expect(res.isError).toBe(false);
    expect(res.envelope.result.truncated).toBe(true);
    expect(res.envelope.result.summary).toMatchObject({ ok: true, applied: true, counts: { created: 300 } });
    const full = res.envelope.artifacts.find((a) => a.kind === 'full-result');
    expect(full.path).toBe(path.join(dirs.root, 'demo', 'out', 'last-result.json'));
    expect(JSON.parse(fs.readFileSync(full.path, 'utf8')).result.ops).toHaveLength(300);
    expect(res.envelope.diagnostics.map((d) => d.code)).toContain('CLI-101');
    expect(res.text.length).toBeLessThan(20000);
    await rpc.end();
  });

  it('stdout is ASCII-only JSON-RPC lines, whatever the input contains (non-ASCII is escaped, not lost)', async () => {
    const dirs = tempRoots();
    const rpc = startServer(dirs);
    await rpc.initialize();
    const name = 'Café 中文 😀';
    const init = await rpc.call('map_init', { map: 'unicode', territory: 'rect:1000x1000', name });
    expect(init.isError, init.text).toBe(false);
    expect(init.envelope.result.name).toBe(name); // escaped on the wire, the same after parsing
    expect(JSON.parse(fs.readFileSync(path.join(dirs.root, 'unicode', 'map.json'), 'utf8')).name).toBe(name); // the file keeps real Unicode
    const unknownMethod = await rpc.request('méthode/中');
    expect(unknownMethod.error.message).toBe('Method not found: méthode/中');
    rpc.sendRaw('é中 definitely not json 😀');
    expect((await rpc.waitFor((m) => m.id === null)).error.code).toBe(-32700);
    const unknownTool = await rpc.request('tools/call', { name: 'map_中', arguments: {} });
    expect(unknownTool.error.code).toBe(-32602);
    const badArg = await rpc.call('map_info', { map: '中文' });
    expect(badArg.isError).toBe(true);
    expect(badArg.envelope.diagnostics[0].code).toBe('DOC-002');
    await rpc.end();
    expect(rpc.stdout).toMatch(ASCII);
    expect(rpc.badLines).toEqual([]);
    for (const line of rpc.lines) expect(JSON.parse(line).jsonrpc).toBe('2.0');
  });

  it('stdin end: exits 0 at once when idle, and after writing the reply of a call that is still running', async () => {
    const idle = startServer(tempRoots());
    const idleExit = await idle.end();
    expect(idleExit).toEqual({ code: 0, signal: null });
    expect(idle.stdout).toBe('');

    const dirs = tempRoots();
    const busy = startServer(dirs);
    busy.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: LATEST } });
    busy.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'map_init', arguments: { map: 'late', territory: 'rect:1000x1000' } } });
    const exit = await busy.end(); // stdin closes right after the two requests were written
    expect(exit).toEqual({ code: 0, signal: null });
    const reply = busy.messages.find((m) => m.id === 2);
    expect(reply.result.isError).toBe(false);
    expect(fs.existsSync(path.join(dirs.root, 'late', 'map.json'))).toBe(true);
    expect(busy.stderr).toMatch(/MCP over stdio/);
  });

  it('writes nothing outside the temp dirs: not the real work root, not shared/maps, not the cwd', async () => {
    const realWork = listing(DEFAULT_WORK_ROOT);
    const realShared = listing(DEFAULT_SHARED_DIR);
    const dirs = tempRoots();
    const cwd = path.join(dirs.base, 'cwd');
    fs.mkdirSync(cwd);
    const rpc = startServer(dirs, { cwd });
    await rpc.initialize();
    expect((await rpc.call('map_init', { map: 'demo', territory: 'rect:4000x4000' })).isError).toBe(false);
    expect((await rpc.call('map_apply', { map: 'demo', batchJson: { ops: [WASH, SPAWN, CAMP] } })).isError).toBe(false);
    expect((await rpc.call('map_preview', { map: 'demo' })).isError).toBe(false);
    expect((await rpc.call('map_compile', { map: 'demo' })).isError).toBe(false);
    const published = await rpc.call('map_publish', { map: 'demo', skipBake: true });
    expect(published.isError, published.text).toBe(false);
    await rpc.call('map_describe', { op: 'settlement.add', schema: true }); // spills next to the work root
    await rpc.end();
    expect(listing(DEFAULT_WORK_ROOT)).toEqual(realWork);
    expect(listing(DEFAULT_SHARED_DIR)).toEqual(realShared);
    expect(listing(cwd)).toEqual([]);
    expect(listing(dirs.base)).toEqual(['cwd', 'shared', 'work']);
    expect(listing(dirs.root)).toEqual(['demo', 'last-result.json']);
    expect(listing(dirs.shared)).toEqual(['demo']);
  });

  it('stderr carries the log (one startup line), stdout nothing but replies', async () => {
    const dirs = tempRoots();
    const rpc = startServer(dirs);
    await rpc.initialize();
    await rpc.call('map_list', {});
    await rpc.end();
    expect(rpc.stderr.trim().split('\n')).toHaveLength(1);
    expect(rpc.stderr).toContain(dirs.root);
    expect(rpc.stderr).toContain(dirs.shared);
    expect(rpc.lines).toHaveLength(2); // the initialize reply and the map_list reply
  });
});
