// The one world <-> screen transform (D12), pure and allocation-free. Port of clientGodot/src/logic/world_space.gd (zoom part) and
// view_scale.gd (uiScale).
//
//   screen = (world - focus) * s + viewport / 2        s = zoom * uiScale
//
// World units are the server's px (+x right, +y DOWN the screen), screen units are CSS px. `zoom` is the player's zoom (1 = a world px is
// a UI px); `uiScale` converts UI px (the 560x420 reference layout) to CSS px.

import { uiScaleFor, UI_REF_W, UI_REF_H, UI_SCALE_MIN, UI_SCALE_MAX } from '../core/uiScale.js';

export const ZOOM_MIN = 0.18;
export const ZOOM_MAX = 2.0;
export const ZOOM_MAX_PHONE = 3.0;
export const PHONE_START_ZOOM = 0.7;
/** Zoom factor of one wheel notch (wheel up zooms in). */
export const ZOOM_STEP = 1.12;
/** Rate of the exponential approach of the shown zoom to the asked one, 1 / s (about 0.2 s to cover 95 %). */
export const ZOOM_SMOOTH_PER_SEC = 14;
/** The shown zoom snaps onto the target when the two are this close (relative). */
export const ZOOM_SNAP = 0.002;

// The uiScale rule lives in core/uiScale.js (shared with the HUD viewport); re-exported here for the world code.
export { UI_REF_W, UI_REF_H, UI_SCALE_MIN, UI_SCALE_MAX, uiScaleFor };

/**
 * How far from the player (world units, per axis) the server always has every NPC, monster and player spawned: SpatialGrid `CellSize` x
 * `ViewRadiusCells` in `server/src/appsettings.json` (the player may stand at the edge of its cell, so only this much is guaranteed). The
 * test `tests/render/serverViewRadius.test.js` keeps the two equal.
 */
export const SERVER_VIEW_RADIUS = 1500;
/** Slack kept inside it: a sprite's half size plus the server running ahead of the interpolated position the camera follows. */
export const VIEW_MARGIN = 150;

/**
 * The smallest zoom at which the screen still shows only what the server has spawned (nothing pops in on screen), for a viewport of
 * `width` x `height` CSS px at `uiScale`: the longer side must fit into twice the guaranteed radius. Never below ZOOM_MIN.
 */
export function minZoomFor(width, height, uiScale) {
    const half = SERVER_VIEW_RADIUS - VIEW_MARGIN;
    const need = Math.max(width, height) / (2 * half * Math.max(uiScale, 1e-6));
    return Math.max(ZOOM_MIN, need);
}

/** The nearest zoom allowed. */
export function maxZoomFor(isPhone) {
    return isPhone ? ZOOM_MAX_PHONE : ZOOM_MAX;
}

/** `zoom` kept between `minZoom` (see minZoomFor) and the nearest allowed; on a screen so large that the two cross, the minimum wins. */
export function clampZoom(zoom, isPhone, minZoom = ZOOM_MIN) {
    return Math.max(minZoom, Math.min(maxZoomFor(isPhone), zoom));
}

/** `zoom` moved by `steps` wheel notches (positive = closer, fractions allowed), clamped to the limits. */
export function zoomAfterSteps(zoom, steps, isPhone, minZoom = ZOOM_MIN) {
    return clampZoom(zoom * Math.pow(ZOOM_STEP, steps), isPhone, minZoom);
}

/**
 * One frame of the smoothing: `current` moves toward `target` on a straight line in log space (zooming is multiplicative, so in and out
 * feel alike), frame-rate independent, and lands exactly on `target` once within ZOOM_SNAP.
 */
export function smoothZoom(current, target, dt) {
    if (!(current > 0) || !(target > 0)) return target;
    const t = 1 - Math.exp(-ZOOM_SMOOTH_PER_SEC * Math.max(dt, 0));
    const next = current * Math.pow(target / current, t);
    return Math.abs(next / target - 1) < ZOOM_SNAP ? target : next;
}

/**
 * The mutable view: viewport size, focus (world), zoom and uiScale. All conversions write into caller-owned `out` objects ({x, y} or
 * {x, y, w, h}) so a frame allocates nothing.
 */
export class WorldView {
    constructor() {
        this.width = 1;
        this.height = 1;
        this.focusX = 0;
        this.focusY = 0;
        this.zoom = 1;
        this.uiScale = 1;
        /** A scale published by the HUD viewport (null = compute it from the size): both then use one number, also while the height is frozen. */
        this.uiScaleOverride = null;
        /** zoom * uiScale: CSS px per world px. */
        this.s = 1;
    }

    /** Sets the viewport size (CSS px) and recomputes uiScale. */
    resize(width, height) {
        this.width = Math.max(1, width);
        this.height = Math.max(1, height);
        this.uiScale = this.uiScaleOverride ?? uiScaleFor(this.width, this.height);
        this.s = this.zoom * this.uiScale;
    }

