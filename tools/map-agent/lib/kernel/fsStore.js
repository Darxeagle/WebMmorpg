// THE ONE module through which the toolkit writes files: every write is atomic (temp file + rename) and
// state-changing work is serialised by a lock file. Commands, MapDocument, compile, publish and the later
// preview/ops tracks must call these helpers instead of fs.writeFileSync / appendFileSync / mkdirSync.
// (Reading with plain fs is fine.)
//
// Lock model: one lock file per work dir (`work/<id>/.lock`), created with O_EXCL, considered stale after
// 60 s (a crashed process). Locks are re-entrant inside one async call chain (AsyncLocalStorage), so the
// command runner can hold the lock for a whole command while MapDocument.commit() locks again around its own
// writes without deadlocking. A DIFFERENT async chain in the same process waits like another process would.

import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { AgentError } from './errors.js';

export const LOCK_STALE_MS = 60_000;
export const LOCK_WAIT_MS = 15_000;

let counter = 0;
const sleepCell = new Int32Array(new SharedArrayBuffer(4));

/** Blocking sleep (used between lock attempts in the synchronous API). */
export function sleepSync(ms) {
  Atomics.wait(sleepCell, 0, 0, ms);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- plain helpers -------------------------------------------------------------------------------

/** mkdir -p. */
export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

/** File names inside `dir`, or [] when the directory does not exist. */
export function listDir(dir) {
  try {
    return fs.readdirSync(dir);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return [];
    throw err;
  }
}

/**
 * JSON.parse that ignores a leading UTF-8 BOM (Windows editors add one). THE one JSON text parser for every file
 * the toolkit reads (batch files, map files, published maps, polygon files, server config rows).
 * @param {string} text
 * @returns {any}
 * @throws {SyntaxError} like JSON.parse
 */
export function parseJsonText(text) {
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
}

/** Text of a file, or null when it does not exist. */
export function readTextIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/** Bytes of a file, or null when it does not exist. */
export function readBytesIfExists(file) {
  try {
    return fs.readFileSync(file);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

export function fileExists(file) {
  return fs.existsSync(file);
}

/** Deletes a file if present (never throws for a missing file). */
export function removeFile(file) {
  fs.rmSync(file, { force: true });
}

// ---- atomic writes -------------------------------------------------------------------------------

function renameWithRetry(from, to) {
  const attempts = 6;
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      // Windows: the destination can be briefly held open by a scanner/indexer.
      const transient = err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES';
      if (!transient || attempt >= attempts) throw err;
      sleepSync(10 * attempt);
    }
  }
}

/**
 * Writes `data` to `file` atomically: temp file in the same directory, then rename over the target. A reader
 * never sees a half-written file; a failure leaves the previous content untouched and no temp file behind.
 * Creates parent directories. Strings are written as UTF-8 without BOM.
 * @param {string} file
 * @param {string|Uint8Array} data
 */
export function writeFileAtomic(file, data) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}-${++counter}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    renameWithRetry(tmp, file);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* best effort */
    }
    throw err;
  }
}

/** Atomic copy (read source bytes, write atomically). Returns the destination path. */
export function copyFileAtomic(src, dest) {
  writeFileAtomic(dest, fs.readFileSync(src));
  return dest;
}

/** Appends one line (plus newline) to a text file; creates it and its directory when missing. */
export function appendLine(file, line) {
  ensureDir(path.dirname(file));
  fs.appendFileSync(file, `${line}\n`);
}

// ---- lock file -----------------------------------------------------------------------------------

const heldLocks = new AsyncLocalStorage();

function lockKey(lockPath) {
  const resolved = path.resolve(lockPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function withKey(held, key) {
  const next = new Set(held ?? []);
  next.add(key);
  return next;
}

/**
 * One attempt to take the lock. Returns a release function, or null when someone else holds a fresh lock.
 * A lock older than `staleMs` is taken over by renaming it away first (only one contender wins that rename).
 */
function tryAcquire(lockPath, staleMs) {
  ensureDir(path.dirname(lockPath));
  const token = `${process.pid}-${Date.now()}-${randomBytes(6).toString('hex')}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now(), token }));
      } finally {
        fs.closeSync(fd);
      }
      return () => {
        // Only remove the lock if it is still ours (it may have been taken over after going stale).
        try {
          const current = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
          if (current.token === token) fs.rmSync(lockPath, { force: true });
        } catch {
          /* already gone or unreadable: nothing of ours to remove */
        }
      };
    } catch (err) {
      if (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES') return null; // held / being deleted
      if (err.code !== 'EEXIST') throw err;
      let st;
      try {
        st = fs.statSync(lockPath);
      } catch {
        continue; // vanished between open and stat: try again
      }
      if (Date.now() - st.mtimeMs <= staleMs) return null;
      const graveyard = `${lockPath}.stale-${process.pid}-${++counter}`;
      try {
        fs.renameSync(lockPath, graveyard);
        fs.rmSync(graveyard, { force: true });
      } catch {
        /* lost the takeover race: retry the open */
      }
    }
  }
  return null;
}

function lockTimeout(lockPath, waitMs) {
  return new AgentError('DOC-005', `could not acquire lock ${path.basename(path.dirname(lockPath))}/${path.basename(lockPath)} within ${waitMs} ms`, {
    where: { kind: 'file', name: path.basename(lockPath) },
    hint: 'another map-agent command is running on this map; wait for it, or delete the .lock file if no command is running (it also expires after 60 s)',
  });
}

/**
 * Runs `fn` while holding the lock (synchronous callback). Re-entrant within the same async call chain.
 * @template T
 * @param {string} lockPath
 * @param {() => T} fn must be synchronous
 * @param {{ staleMs?: number, waitMs?: number }} [opts]
 * @returns {T}
 */
export function withLockSync(lockPath, fn, { staleMs = LOCK_STALE_MS, waitMs = LOCK_WAIT_MS } = {}) {
  const key = lockKey(lockPath);
  const held = heldLocks.getStore();
  if (held?.has(key)) return fn();
  const deadline = Date.now() + waitMs;
  let release;
  while (!(release = tryAcquire(lockPath, staleMs))) {
    if (Date.now() >= deadline) throw lockTimeout(lockPath, waitMs);
    sleepSync(20);
  }
  try {
    const result = heldLocks.run(withKey(held, key), fn);
    if (result && typeof result.then === 'function') throw new TypeError('withLockSync: the callback must be synchronous (use withLock for async work)');
    return result;
  } finally {
    release();
  }
}

/**
 * Async variant of withLockSync: waits for the lock without blocking the event loop and may run an async `fn`.
 * @template T
 * @param {string} lockPath
 * @param {() => Promise<T>|T} fn
 * @param {{ staleMs?: number, waitMs?: number }} [opts]
 * @returns {Promise<T>}
 */
export async function withLock(lockPath, fn, { staleMs = LOCK_STALE_MS, waitMs = LOCK_WAIT_MS } = {}) {
  const key = lockKey(lockPath);
  const held = heldLocks.getStore();
  if (held?.has(key)) return fn();
  const deadline = Date.now() + waitMs;
  let release;
  while (!(release = tryAcquire(lockPath, staleMs))) {
    if (Date.now() >= deadline) throw lockTimeout(lockPath, waitMs);
    await sleep(20);
  }
  try {
    return await heldLocks.run(withKey(held, key), fn);
  } finally {
    release();
  }
}
