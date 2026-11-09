// The README is the check catalogue the agent reads: it must not drift from the code.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { readText } from '../helpers/readText.js';
import { fileURLToPath } from 'node:url';
import { CHECKS, STRICT_PROMOTED } from '../../lib/validation/codes.js';
import { QUERY_WHATS } from '../../lib/query/run.js';
import { QUERY_CODES } from '../../lib/query/codes.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const README = readText(path.join(ROOT, 'lib', 'validation', 'README.md'));

describe('lib/validation/README.md', () => {
  it('has one catalogue row per check with the right code, default severity, kind and tier', () => {
    for (const [id, m] of Object.entries(CHECKS)) {
      const row = README.split('\n').find((l) => l.startsWith(`| \`${id}\``));
      expect(row, id).toBeDefined();
      const cells = row.split('|').map((c) => c.trim());
      expect(cells[2], id).toBe(m.code);
      expect(cells[3], id).toBe(m.level);
      expect(cells[4], id).toBe(m.kind === 'objective' ? 'O' : 'H');
      expect(cells[5], id).toBe(m.tier);
      if (STRICT_PROMOTED.includes(id)) expect(cells[1], id).toContain('(strict)');
      expect(cells[6].startsWith(m.cheap ? 'cheap' : 'full'), id).toBe(true);
    }
  });

  it('documents every query subcommand, and every QRY code is emitted somewhere in lib/query or lib/validation', () => {
    for (const what of QUERY_WHATS) expect(README, what).toContain(`\`${what}\``);
    const sources = ['query', 'validation']
      .flatMap((d) => fs.readdirSync(path.join(ROOT, 'lib', d), { recursive: true }).filter((n) => n.endsWith('.js') && path.basename(n) !== 'codes.js').map((n) => fs.readFileSync(path.join(ROOT, 'lib', d, n), 'utf8')))
      .join('\n');
    for (const code of Object.keys(QUERY_CODES)) expect(sources, code).toContain(code);
  });

  it('states the decisions it implements', () => {
    expect(README).toContain('75');
    expect(README).toContain('map-validation-report/1');
    expect(README).toContain('speedUnitsPerSec');
    expect(README).toContain('--x=-250');
  });
});
