// Helpers for the JSON wire format (port of clientGodot/src/net/wire.gd).
//
// Outgoing: the .NET server reads integer fields with GetInt32(), which rejects "5.0", fractions, NaN and
// Infinity (the packet is then dropped silently), so every id, coordinate and count goes through int() first.
// Incoming: the server sends explicit JSON nulls all the time; stripNulls() removes them at the network boundary so
// "absent or null" means the same thing everywhere downstream. READING a payload is model/read.js's job (the only reader);
// this file is the write side plus the frame-size rule.

/** The server reads each client frame into an 8192-byte buffer in ONE receive: keep every frame below it. */
export const MAX_FRAME_BYTES = 8192;

/** Removes every object key whose value is null, recursively and IN PLACE (arrays are walked; their own null elements stay). */
export function stripNulls(value) {
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            const v = value[i];
            if (v !== null && typeof v === 'object') stripNulls(v);
        }
    } else if (value !== null && typeof value === 'object') {
        for (const key of Object.keys(value)) {
            const v = value[key];
            if (v === null) delete value[key];
            else if (typeof v === 'object') stripNulls(v);
        }
    }
    return value;
}

/** A wire id as an integer (Godot's int(): truncates; anything that is not a finite number becomes 0). NPC ids are NEGATIVE: -1 is a real NPC. The one rule is the model's reader. */
export { intId as id } from '../model/read.js';

/** A number rounded to the nearest integer, halves away from zero (Godot's roundf); never -0, never NaN. */
export function int(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    const r = Math.sign(n) * Math.round(Math.abs(n));
    return r + 0; // turns -0 into 0
}

/** The {x, y, z} shape MoveRequest/CastSkillStart expect: integer coordinates, z always 0. Takes (x, y) or one {x, y} object. */
export function point(x, y) {
    if (x !== null && typeof x === 'object') return { x: int(x.x), y: int(x.y), z: 0 };
    return { x: int(x), y: int(y), z: 0 };
}

/** UTF-8 size of a string in bytes. */
export function byteLength(s) {
    return new TextEncoder().encode(s).length;
}

/** Whether a serialized frame fits the server's receive buffer (strictly below 8 KB). */
export function frameFits(frameText) {
    // UTF-16 length * 3 is an upper bound of the UTF-8 size: only measure exactly when it could matter.
    if (frameText.length * 3 < MAX_FRAME_BYTES) return true;
    return byteLength(frameText) < MAX_FRAME_BYTES;
}
