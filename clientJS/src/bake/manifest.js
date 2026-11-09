// The baked map's manifest and tile addressing. Port of the pure half of clientGodot/src/world/map_bake.gd (names kept).
//
// A bake lives at `<origin>/maps/<id>/<id>.bake/`: `<id>.bake.json` plus `lod<N>/t_<col>_<row>.webp`, 512 px opaque tiles, row-major,
// pixel (0,0) top-left, +y down. LODs are listed finest first. The manifest's own `tiles[]` is redundant (always the name pattern) and ignored.
import { assetUrl, fetchJson } from '../net/assets.js';
import { cssToRgb } from '../core/color.js';

export const MANIFEST_VERSION = 1;
export const TILE_PX = 512;
/** The LODs a bake makes (finest first): px per world unit and how far the pyramid reaches beyond the map extent. Used by the flat fallback. */
export const DEFAULT_LODS = [
    { pxPerUnit: 1.0, margin: 400 },
    { pxPerUnit: 0.5, margin: 1600 },
    { pxPerUnit: 0.2, margin: 5000 },
];

export function bakeDir(mapId) { return `/maps/${mapId}/${mapId}.bake`; }
export function manifestPath(mapId) { return `${bakeDir(mapId)}/${mapId}.bake.json`; }
export function tileName(lod, col, row) { return `lod${lod}/t_${col}_${row}.webp`; }

/** Full tile URL; `hash` (the manifest's input_hash) is added as `?v=` so a re-bake never serves a stale cached tile. */
export function tileUrl(origin, mapId, lod, col, row, hash) {
    const v = hash ? `?v=${hash.slice(0, 12)}` : '';
    return `${assetUrl(origin, `${bakeDir(mapId)}/${tileName(lod, col, row)}`)}${v}`;
}

/** '#rrggbb' -> 0xrrggbb (a fallback paper colour on a bad value). */
export function parseColor(s, fallback = 0x9a7e4c) {
    return cssToRgb(s, fallback);
}

function rectOf(a) {
    if (!Array.isArray(a) || a.length !== 4) return null;
    const [x, y, w, h] = a.map(Number);
    return [x, y, w, h].every(Number.isFinite) && w > 0 && h > 0 ? { x, y, w, h } : null;
}

/**
 * The lattice of one LOD: `bounds` {x,y,w,h} grown by `margin`, snapped outward to whole tiles of `tilePx` px at `pxPerUnit`.
 * Returns the parsed-LOD shape {pxPerUnit, x, y, w, h, cols, rows, tileWorld}.
 */
export function grid(bounds, margin, pxPerUnit, tilePx = TILE_PX) {
    const tileWorld = tilePx / pxPerUnit;
    const gx0 = bounds.x - margin;
    const gy0 = bounds.y - margin;
    const gx1 = bounds.x + bounds.w + margin;
    const gy1 = bounds.y + bounds.h + margin;
    const x = Math.floor(gx0 / tileWorld) * tileWorld;
    const y = Math.floor(gy0 / tileWorld) * tileWorld;
    const cols = Math.max(1, Math.ceil((gx1 - x) / tileWorld));
    const rows = Math.max(1, Math.ceil((gy1 - y) / tileWorld));
    return { pxPerUnit, x, y, w: cols * tileWorld, h: rows * tileWorld, cols, rows, tileWorld };
}

/**
 * Validates a parsed manifest JSON. Returns null when it is not usable (wrong version, missing or inconsistent field), else
 * {map, inputHash, bounds, tile, outerColor (0xrrggbb), lods: finest first, bytes}.
 */
export function parseManifest(data) {
    if (!data || typeof data !== 'object' || Number(data.version) !== MANIFEST_VERSION) return null;
    if (typeof data.input_hash !== 'string' || !data.input_hash || !Array.isArray(data.lods) || data.lods.length === 0) return null;
    const tile = Number(data.tile);
    const bounds = rectOf(data.bounds);
    if (!(tile >= 64) || !bounds) return null;
    const lods = [];
    for (const raw of data.lods) {
        if (!raw || typeof raw !== 'object') return null;
        const pxPerUnit = Number(raw.px_per_unit);
        const rect = rectOf(raw.rect);
        const cols = Number(raw.cols);
        const rows = Number(raw.rows);
        if (!(pxPerUnit > 0) || !rect || !(cols >= 1) || !(rows >= 1)) return null;
        const tileWorld = tile / pxPerUnit;
        if (Math.abs(rect.w - cols * tileWorld) > 0.01 || Math.abs(rect.h - rows * tileWorld) > 0.01) return null;
        lods.push({ pxPerUnit, x: rect.x, y: rect.y, w: rect.w, h: rect.h, cols, rows, tileWorld });
    }
    lods.sort((a, b) => b.pxPerUnit - a.pxPerUnit);
    return {
        map: String(data.map || ''),
        inputHash: data.input_hash,
        bounds,
        tile,
        outerColor: parseColor(data.outer_color),
        lods,
        bytes: Number(data.bytes) || 0,
    };
}

/** v1 consumes only 512 px tiles (D10). */
export function isSupported(manifest) {
    return !!manifest && manifest.tile === TILE_PX;
}

/**
 * Fetches and parses a map's manifest. Returns null when it is missing (404), unusable or unsupported: the caller then uses the flat
 * fallback. `fetchFn` defaults to the global fetch.
 */
export async function loadManifest(origin, mapId, fetchFn = globalThis.fetch) {
    try {
        const m = parseManifest(await fetchJson(assetUrl(origin, manifestPath(mapId)), fetchFn));
        return isSupported(m) ? m : null;
    } catch {
        return null;
    }
}
