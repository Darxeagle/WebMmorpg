// An animated sprite set (set.json, format 1) parsed into plain data. Port of clientGodot/src/logic/sprite_set_def.gd. Sets are 4-way (S, E, N
// stored, W = E mirrored) but up to 8 stored sectors work: a sector without a row takes the nearest exact one (ties go to the next one
// counter-clockwise), so NE -> N, SE -> E, NW -> E mirrored, SW -> S for the Warlord; the table is computed here, never written by hand.
//
// Validation is trimmed to what a broken file needs to be refused safely (the art pipeline owns rules R1-R10): `parseSpriteSet` returns
// `{ def, errors }`, def is null when any error was found.
import { COMPASS, SECTORS } from './worldSpace.js';

const HALF_TURN = 4;
export const DEFAULT_PLATE_HEIGHT_PX = 72;
export const DEFAULT_SKILL_CLIP = 'attack';
export const REQUIRED_CLIP = 'idle';
const DEFAULT_IDLE_BOB_HZ = 0.7;
const SHEET_MAX_PX = 2048;
const CELL_MULTIPLE = 16;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isWhole = (v) => isNum(v) && Math.floor(v) === v;

/** One named animation: an ordered list of poses. */
export class Clip {
    constructor(name) {
        this.name = name;
        /** Pose names in play order. */
        this.frames = [];
        /** Two ints per frame: the sheet index and the column of its pose. */
        this.cells = [];
        this.fps = 1;
        this.loop = false;
        /** Index of the frame on which the hit / launch happens (default: the last frame). */
        this.strike = 0;
        /** px/s at which the cycle looks right; 0 = none. */
        this.refSpeed = 0;
    }

    frameCount() { return this.frames.length; }
    sheetOf(frame) { return this.cells[frame * 2]; }
    columnOf(frame) { return this.cells[frame * 2 + 1]; }
    durationMs() { return (this.frames.length / this.fps) * 1000; }
}

export class SpriteSetDef {
    constructor() {
        this.id = '';
        this.scale = 1;
        this.cellW = 0;
        this.cellH = 0;
        this.pivotX = 0;
        this.pivotY = 0;
        /** What is clickable, foot-relative, y up: {x, y, w, h}. */
        this.pick = { x: 0, y: 0, w: 0, h: 0 };
        this.plateHeight = DEFAULT_PLATE_HEIGHT_PX;
        this.footprint = 0;
        this.stored = [];
        this.idleBobPx = 0;
        this.idleBobHz = DEFAULT_IDLE_BOB_HZ;
        this.walkBobPx = 0;
        this.walkSwayRad = 0;
        /** [{url, w, h, poses}] */
        this.sheets = [];
        /** pose name -> {sheet, col} */
        this.poseCells = new Map();
        /** clip name -> Clip */
        this.clips = new Map();
        this.dirRow = new Array(SECTORS).fill(0);
        this.dirMirrored = new Array(SECTORS).fill(0);
        this.skillDefault = DEFAULT_SKILL_CLIP;
        this.skillByClass = new Map();
        this.skillById = new Map();
    }

    clip(name) { return this.clips.get(name) ?? null; }

    /** Which clip a cast plays: skill id, then skill class, then the set's default (the clip may be missing from the set). */
    clipForSkill(skillId, skillClass) {
        if (skillId !== '' && this.skillById.has(skillId)) return this.skillById.get(skillId);
        if (skillClass !== '' && this.skillByClass.has(skillClass)) return this.skillByClass.get(skillClass);
        return this.skillDefault;
    }

    /** The stored row a sector is drawn from. */
    rowOf(sector) { return this.dirRow[((sector % SECTORS) + SECTORS) % SECTORS]; }
    /** 1 when that sector is drawn flipped. */
    mirroredOf(sector) { return this.dirMirrored[((sector % SECTORS) + SECTORS) % SECTORS]; }

    /** Radius of the selection ring: the set's footprint, else what the pick width gives a static sprite of that width. */
    footprintPx(ringRadiusOfWidth) {
        return this.footprint > 0 ? this.footprint : ringRadiusOfWidth(this.pick.w);
    }

    /** Number of pose columns of sheet `i`. */
    columns(i) { return this.sheets[i].poses.length; }
    /** Number of stored rows. */
    rows() { return this.stored.length; }
    /**
     * A set with ONE stored row (the owner's frames + mirror decision, 2026-10-25): the art faces right and is never turned by the sector
     * table; ActorAnimator flips it by facingLeft instead.
     */
    isOneRow() { return this.stored.length === 1; }
}

/** The closest sector with an exact entry; at equal distance the next one counter-clockwise (+1) wins. */
function nearestExact(exact, sector) {
    for (let distance = 1; distance <= HALF_TURN; distance++) {
        const ahead = (sector + distance) % SECTORS;
        if (exact[ahead]) return ahead;
        const behind = (((sector - distance) % SECTORS) + SECTORS) % SECTORS;
        if (exact[behind]) return behind;
    }
    return 0;
}

