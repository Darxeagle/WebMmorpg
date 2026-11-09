// The quickstart (tools/map-agent/README.md) must stay true. Nothing here executes a documented command line: command
// lines are PARSED with the real argument parser and validated against the command's parameter schema, tables are
// compared with the registries (commands, ops, diagnostic codes, validation checks), and the one batch file of the
// worked example is applied for real in temp dirs (the story of the walkthrough is part of the contract).
//
// Conventions of the README this test relies on:
//   - a fenced ```sh block holds RUNNABLE examples: every line starting with "map-agent " is checked; ```text blocks are signatures only
//   - section "Command cheat-sheet": first table, column 1 = `command`, column 3 = the useful flags in backticks
//   - section "Which op for what": first table, column 2 = op names in backticks (nothing else), column 3 = links

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll } from 'vitest';
import { readText } from '../helpers/readText.js';
import { loadRegistry } from '../../lib/commands/_registry.js';
import { parseCommandLine, kebab } from '../../lib/cli/args.js';
import { validateParams } from '../../lib/cli/schema.js';
import { opNames } from '../../lib/ops/library.js';
import { codeCatalogue } from '../../lib/kernel/diagnostics.js';
import { CHECKS, STRICT_PROMOTED } from '../../lib/validation/codes.js';
import { MIN_CORRIDOR } from '../../lib/kernel/limits.js';
import { setup } from '../ops/helpers.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const README_FILE = path.join(ROOT, 'README.md');
const README = readText(README_FILE);
const GLOBAL_FLAGS = ['--root', '--shared'];