    /** The farthest-out zoom for the current viewport that does not show beyond the server's spawn radius. */
    minZoom() {
        return minZoomFor(this.width, this.height, this.uiScale);
    }

    /** Pins uiScale to the HUD's number (null goes back to computing it from the viewport size). */
    setUiScale(scale) {
        this.uiScaleOverride = scale > 0 ? scale : null;
        this.resize(this.width, this.height);
    }

    set(focusX, focusY, zoom) {
        this.focusX = focusX;
        this.focusY = focusY;
        this.zoom = zoom;
        this.s = zoom * this.uiScale;
    }

    toScreen(wx, wy, out) {
        out.x = (wx - this.focusX) * this.s + this.width * 0.5;
        out.y = (wy - this.focusY) * this.s + this.height * 0.5;
        return out;
    }

    toWorld(sx, sy, out) {
        out.x = (sx - this.width * 0.5) / this.s + this.focusX;
        out.y = (sy - this.height * 0.5) / this.s + this.focusY;
        return out;
    }

    /** The visible world rectangle {x, y, w, h}. */
    visibleRect(out) {
        out.w = this.width / this.s;
        out.h = this.height / this.s;
        out.x = this.focusX - out.w * 0.5;
        out.y = this.focusY - out.h * 0.5;
        return out;
    }

    /** Physical px per world px for a canvas drawn at `resolution` device px per CSS px: what the tile LOD choice needs. */
    needFor(resolution) {
        return this.s * resolution;
    }
}

// ---- facing (port of world_space.gd facing_left / facing_sector for the strictly top-down camera) ------------------------------------
// The camera never turns, so its ground-right is always (1, 0) and "toward the viewer" is (0, 1) (server +y is screen down).

/** Sector names, counter-clockwise on screen starting at the viewer: 0 S (faces the viewer), 1 SE, 2 E (screen right), 3 NE, 4 N (away), 5 NW, 6 W, 7 SW. */
export const COMPASS = Object.freeze(['S', 'SE', 'E', 'NE', 'N', 'NW', 'W', 'SW']);
export const SECTORS = 8;
/** Hysteresis of the sector choice, degrees (a path corner or jitter around a boundary does not flicker). */
export const SECTOR_HYSTERESIS_DEG = 6;

/** The owner's 1-degree rule (2026-10-25): a heading within this many degrees of the vertical screen axis keeps the previous facing. */
export const FACING_VERTICAL_DEG = 1;
/** sin(FACING_VERTICAL_DEG): the |hx / |h|| below which a heading counts as vertical. */
export const FACING_VERTICAL_SIN = Math.sin((FACING_VERTICAL_DEG * Math.PI) / 180);

/**
 * Whether a sprite drawn facing right is mirrored for a heading (hx, hy) (server px direction). The owner's 1-degree rule: a heading whose
 * angle to the vertical axis (straight toward / away from the camera) is below FACING_VERTICAL_DEG keeps `previous`, so a straight vertical
 * walk does not flicker; beyond it the facing follows the sign of hx. Used for static art and for one-row animated sets (SpriteSetDef.isOneRow).
 * Port of facing_left (cam_right = (1, 0)).
 */
export function facingLeft(hx, hy, previous) {
    const len2 = hx * hx + hy * hy;
    if (len2 < 1e-6) return previous;
    const d = hx / Math.sqrt(len2);
    if (Math.abs(d) < FACING_VERTICAL_SIN) return previous;
    return d < 0;
}

/**
 * Which of the 8 screen sectors a heading (hx, hy) faces (0 S .. 7 SW, see COMPASS). `previous` (-1 = none) is kept while the angle stays
 * within `hysteresisDeg` of its sector's edge; a (nearly) zero heading keeps `previous`, or faces the viewer (0) when there is none.
 * Port of facing_sector with cam_right = (1, 0): the screen angle is atan2(h.x, h.y) (0 = toward the viewer, 90 = screen right, 180 = away).
 */
export function facingSector(hx, hy, previous = -1, sectors = SECTORS, hysteresisDeg = SECTOR_HYSTERESIS_DEG) {
    const len2 = hx * hx + hy * hy;
    if (len2 < 1e-6) return previous >= 0 ? previous : 0;
    const len = Math.sqrt(len2);
    const angle = (Math.atan2(hx / len, hy / len) * 180) / Math.PI;
    const width = 360 / sectors;
    if (previous >= 0 && previous < sectors) {
        const off = ((((angle - width * previous + 180) % 360) + 360) % 360) - 180;
        if (Math.abs(off) < width * 0.5 + hysteresisDeg) return previous;
    }
    // GDScript roundi rounds half away from zero; Math.round rounds half up. They differ only for negative exact halves.
    const q = angle / width;
    const r = q < 0 ? -Math.round(-q) : Math.round(q);
    return ((r % sectors) + sectors) % sectors;
}