function readFace(d, def, errors) {
    const before = errors.length;
    const face = d.face;
    if (!face || typeof face !== 'object') { errors.push('R6: face must be an object {stored, mirror}'); return; }
    const raw = face.stored;
    if (!Array.isArray(raw) || raw.length === 0) { errors.push('R6: face.stored must list at least one compass name'); return; }
    const rowOf = new Map();
    for (let i = 0; i < raw.length; i++) {
        const n = raw[i];
        if (typeof n !== 'string' || !COMPASS.includes(n)) { errors.push(`R6: face.stored[${i}]: unknown compass name ${JSON.stringify(n)}`); continue; }
        if (rowOf.has(n)) { errors.push(`R6: face.stored[${i}]: ${n} is listed twice`); continue; }
        rowOf.set(n, i);
        def.stored.push(n);
    }
    const mirror = face.mirror ?? {};
    const mirrorOf = new Map();
    for (const key of Object.keys(mirror)) {
        const target = mirror[key];
        if (!COMPASS.includes(key)) errors.push(`R6: face.mirror: unknown compass name ${key}`);
        else if (rowOf.has(key)) errors.push(`R6: face.mirror.${key}: that sector is stored, it cannot also be mirrored`);
        else if (typeof target !== 'string' || !rowOf.has(target)) errors.push(`R6: face.mirror.${key}: target ${JSON.stringify(target)} is not in face.stored`);
        else mirrorOf.set(key, target);
    }
    if (errors.length > before) return;
    const exact = new Array(SECTORS).fill(0);
    for (let s = 0; s < SECTORS; s++) {
        const compass = COMPASS[s];
        exact[s] = 1;
        if (rowOf.has(compass)) { def.dirRow[s] = rowOf.get(compass); def.dirMirrored[s] = 0; }
        else if (mirrorOf.has(compass)) { def.dirRow[s] = rowOf.get(mirrorOf.get(compass)); def.dirMirrored[s] = 1; }
        else exact[s] = 0;
    }
    for (let s = 0; s < SECTORS; s++) {
        if (!exact[s]) {
            const source = nearestExact(exact, s);
            def.dirRow[s] = def.dirRow[source];
            def.dirMirrored[s] = def.dirMirrored[source];
        }
    }
}

function readSheets(d, def, baseUrl, errors) {
    const raw = d.sheets;
    if (!Array.isArray(raw) || raw.length === 0) { errors.push('R7: sheets must list at least one sheet'); return; }
    raw.forEach((s, i) => {
        if (!s || typeof s.file !== 'string' || s.file === '' || /[\\/]/.test(s.file)) { errors.push(`R7: sheets[${i}].file must be a plain file name`); return; }
        const size = s.size;
        if (!Array.isArray(size) || size.length !== 2 || !isWhole(size[0]) || !isWhole(size[1]) || size[0] > SHEET_MAX_PX || size[1] > SHEET_MAX_PX) {
            errors.push(`R7: sheets[${i}].size must be [w, h] whole numbers <= ${SHEET_MAX_PX}`);
            return;
        }
        const poses = s.poses;
        if (!Array.isArray(poses) || poses.length === 0 || poses.some((p) => typeof p !== 'string' || p === '')) { errors.push(`R7: sheets[${i}].poses must name at least one pose`); return; }
        if (size[0] !== poses.length * def.cellW || size[1] !== def.stored.length * def.cellH) {
            errors.push(`R7: sheets[${i}].size ${size[0]}x${size[1]} must be ${poses.length * def.cellW}x${def.stored.length * def.cellH} (poses x rows of cells)`);
            return;
        }
        poses.forEach((p, col) => {
            if (def.poseCells.has(p)) errors.push(`R7: pose ${p} is listed twice`);
            else def.poseCells.set(p, { sheet: i, col });
        });
        def.sheets.push({ url: baseUrl + s.file, w: size[0], h: size[1], poses: poses.slice() });
    });
}

function readClips(d, def, errors) {
    const raw = d.clips;
    if (!raw || typeof raw !== 'object') { errors.push('R8: clips must be an object with at least an idle clip'); return; }
    if (!(REQUIRED_CLIP in raw)) errors.push('R8: clips.idle is missing (every set needs it)');
    for (const key of Object.keys(raw)) {
        const src = raw[key];
        if (!src || typeof src !== 'object') { errors.push(`R8: clips.${key} must be an object`); continue; }
        const c = new Clip(key);
        let clean = true;
        const frames = src.frames;
        if (!Array.isArray(frames) || frames.length === 0) {
            errors.push(`R8: clips.${key}.frames must list at least one pose`);
            clean = false;
        } else {
            for (const pose of frames) {
                const at = typeof pose === 'string' ? def.poseCells.get(pose) : null;
                if (at) { c.frames.push(pose); c.cells.push(at.sheet, at.col); }
                else { errors.push(`R8: clips.${key}.frames: pose ${JSON.stringify(pose)} is not in any sheet`); clean = false; }
            }
        }
        if (isNum(src.fps) && src.fps > 0) c.fps = src.fps;
        else { errors.push(`R8: clips.${key}.fps must be a number > 0`); clean = false; }
        if (typeof src.loop === 'boolean') c.loop = src.loop;
        else { errors.push(`R8: clips.${key}.loop must be true or false`); clean = false; }
        const count = Array.isArray(frames) ? frames.length : 0;
        c.strike = Math.max(count - 1, 0);
        if ('strike' in src) {
            if (isWhole(src.strike) && src.strike >= 0 && src.strike < count) c.strike = src.strike;
            else { errors.push(`R8: clips.${key}.strike must be a frame index 0..${count - 1}`); clean = false; }
        }
        if ('ref_speed' in src) {
            if (isNum(src.ref_speed) && src.ref_speed > 0) c.refSpeed = src.ref_speed;
            else { errors.push(`R8: clips.${key}.ref_speed must be a number > 0`); clean = false; }
        }
        if (clean) def.clips.set(key, c);
    }
}

