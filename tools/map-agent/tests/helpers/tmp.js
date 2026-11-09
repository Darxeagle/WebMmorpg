// Temp-dir helpers: every test works in its own temp directory and NEVER touches the real work root or
// shared/maps (the default roots are only ever resolved by tests that assert on the defaults themselves).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';

const created = [];

/** Makes a fresh temp directory that is removed after the current test. */
export function tempDir(prefix = 'map-agent-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  created.push(dir);
  return dir;
}

/** { root, shared } = two fresh sibling dirs for the work root and the shared maps dir. */
export function tempRoots() {
  const base = tempDir();
  const root = path.join(base, 'work');
  const shared = path.join(base, 'shared');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(shared, { recursive: true });
  return { base, root, shared };
}

afterEach(() => {
  while (created.length > 0) {
    const dir = created.pop();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best effort on Windows */
    }
  }
});
