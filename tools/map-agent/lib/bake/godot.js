// Finding and running Godot for the `bake` command.
//
//   findGodot({ param, env })            the Godot executable: --godot param > env MAP_AGENT_GODOT > env GODOT > the project's usual install > `godot` on PATH
//   runGodot(exe, args, opts)            async spawn (never blocks the MCP event loop): { code, signal, timedOut, seconds, tail[], error? }; never rejects
//   runGodotProject(exe, args, opts)     the sequence every Godot caller needs: the one-time project import when needed, then the run; ONE failure text (describeGodotFailure)
//   bakeDeps                             the test seam: `bake` calls bakeDeps.findGodot / .runGodot / .needsImport, so tests replace them without a Godot install
//
// A hung `Godot_*_console.exe` poisons later runs (CLAUDE.md), so a timeout kills the whole process TREE (`taskkill /T /F /PID` on Windows),
// not just the console wrapper. Only the process this module spawned is ever killed.

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { asciiSafe } from '../kernel/diagnostics.js';
import { REPO_ROOT } from '../doc/paths.js';

export const ENV_GODOT_SPECIFIC = 'MAP_AGENT_GODOT';
export const ENV_GODOT = 'GODOT';
export const GODOT_DEFAULT_EXE = 'C:\\Tools\\Godot\\Godot_v4.7.2-stable_win64_console.exe';
/** The Godot project of the game client. */
export const CLIENT_GODOT_DIR = path.join(REPO_ROOT, 'clientGodot');
/** Output lines kept for the log tail. */
export const TAIL_LINES = 60;

/** The five places findGodot looks, in order, as text for a hint. */
export const GODOT_PLACES_HINT = `pass --godot <path>, set env ${ENV_GODOT_SPECIFIC} or ${ENV_GODOT}, install Godot at ${GODOT_DEFAULT_EXE}, or put godot on PATH`;

/** `name` as a file on PATH (with the PATHEXT extensions on Windows), or null. */
export function whichOnPath(name, env = process.env, exists = fs.existsSync) {
  const windows = process.platform === 'win32';
  const dirs = String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  const exts = windows ? ['', ...String(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)] : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const file = path.join(dir, name + ext);
      if (exists(file) && !fs.statSync(file).isDirectory()) return file;
    }
  }
  return null;
}

/**
 * @param {{ param?: string, env?: Record<string, string|undefined>, exists?: (p: string) => boolean, which?: (name: string) => string|null }} [opts]
 *   `exists` / `which`: test hooks (default: the real file system and PATH).
 * @returns {{ exe: string|null, source: string|null, tried: string[] }} `source`: 'param' | 'env MAP_AGENT_GODOT' | 'env GODOT' | 'default install' | 'PATH'; `tried`: what was looked at (for the BAK-001 message)
 *   An explicit `param` that does not exist stops the search: a wrong --godot is an error, not a silent fallback to another Godot.
 */
export function findGodot({ param, env = process.env, exists = fs.existsSync, which = (name) => whichOnPath(name, env, exists) } = {}) {
  const tried = [];
  if (param) {
    tried.push(`--godot ${param}`);
    return exists(param) ? { exe: param, source: 'param', tried } : { exe: null, source: null, tried };
  }
  const candidates = [
    ['env MAP_AGENT_GODOT', env[ENV_GODOT_SPECIFIC]],
    ['env GODOT', env[ENV_GODOT]],
    ['default install', GODOT_DEFAULT_EXE],
  ];
  for (const [source, value] of candidates) {
    if (!value) {
      tried.push(`${source} (not set)`);
      continue;
    }
    tried.push(`${source} = ${value}`);
    if (exists(value)) return { exe: value, source, tried };
  }
  const onPath = which('godot');
  tried.push('godot on PATH');
  return onPath ? { exe: onPath, source: 'PATH', tried } : { exe: null, source: null, tried };
}

/** Whether the client project was never imported (no clientGodot/.godot): a bake run then needs `--headless --import` first. */
export function needsImport(projectDir = CLIENT_GODOT_DIR) {
  return !fs.existsSync(path.join(projectDir, '.godot'));
}