function readOptional(d, def, errors) {
    if ('plate_height' in d) {
        if (isNum(d.plate_height) && d.plate_height > 0) def.plateHeight = d.plate_height;
        else errors.push('R9: plate_height must be a number > 0');
    }
    if ('footprint' in d) {
        if (isNum(d.footprint) && d.footprint > 0) def.footprint = d.footprint;
        else errors.push('R9: footprint must be a number > 0');
    }
    const sk = d.skills;
    if (sk && typeof sk === 'object') {
        if (typeof sk.default === 'string') def.skillDefault = sk.default;
        for (const [part, target] of [['class', def.skillByClass], ['skill', def.skillById]]) {
            const table = sk[part];
            if (!table || typeof table !== 'object') continue;
            for (const key of Object.keys(table)) if (typeof table[key] === 'string') target.set(key, table[key]);
        }
    }
    const m = d.motion;
    if (m && typeof m === 'object') {
        if (isNum(m.idle_bob_px) && m.idle_bob_px >= 0) def.idleBobPx = m.idle_bob_px;
        if (isNum(m.idle_bob_hz) && m.idle_bob_hz >= 0) def.idleBobHz = m.idle_bob_hz;
        if (isNum(m.walk_bob_px) && m.walk_bob_px >= 0) def.walkBobPx = m.walk_bob_px;
        if (isNum(m.walk_sway_deg) && m.walk_sway_deg >= 0) def.walkSwayRad = (m.walk_sway_deg * Math.PI) / 180;
    }
}

/**
 * @param {object} d parsed set.json
 * @param {string} baseUrl the set's folder URL with a trailing slash (sheet files are resolved against it)
 * @returns {{def: SpriteSetDef|null, errors: string[]}}
 */
export function parseSpriteSet(d, baseUrl = '') {
    const errors = [];
    const def = new SpriteSetDef();
    if (!d || typeof d !== 'object' || Array.isArray(d)) return { def: null, errors: ['R1: set.json must be an object'] };
    if (d.format !== 1) errors.push(`R1: format must be 1, got ${JSON.stringify(d.format)}`);
    if (typeof d.id === 'string' && /^[a-z][a-z0-9_]{2,40}$/.test(d.id)) def.id = d.id;
    else errors.push(`R1: id must match ^[a-z][a-z0-9_]{2,40}$, got ${JSON.stringify(d.id)}`);
    if ('scale' in d) {
        if (isNum(d.scale) && d.scale > 0) def.scale = d.scale;
        else errors.push('R2: scale must be a number > 0');
    }
    const cell = d.cell;
    if (Array.isArray(cell) && cell.length === 2 && isWhole(cell[0]) && isWhole(cell[1]) && cell[0] > 0 && cell[1] > 0
        && cell[0] % CELL_MULTIPLE === 0 && cell[1] % CELL_MULTIPLE === 0) {
        def.cellW = cell[0];
        def.cellH = cell[1];
    } else {
        errors.push(`R3: cell must be [w, h], multiples of ${CELL_MULTIPLE}`);
    }
    const pivot = d.pivot;
    if (Array.isArray(pivot) && pivot.length === 2 && isWhole(pivot[0]) && isWhole(pivot[1]) && def.cellW > 0 && pivot[0] === def.cellW / 2 && pivot[1] >= 0 && pivot[1] < def.cellH) {
        def.pivotX = pivot[0];
        def.pivotY = pivot[1];
    } else {
        errors.push('R4: pivot must be whole numbers [cell.x / 2, y] with 0 <= y < cell.y');
    }
    const pick = d.pick;
    if (Array.isArray(pick) && pick.length === 4 && pick.every(isNum) && pick[2] > 0 && pick[3] > 0 && pick[1] === 0) {
        def.pick = { x: pick[0], y: pick[1], w: pick[2], h: pick[3] };
    } else {
        errors.push('R5: pick must be [x, 0, w, h]');
    }
    readFace(d, def, errors);
    if (def.stored.length > 0 && def.cellW > 0) readSheets(d, def, baseUrl, errors);
    if (def.poseCells.size > 0) readClips(d, def, errors);
    readOptional(d, def, errors);
    return errors.length ? { def: null, errors } : { def, errors };
}
