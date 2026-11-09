// Parsing and serialising map files, byte-compatible with the editor.
//
// The editor saves `JSON.stringify(model.toJSON(), null, 2)` (2-space indent, no trailing newline). We write
// exactly that, plus `extras`: top-level keys that MapModel.fromJSON/toJSON would DROP (it copies a fixed key
// list). Quirks of MapModel.fromJSON that this module neutralises:
//   - unknown TOP-LEVEL keys are dropped            -> kept in `extras` and re-attached on save
//   - extra fields on polygon VERTICES are dropped  -> re-attached by index after parsing
//     (obstaclePolygons / zones / colorZones points; `holes` and `road.path` are not normalised by the editor
//     and keep their extras on their own)
//   - it aliases its input arrays (navMesh, bakedObstacles, groups, grid.walls ...): we always parse a fresh
//     JSON text and never share the raw object with anything else
//   - an agent-written road/blob is not a fixed point of load/save (float vertices are rounded on reload):
//     commit() runs canonicalize() so what is in memory and on disk is always a fixed point.
// Per-shape unknown fields (road, tags ...) already survive MapModel (its normalisers spread `...p`).

import { MapModel } from '../bridge/editorBridge.js';
import { AgentError } from '../kernel/errors.js';
import { parseJsonText } from '../kernel/fsStore.js';

/**
 * Top-level keys MapModel.toJSON() emits. `decor` and `look` are written only when the map has some, so the keys come from a model that has
 * both (otherwise they would be taken for unknown extras).
 */
export const MODEL_KEYS = Object.freeze(Object.keys(Object.assign(new MapModel(), { decor: [{}], look: 'x' }).toJSON()));
const MODEL_KEY_SET = new Set(MODEL_KEYS);

const VERTEX_ARRAYS = ['obstaclePolygons', 'zones', 'colorZones'];

function restoreVertexExtras(raw, model) {
  for (const arrayName of VERTEX_ARRAYS) {
    const rawShapes = raw[arrayName];
    if (!Array.isArray(rawShapes)) continue;
    rawShapes.forEach((rawShape, i) => {
      const rawPoints = rawShape?.points;
      const modelPoints = model[arrayName][i]?.points;
      if (!Array.isArray(rawPoints) || !modelPoints) return;
      rawPoints.forEach((rawPoint, j) => {
        if (!rawPoint || typeof rawPoint !== 'object' || !modelPoints[j]) return;
        for (const key of Object.keys(rawPoint)) {
          if (key !== 'x' && key !== 'y') modelPoints[j][key] = rawPoint[key];
        }
      });
    });
  }
}

/**
 * Parses a map file's text into a MapModel plus the `extras` MapModel cannot carry. A leading BOM is ignored.
 * @param {string} text
 * @param {{ source?: string }} [opts] file name used in error messages
 * @returns {{ model: MapModel, extras: Record<string, unknown> }}
 * @throws {AgentError} DOC-004 when the text is not a valid map
 */
export function parseMapText(text, { source = 'map.json' } = {}) {
  let raw;
  try {
    raw = parseJsonText(text);
  } catch (err) {
    throw new AgentError('DOC-004', `${source} is not valid JSON: ${err.message}`, { where: { kind: 'file', name: source } });
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AgentError('DOC-004', `${source} must contain a JSON object`, { where: { kind: 'file', name: source } });
  }
  let model;
  try {
    model = MapModel.fromJSON(raw);
    restoreVertexExtras(raw, model);
  } catch (err) {
    throw new AgentError('DOC-004', `${source} is not a valid map: ${err.message}`, { where: { kind: 'file', name: source } });
  }
  const extras = {};
  for (const key of Object.keys(raw)) if (!MODEL_KEY_SET.has(key)) extras[key] = raw[key];
  return { model, extras };
}

/**
 * Serialises like the editor: `JSON.stringify({ ...model.toJSON(), ...extras }, null, 2)`, no trailing newline.
 * (An extras key that collides with a model key is ignored instead of overriding the model.)
 * @param {MapModel} model
 * @param {Record<string, unknown>} [extras]
 * @returns {string}
 */
export function serializeMap(model, extras = {}) {
  const out = { ...model.toJSON() };
  for (const key of Object.keys(extras)) if (!(key in out)) out[key] = extras[key];
  return JSON.stringify(out, null, 2);
}

/**
 * Round-trips (serialise -> parse -> serialise) until the text is a fixed point, so the in-memory model and
 * the bytes on disk agree and re-saving never produces a diff. Normally converges on the first pass.
 * @param {MapModel} model
 * @param {Record<string, unknown>} extras
 * @returns {{ text: string, model: MapModel, extras: Record<string, unknown>, changed: boolean }}
 *   `changed` is true when normalisation altered something (the returned model/extras are then the re-parsed
 *   ones; `model`/`extras` of the input are untouched).
 */
export function canonicalize(model, extras = {}) {
  let text = serializeMap(model, extras);
  for (let pass = 0; pass < 4; pass++) {
    const reparsed = parseMapText(text);
    const next = serializeMap(reparsed.model, reparsed.extras);
    if (next === text) {
      return pass === 0 ? { text, model, extras, changed: false } : { text, model: reparsed.model, extras: reparsed.extras, changed: true };
    }
    text = next;
  }
  throw new AgentError('DOC-004', 'map serialisation did not converge to a fixed point after 4 passes', { where: { kind: 'map' } });
}
