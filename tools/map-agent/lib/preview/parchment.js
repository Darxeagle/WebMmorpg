// `preview --look parchment`: the REAL render of the map. The compiled client file of the state that is drawn (in memory, buildOutputs; a dry run included) is written to a
// scratch folder and the Godot client's offline overview tool draws it with the real ground view and the real parchment look:
//
//   godot --path clientGodot res://tools/map_overview.tscn -- --map=<id> --client-file=<scratch>/<id>.client.json --baked=0 --look=parchment --out=<scratch>/out [--region=x,y,w,h]
//
// It needs a real window (about 5-20 s) and Godot found by lib/bake/godot.js (findGodot); both calls go through `bakeDeps`, the seam the tests replace. Nothing here throws:
// the result says `missing` (no Godot: PRV-118) or `failed` (PRV-119) or `ok`, and the caller falls back to the schematic picture it already has. Only the process this run
// spawned is ever killed (runGodot, on a timeout); the scratch folder is removed afterwards and nothing is written into shared/ or into the work copy.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { asciiSafe } from '../kernel/diagnostics.js';
import { buildOutputs } from '../compile/compileWorking.js';
import { bakeDeps, runGodotProject, godotNotFoundMessage, CLIENT_GODOT_DIR, GODOT_PLACES_HINT, MESSAGE_LOG_LINES } from '../bake/godot.js';

/** The picture map_overview.gd writes for the parchment look (`overview_<look id>.png`). */
export const OVERVIEW_FILE = 'overview_parchment.png';
/** Kill Godot after this many seconds (a forest of a thousand zones takes minutes to build; the ground is baked, so only the preview waits for it). */
export const PARCHMENT_TIMEOUT_SEC = 1200;

/**
 * @param {object} args
 * @param {import('../bridge/editorBridge.js').MapModel} args.model the state that is drawn
 * @param {import('../geom/poly.js').Point[][]} args.polygons the territory polygons
 * @param {string} args.mapId
 * @param {string} args.outFile where the picture is written (the parent folder is created)
 * @param {import('../decor/registry.js').DecorRegistry|string|null} [args.decorRegistry]
 * @param {{x:number,y:number,w:number,h:number}|null} [args.region] world rectangle to show (default: the bounds of the map's ground and obstacles)
 * @param {string} [args.godot] the Godot executable (default: env MAP_AGENT_GODOT, env GODOT, the default install, godot on PATH)
 * @param {Record<string, string|undefined>} [args.env]
 * @param {(line: string) => void} [args.log]
 * @param {number} [args.timeoutSec]
 * @returns {Promise<{ status: 'ok'|'missing'|'failed', message?: string, hint?: string, png?: string, bytes?: number, seconds?: number, godot?: { exe: string, source: string }, tail?: string[] }>}
 */
export async function renderParchment({ model, polygons, mapId, outFile, decorRegistry = null, region = null, godot, env = process.env, log = () => {}, timeoutSec = PARCHMENT_TIMEOUT_SEC }) {
  const found = bakeDeps.findGodot({ param: godot, env });
  if (!found.exe) return { status: 'missing', message: godotNotFoundMessage(found), hint: GODOT_PLACES_HINT };
  const used = { exe: found.exe, source: found.source };
  let scratch = null;
  try {
    const built = buildOutputs(model, polygons, decorRegistry);
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'map-agent-look-'));
    const clientFile = path.join(scratch, `${mapId}.client.json`);
    const outDir = path.join(scratch, 'out');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(clientFile, built.clientText);
    const args = ['--path', CLIENT_GODOT_DIR, 'res://tools/map_overview.tscn', '--', `--map=${mapId}`, `--client-file=${clientFile}`, '--baked=0', '--look=parchment', `--out=${outDir}`];
    if (region) args.push(`--region=${region.x},${region.y},${region.w},${region.h}`);
    // the project import (when the client project was never opened), then the overview render; one failure text for both (runGodotProject)
    const res = await runGodotProject(found.exe, args, { timeoutMs: timeoutSec * 1000, onLine: (line) => log(`godot: ${line}`), what: 'the Godot overview render' });
    const run = res.run;
    if (!res.ok) return { status: 'failed', message: res.message, godot: used, tail: res.tail.slice(-60), seconds: run.seconds };
    const produced = path.join(outDir, OVERVIEW_FILE);
    if (!fs.existsSync(produced)) return { status: 'failed', message: asciiSafe(`the Godot overview render exited 0 but wrote no ${OVERVIEW_FILE}; last output: ${run.tail.slice(-MESSAGE_LOG_LINES).join(' | ')}`), godot: used, tail: res.tail.slice(-60), seconds: run.seconds };
    const bytes = fs.readFileSync(produced);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, bytes);
    return { status: 'ok', png: outFile, bytes: bytes.length, seconds: Math.round(run.seconds * 10) / 10, godot: used, tail: run.tail.slice(-10) };
  } catch (err) {
    return { status: 'failed', message: asciiSafe(`the parchment render could not be prepared: ${err?.message ?? err}`), godot: used };
  } finally {
    if (scratch) {
      try {
        fs.rmSync(scratch, { recursive: true, force: true });
      } catch {
        /* a leftover temp folder is harmless */
      }
    }
  }
}