/** The text of the `## <title>` section (without the heading), up to the next `## `. */
function section(title) {
  const m = new RegExp(`^## ${title}[^\\n]*\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, 'm').exec(README);
  if (!m) throw new Error(`README.md has no "## ${title}" section`);
  return m[1];
}

/** The cells of the first markdown table of `text`: [[cell, ...], ...] without header and separator rows. */
function firstTable(text) {
  const rows = [];
  let inTable = false;
  for (const line of text.split('\n')) {
    if (!line.startsWith('|')) {
      if (inTable) break;
      continue;
    }
    inTable = true;
    const cells = line.replace(/^\||\|\s*$/g, '').split(' | ').map((c) => c.trim());
    rows.push(cells);
  }
  return rows.slice(2); // header + separator
}

const backticks = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

/** Shell-like split: whitespace separates, single/double quotes group, a `#` at the start of a token starts a comment. */
function tokenize(line) {
  const out = [];
  let cur = '';
  let quote = null;
  let has = false;
  for (const c of line) {
    if (quote) {
      if (c === quote) quote = null;
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      has = true;
    } else if (c === '#' && !has && cur === '') {
      break;
    } else if (/\s/.test(c)) {
      if (cur !== '' || has) out.push(cur);
      cur = '';
      has = false;
    } else {
      cur += c;
    }
  }
  if (cur !== '' || has) out.push(cur);
  return out;
}

let registry;
beforeAll(async () => {
  registry = await loadRegistry();
});

describe('README quickstart: command cheat-sheet', () => {
  const rows = () => firstTable(section('Command cheat-sheet'));

  it('names exactly the registered commands, in backticks, once each', () => {
    const named = rows().map((r) => backticks(r[0])[0]);
    expect(named.slice().sort()).toEqual(registry.names());
  });

  it('every flag named in the "useful flags" column exists for that command (or is a global flag)', () => {
    for (const row of rows()) {
      const command = registry.get(backticks(row[0])[0]);
      const known = new Set([...Object.keys(command.params).map((p) => `--${kebab(p)}`), ...GLOBAL_FLAGS]);
      for (const span of backticks(row[2] ?? '')) {
        for (const flag of span.match(/--[a-z0-9][a-z0-9-]*/g) ?? []) expect(known.has(flag), `${command.name}: ${flag}`).toBe(true);
      }
    }
  });

  it('documents the global flags and the env vars', () => {
    for (const word of [...GLOBAL_FLAGS, 'MAP_AGENT_ROOT', 'MAP_AGENT_SHARED']) expect(README, word).toContain(word);
  });
});

describe('README quickstart: runnable examples parse (nothing is executed)', () => {
  const lines = [...README.matchAll(/```sh\n([\s\S]*?)\n```/g)]
    .flatMap((m) => m[1].split('\n'))
    .map((l) => l.trim())
    .filter((l) => l.startsWith('map-agent '));

  it('has the walkthrough and the examples block', () => {
    expect(lines.length).toBeGreaterThanOrEqual(15);
    expect(lines.filter((l) => l.startsWith('map-agent init ')).length).toBe(1);
  });

  it('every line names a registered command, valid flags, the required parameters, and values of the declared type', () => {
    for (const line of lines) {
      const parsed = parseCommandLine(tokenize(line).slice(1), registry);
      expect(parsed.unknownCommand, line).toBeUndefined();
      expect(parsed.errors, line).toEqual([]);
      const command = registry.get(parsed.name);
      expect(command, line).toBeDefined();
      const checked = validateParams(command.params, parsed.args ?? {});
      expect(checked.errors, line).toEqual([]);
    }
  });

  it('an example that names an op (--describe) names a registered one', () => {
    for (const line of lines) {
      const parsed = parseCommandLine(tokenize(line).slice(1), registry);
      if (parsed.name === 'apply' && parsed.args.describe) expect(opNames(), line).toContain(parsed.args.describe);
    }
  });

  it('the documented trap is real: a negative value needs the = form', () => {
    expect(parseCommandLine(['query', 'm', 'at', '--x', '-250'], registry).errors.join(' ')).toMatch(/ambiguous/);
    const ok = parseCommandLine(['query', 'm', 'at', '--x=-250'], registry);
    expect(ok.errors).toEqual([]);
    expect(ok.args.x).toBe(-250);
  });
});

describe('README quickstart: "Which op for what"', () => {
  const rows = () => firstTable(section('Which op for what'));
  const named = () => rows().flatMap((r) => backticks(r[1]));

  it('every op named in the table is a registered op', () => {
    for (const op of named()) expect(opNames(), op).toContain(op);
  });

  it('every registered op appears in the table (a new op forces a docs update)', () => {
    const present = new Set(named());
    expect(opNames().filter((op) => !present.has(op))).toEqual([]);
  });

  it('links to every per-area README of the ops, and every link on the page points at a file that exists', () => {
    const links = [...README.matchAll(/\]\(([^)#\s]+)\)/g)].map((m) => m[1]).filter((l) => !/^[a-z]+:/.test(l));
    for (const link of links) expect(fs.existsSync(path.join(ROOT, link)), `link ${link}`).toBe(true);
    const areaReadmes = fs.readdirSync(path.join(ROOT, 'lib', 'ops')).filter((f) => /^README(\.[a-z]+)?\.md$/.test(f));
    for (const file of areaReadmes) expect(links, file).toContain(`lib/ops/${file}`);
  });
});

describe('README quickstart: facts quoted from the registries', () => {
  it('every diagnostic code it names exists in the catalogue', () => {
    const known = new Set(codeCatalogue().map((c) => c.code));
    const named = [...new Set(README.match(/\b(?:OPS|VAL|PUB|PRV|QRY|CLI|DOC|TERR|CMP|BAK)-\d{3}\b/g))];
    expect(named.length).toBeGreaterThan(20);
    for (const code of named) expect(known.has(code), code).toBe(true);
  });

  it('every validation check id it names exists, and "`id` VAL-NNN" pairs match the catalogue', () => {
    // the prefixes `zone.` and `road.` are also op namespaces (zone.add, road.route): an op name is not a check id
    const named = [...new Set(README.match(/\b(?:schema|geom|terr|name|compile|reach|zone|cz|obst|road|lint|contract)\.[a-z_]+\b/g))].filter((id) => !opNames().includes(id));
    expect(named.length).toBeGreaterThan(10);
    for (const id of named) expect(CHECKS[id], id).toBeDefined();
    for (const m of README.matchAll(/`([a-z]+\.[a-z_]+)`\s+(VAL-\d{3})/g)) expect(CHECKS[m[1]].code, m[1]).toBe(m[2]);
  });

  it('the --strict list is the one the validator promotes', () => {
    const text = /`--strict`\*\* makes these warnings errors:([\s\S]*?)Run `compile`/.exec(README)?.[1] ?? '';
    expect(backticks(text).sort()).toEqual([...STRICT_PROMOTED].sort());
  });

  it('the golden-rule numbers are the real defaults', () => {
    expect(registry.get('init').params.padding.default).toBe(10);
    expect(MIN_CORRIDOR).toBe(75);
    expect(README).toMatch(/`navMeshPadding` is 10/);
    expect(README).toMatch(/minimum corridor is 75/);
  });
});

describe('README quickstart: the worked example (mill_hollow) tells the truth', () => {
  const batchText = /```json\n([\s\S]*?"mill hollow world"[\s\S]*?)\n```/.exec(README)?.[1];

  it('the batch in the README is valid, and the two edits of step 6 are written in the text', () => {
    expect(batchText, 'the json block of the batch').toBeDefined();
    const batch = JSON.parse(batchText);
    expect(batch.map).toBe('mill_hollow');
    expect(batch.ops).toHaveLength(12);
    expect(README).toContain('[[-1100, 450], [-900, 750], [-600, 900], [-300, 950]]');
    expect(README).toContain('`[0, 1000]`');
  });

  it('first apply warns about the bluff, the fix is clean, and compile, strict validate, publish, name lock behave as written', { timeout: 240000 }, async () => {
    const batch = JSON.parse(batchText);
    const t = await setup({ territory: 'blob:3000x3000:seed=4', id: 'mill_hollow' });

    const first = await t.apply(batch);
    expect(first.exitCode, JSON.stringify(first.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
    const warn = first.envelope.diagnostics.find((d) => d.code === 'OPS-101');
    expect(warn?.level).toBe('warn');
    expect(warn.message).toContain('Mill Bluff');
    expect(first.envelope.result.summary.compileStale).toBe(true);

    const v1 = await t.cli('validate', 'mill_hollow');
    expect(v1.envelope.result.summary.errors).toBe(0);
    expect(v1.envelope.result.summary.byCheck).toHaveProperty('terr.obstacle_outside');

    const at = await t.cli('query', 'mill_hollow', 'at', '--x', '0', '--y', '1250');
    expect(at.envelope.result.distToTerritoryEdge).toBeCloseTo(58.5, 0);

    batch.ops.find((o) => o.as === 'bluff').shape.path = [[-1100, 450], [-900, 750], [-600, 900], [-300, 950]];
    batch.ops.find((o) => o.as === 'spawn').at = [0, 1000];
    const fixed = await t.apply(batch);
    expect(fixed.exitCode).toBe(0);
    expect(fixed.envelope.diagnostics.filter((d) => d.level !== 'info')).toEqual([]);
    const v2 = await t.cli('validate', 'mill_hollow');
    expect(v2.envelope.result.summary).toMatchObject({ errors: 0, warnings: 0 });

    expect((await t.cli('compile', 'mill_hollow')).exitCode).toBe(0);
    const strict = await t.cli('validate', 'mill_hollow', '--strict');
    expect(strict.exitCode, JSON.stringify(strict.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);

    const published = await t.cli('publish', 'mill_hollow');
    expect(published.exitCode, JSON.stringify(published.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
    expect(published.envelope.result.summary).toMatchObject({ published: true, filesWritten: 5 });
    const again = await t.cli('publish', 'mill_hollow');
    expect(again.envelope.result.summary.unchanged).toBe(true);
    expect(again.envelope.diagnostics.map((d) => d.code)).toContain('PUB-111');

    const rename = { op: 'shape.set', target: { kind: 'zone', name: 'Hollow Camp East' }, fields: { name: 'Hollow Camp Eastwood' } };
    const locked = await t.cli('apply', 'mill_hollow', '--op', JSON.stringify(rename));
    expect(locked.envelope.diagnostics.map((d) => d.code)).toContain('OPS-013');
    expect((await t.cli('apply', 'mill_hollow', '--op', JSON.stringify({ ...rename, confirmRename: true }))).exitCode).toBe(0);
    const refused = await t.cli('publish', 'mill_hollow');
    expect(refused.exitCode).toBe(1);
    expect(refused.envelope.diagnostics.map((d) => d.code)).toContain('PUB-005');
  });
});
