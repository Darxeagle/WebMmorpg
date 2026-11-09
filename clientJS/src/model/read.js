// Null-safe readers for server JSON payloads (the JS counterpart of Godot's `Wire`, read side only).
//
// The net layer already strips JSON nulls and hands ids over as numbers, but a model must not blow up on a payload
// that still has one: every reader treats `null` / `undefined` as "absent -> default".
//
// Positions are plain `{x, y}` objects (z is always 0 on the wire and ignored).

import { normalizeCss } from '../core/color.js';

/** "No id" marker. NPC ids are NEGATIVE numbers and -1 is a real NPC, so "none" is `null`; test with `!= null`. */
export const NO_ID = null;

/** Reads an id: always a real integer number (never a float like -4.0 or a numeric string). */
export function intId(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) + 0 : 0; // + 0 turns -0 into 0
}

/** `{x, y, z}` -> `{x, y}` (a missing or malformed value is the origin). */
export function vec(d) {
    if (d && typeof d === 'object') return { x: toNum(d.x, 0), y: toNum(d.y, 0) };
    return { x: 0, y: 0 };
}

/** Like `vec`, but keeps "absent" distinguishable: returns `null` when `d` is not an object. */
export function optVec(d) {
    return d && typeof d === 'object' ? vec(d) : null;
}

function toNum(v, dflt) {
    if (v === null || v === undefined) return dflt;
    const n = Number(v);
    return Number.isFinite(n) ? n : dflt;
}

/** Reads a field ASP.NET might serialize camelCase or PascalCase (AuthResult is dual-read); `fallback` when neither is present. */
export function either(d, camel, pascal, fallback = null) {
    if (d == null) return fallback;
    if (d[camel] !== undefined && d[camel] !== null) return d[camel];
    if (d[pascal] !== undefined && d[pascal] !== null) return d[pascal];
    return fallback;
}

/** `d[key]` as a number; absent / null / NaN -> `dflt`. */
export function num(d, key, dflt = 0) {
    return d ? toNum(d[key], dflt) : dflt;
}

/** `d[key]` as a string; absent / null -> `dflt`. */
export function text(d, key, dflt = '') {
    const v = d ? d[key] : undefined;
    return v === null || v === undefined ? dflt : String(v);
}

/** `d[key]` as a boolean; absent / null -> `dflt`. */
export function flag(d, key, dflt = false) {
    const v = d ? d[key] : undefined;
    return v === null || v === undefined ? dflt : Boolean(v);
}

/** `d[key]` when it is an array, else a fresh empty one. */
export function list(d, key) {
    const v = d ? d[key] : undefined;
    return Array.isArray(v) ? v : [];
}

/**
 * A server colour ("#rgb", "#rrggbb", "#rrggbbaa", "#rgba") -> the lower-case "#rrggbb" / "#rrggbbaa" form, or
 * `fallback` when it is anything else. Colours stay CSS strings in the models; the renderer converts them.
 */
export function color(s, fallback = '#ffffff') {
    return normalizeCss(s, fallback);
}
