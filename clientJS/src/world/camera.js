// Camera: focus follower + user zoom with wheel steps, smoothing and a pinch hook. Pure (no DOM, no clock): the game calls `update(dt)`
// once per frame. Movement has NO smoothing (the focus is the followed actor's interpolated position, D13); only zoom glides.
import { WorldView, clampZoom, zoomAfterSteps, smoothZoom, PHONE_START_ZOOM } from './worldSpace.js';

export const HOME_ZOOM_DESKTOP = 1.0;

export class Camera {
    /** @param {{phone?: boolean, width?: number, height?: number}} [opts] */
    constructor(opts = {}) {
        this.phone = !!opts.phone;
        this.view = new WorldView();
        this.homeZoom = this.phone ? PHONE_START_ZOOM : HOME_ZOOM_DESKTOP;
        /** The zoom the player asked for; the shown zoom (`view.zoom`) glides toward it. */
        this.targetZoom = this.homeZoom;
        this.view.set(0, 0, this.homeZoom);
        this.view.resize(opts.width || 1, opts.height || 1);
    }

    /** The viewport changed: the farthest-out zoom changes with it, so the asked and the shown zoom are pulled back inside it at once. */
    resize(width, height) {
        this.view.resize(width, height);
        this._reclamp();
    }

    _reclamp() {
        const v = this.view;
        const min = v.minZoom();
        this.targetZoom = clampZoom(this.targetZoom, this.phone, min);
        if (v.zoom < min) v.set(v.focusX, v.focusY, clampZoom(v.zoom, this.phone, min));
    }

    /** Pins uiScale to the HUD viewport's number (null: compute it from the size). */
    setUiScale(scale) {
        this.view.setUiScale(scale);
        this._reclamp();
    }

    /** Centre the view on a world point (the followed actor). */
    follow(x, y) {
        this.view.focusX = x;
        this.view.focusY = y;
    }

    /** Mouse wheel / keys: `steps` notches (positive = closer). */
    zoomBySteps(steps) {
        this.targetZoom = zoomAfterSteps(this.targetZoom, steps, this.phone, this.view.minZoom());
    }

    /** Pinch hook: instant, no glide (parity with Godot). Sets both the asked and the shown zoom. */
    setUserZoom(zoom) {
        const z = clampZoom(zoom, this.phone, this.view.minZoom());
        this.targetZoom = z;
        this.view.set(this.view.focusX, this.view.focusY, z);
    }

    /** Back to the home zoom (middle click / Home): glides. */
    resetZoom() {
        this.targetZoom = clampZoom(this.homeZoom, this.phone, this.view.minZoom());
    }

    /** Advance the zoom glide by `dt` seconds. */
    update(dt) {
        const v = this.view;
        if (v.zoom !== this.targetZoom) v.set(v.focusX, v.focusY, smoothZoom(v.zoom, this.targetZoom, dt));
    }

    get zoom() { return this.view.zoom; }
    get x() { return this.view.focusX; }
    get y() { return this.view.focusY; }
    get uiScale() { return this.view.uiScale; }

    /** Fills a draw-list camera {x, y, zoom, uiScale}. */
    writeTo(out) {
        out.x = this.view.focusX;
        out.y = this.view.focusY;
        out.zoom = this.view.zoom;
        out.uiScale = this.view.uiScale;
        return out;
    }
}
