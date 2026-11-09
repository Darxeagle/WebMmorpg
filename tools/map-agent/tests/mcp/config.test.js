// The registration (.mcp.json) and the "zero dependencies" promise: the server must start in a fresh clone or worktree
// with no node_modules (the repo's other MCP server does not: its SDK lives in an uncommitted node_modules).

import fs from 'node:fs';
import path from 'node:path';
import { builtinModules } from 'node:module';
import { describe, it, expect } from 'vitest';
import { REPO_ROOT, PACKAGE_ROOT } from '../../lib/doc/paths.js';

const SERVER = path.join(PACKAGE_ROOT, 'mcp', 'server.js');
// static `import ... from 'x'` / `export ... from 'x'` at the start of a line (so "from" inside a string is no import), side-effect imports, import('x')
const IMPORT = /^(?:import|export)\s+[\w*$,{}\s]+?\s+from\s+['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|^import\s+['"]([^'"]+)['"]/gm;

const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');

/** Every file reachable from `roots` through relative imports, and every bare specifier found on the way. */
function importClosure(roots) {
  const files = new Set();
  const bare = new Map(); // specifier -> first file that imports it
  const queue = [...roots];
  while (queue.length > 0) {
    const file = queue.pop();
    if (files.has(file)) continue;
    files.add(file);
    const text = stripComments(fs.readFileSync(file, 'utf8')); // prose such as "import it from the editor" is not an import
    for (const match of text.matchAll(IMPORT)) {
      const spec = match[1] ?? match[2] ?? match[3];
      if (spec.startsWith('.')) {
        const target = path.resolve(path.dirname(file), spec);
        if (fs.existsSync(target) && fs.statSync(target).isFile()) queue.push(target);
      } else if (!bare.has(spec)) {
        bare.set(spec, file);
      }
    }
  }
  return { files, bare };
}

describe('.mcp.json', () => {
  const config = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.mcp.json'), 'utf8'));

  it('registers the map agent next to the headless client, which stays untouched', () => {
    expect(Object.keys(config.mcpServers)).toEqual(['webmmorpg-headless-client', 'webmmorpg-map-agent']);
    expect(config.mcpServers['webmmorpg-headless-client']).toEqual({ command: 'node', args: ['headlessClient/src/mcpServer.js'] });
    expect(config.mcpServers['webmmorpg-map-agent']).toEqual({ command: 'node', args: ['tools/map-agent/mcp/server.js'] });
  });

  it('points at a script that exists, relative to the repo root', () => {
    const script = config.mcpServers['webmmorpg-map-agent'].args[0];
    expect(path.isAbsolute(script)).toBe(false);
    expect(path.resolve(REPO_ROOT, script)).toBe(SERVER);
    expect(fs.existsSync(SERVER)).toBe(true);
  });
});

describe('zero dependencies', () => {
  it('everything the server can load (its modules, every command, the editor core they bridge to) imports only node built-ins and relative files', () => {
    const commands = fs.readdirSync(path.join(PACKAGE_ROOT, 'lib', 'commands')).filter((f) => f.endsWith('.js')).map((f) => path.join(PACKAGE_ROOT, 'lib', 'commands', f));
    const { files, bare } = importClosure([SERVER, ...commands]);
    expect(files.size).toBeGreaterThan(100); // the walk really followed the imports
    expect([...files].some((f) => f.includes(`${path.sep}map-editor${path.sep}src${path.sep}`))).toBe(true); // ... into the editor core
    const builtins = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)]);
    const external = [...bare].filter(([spec]) => !builtins.has(spec)).map(([spec, file]) => `${spec} (imported by ${path.relative(REPO_ROOT, file)})`);
    expect(external).toEqual([]);
  });

  it('package.json declares no dependencies of any kind', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'));
    for (const key of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) expect(pkg[key], key).toBeUndefined();
    expect(pkg.type).toBe('module');
  });
});
