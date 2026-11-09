// lib/preview/README.md is what the agent reads: every flag of the command and every PRV code must be in it.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { readText } from '../helpers/readText.js';
import preview from '../../lib/commands/preview.js';
import { PRV_CODES } from '../../lib/preview/codes.js';

const README = readText(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib', 'preview', 'README.md'));
const kebab = (name) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

describe('lib/preview/README.md', () => {
  it('documents every preview flag', () => {
    for (const name of Object.keys(preview.params)) {
      if (name === 'map') continue;
      expect(README, name).toContain(`--${kebab(name)}`);
    }
  });

  it('lists every PRV diagnostic code', () => {
    for (const code of Object.keys(PRV_CODES)) expect(README, code).toContain(code);
  });

  it('states the rectangle conventions next to the query command', () => {
    expect(README).toContain('query --bbox');
    expect(README).toContain('query --rect');
    expect(preview.params.crop.description).toContain('x,y,w,h');
    expect(preview.params.crop.description).toContain('NOT two corners');
  });
});