/** Kills `pid` and every child of it. Windows: taskkill /T /F (waited for); elsewhere SIGKILL of the process. */
async function killTree(child) {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    await new Promise((resolve) => {
      const killer = spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true });
      killer.on('error', resolve);
      killer.on('close', resolve);
    });
  } else {
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

/**
 * Runs `exe args...` and collects its output.
 * @param {string} exe
 * @param {string[]} args
 * @param {{ timeoutMs?: number, onLine?: (line: string) => void, cwd?: string }} [opts] `onLine`: every output line (stdout and stderr), ASCII-safe
 * @returns {Promise<{ code: number|null, signal: string|null, timedOut: boolean, seconds: number, tail: string[], error?: string }>}
 *   `error`: the process could not be started (ENOENT, EACCES). `code` is null when the process was killed.
 */
export function runGodot(exe, args, { timeoutMs = 300_000, onLine, cwd } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const tail = [];
    let timedOut = false;
    let settled = false;
    let child;
    const finish = (extra) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const stream of Object.values(partial)) flush(stream);
      resolve({ code: null, signal: null, timedOut, seconds: (Date.now() - started) / 1000, tail, ...extra });
    };
    const partial = { out: { text: '' }, err: { text: '' } };
    const push = (line) => {
      const clean = asciiSafe(line).replace(/\s+$/, '');
      if (clean === '') return;
      tail.push(clean);
      if (tail.length > TAIL_LINES) tail.shift();
      if (onLine) onLine(clean);
    };
    const feed = (stream, chunk) => {
      stream.text += chunk.toString('utf8');
      const lines = stream.text.split(/\r\n|\n|\r/);
      stream.text = lines.pop();
      lines.forEach(push);
    };
    const flush = (stream) => {
      if (stream.text !== '') push(stream.text);
      stream.text = '';
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child).then(() => finish({ code: null }));
    }, timeoutMs);
    try {
      child = spawn(exe, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
    } catch (err) {
      finish({ error: err.message });
      return;
    }
    child.stdout.on('data', (chunk) => feed(partial.out, chunk));
    child.stderr.on('data', (chunk) => feed(partial.err, chunk));
    child.on('error', (err) => finish({ error: asciiSafe(err.code ? `${err.code}: ${err.message}` : err.message) }));
    // a killed tree closes with taskkill's exit code (1): a timeout is reported as "no exit code", whichever of the timer and `close` settles first
    child.on('close', (code, signal) => finish({ code: timedOut ? null : code, signal }));
  });
}

/** Output lines of a failed run quoted inside a message (the full tail is in the result). */
export const MESSAGE_LOG_LINES = 6;

/** The one text of "Godot was not found": what was looked at. @param {{ tried: string[] }} found a findGodot result without an exe */
export const godotNotFoundMessage = (found) => asciiSafe(`Godot was not found (looked at: ${found.tried.join('; ')})`);

/** True when a runGodot result is a failure: it could not start, was killed on the timeout, or exited with a code other than 0. @param {Awaited<ReturnType<typeof runGodot>>} run */
export const godotRunFailed = (run) => Boolean(run.error) || run.timedOut || run.code !== 0;

/**
 * The one failure text of a Godot run: "<what> failed: could not start: ... | timed out after N s (killed) | exit code N; last output: ...".
 * @param {string} what
 * @param {Awaited<ReturnType<typeof runGodot>>} run
 * @param {number} timeoutMs the timeout the run had
 */
export function describeGodotFailure(what, run, timeoutMs) {
  const lines = run.tail.slice(-MESSAGE_LOG_LINES).join(' | ');
  const why = run.error ? `could not start: ${run.error}` : run.timedOut ? `timed out after ${timeoutMs / 1000} s (killed)` : `exit code ${run.code}`;
  return asciiSafe(`${what} failed: ${why}${lines ? `; last output: ${lines}` : ''}`);
}

/**
 * Runs Godot on the client project: the one-time headless import first when the project was never opened (`needsImport`), then `args`. Both go through `bakeDeps`.
 * Never throws. `step` says which run failed ('import' | 'run'); `message` is the describeGodotFailure text of that run.
 * @param {string} exe
 * @param {string[]} args the arguments of the real run (after the import)
 * @param {{ timeoutMs: number, onLine?: (line: string) => void, what: string }} opts `what`: the name of the real run in the failure text ("the baker")
 * @returns {Promise<{ ok: boolean, step: 'import'|'run', run: Awaited<ReturnType<typeof runGodot>>, tail: string[], seconds: number, message?: string }>}
 *   `run`: the failing run, else the real run; `tail`: the output lines of both runs; `seconds`: the real run's wall time (the failing import's, when it failed)
 */
export async function runGodotProject(exe, args, { timeoutMs, onLine, what }) {
  const tail = [];
  if (bakeDeps.needsImport()) {
    const imported = await bakeDeps.runGodot(exe, ['--headless', '--path', CLIENT_GODOT_DIR, '--import'], { timeoutMs, onLine, cwd: CLIENT_GODOT_DIR });
    tail.push(...imported.tail);
    if (godotRunFailed(imported)) return { ok: false, step: 'import', run: imported, tail, seconds: imported.seconds, message: describeGodotFailure('the Godot project import (clientGodot/.godot was missing)', imported, timeoutMs) };
  }
  const started = Date.now();
  const run = await bakeDeps.runGodot(exe, args, { timeoutMs, onLine, cwd: CLIENT_GODOT_DIR });
  tail.push(...run.tail);
  const seconds = Math.round(((Date.now() - started) / 1000) * 10) / 10;
  if (godotRunFailed(run)) return { ok: false, step: 'run', run, tail, seconds, message: describeGodotFailure(what, run, timeoutMs) };
  return { ok: true, step: 'run', run, tail, seconds };
}

/** The functions `bake` calls; tests replace them (`bakeDeps.runGodot = async () => ({ code: 0, ... })`) and restore the originals afterwards. */
export const bakeDeps = { findGodot, runGodot, needsImport };
