// Translates raw DOM mouse/keyboard/wheel events on the canvas into world-space coordinates
// and dispatches them to ToolController. Also owns pan (right-mouse or middle-mouse drag) and
// wheel-zoom, since CameraModel/CanvasView deliberately don't know about DOM events.

// A plain click always carries a pixel or two of incidental pointer jitter between mousedown and
// mouseup (every real mouse/trackpad produces this). Deliberately a fixed SCREEN-pixel count, not a
// world-space radius derived from zoom (there used to be a `6 / zoom` hitRadius here) — jitter is a
// physical property of the input device, the same number of pixels regardless of how far zoomed in
// the camera is, so checking it in screen space needs no zoom math at all to stay correct at every
// zoom level. See ToolController.pointerMove's `dragConfirmed` — this is the only thing that decides
// whether a "move" drag on a selected shape actually starts translating it.
const CLICK_DRAG_THRESHOLD_PX = 4;

export class InputController {
  // locationsController is optional (defaults to null — every existing caller/test that never passes
  // one behaves exactly as before) — only used to route Ctrl+Z to its own undo stack while the
  // Locations tab is active (see _onKeyDown), since that tab's edits are decoupled from
  // ToolController's own undo stack (see LocationsController's header comment).
  constructor(canvas, camera, tools, requestRender, locationsController = null) {
    this.canvas = canvas;
    this.camera = camera;
    this.tools = tools;
    this.requestRender = requestRender;
    this.locationsController = locationsController;
    this._panning = false;
    this._lastScreen = null;
    this._downScreen = null; // screen point at the start of the current gesture — see CLICK_DRAG_THRESHOLD_PX
    this._dragConfirmed = false;
    // Set only when a gesture actually starts on the canvas, so the window-level mouseup below
    // (needed to release a drag/pan even if the cursor drifted off-canvas first) doesn't also fire
    // for unrelated mouseups elsewhere on the page — e.g. clicking an inspector button used to
    // trigger a requestRender() that tore down and rebuilt the button's own DOM node between its
    // mousedown and mouseup, which made the browser silently drop the resulting click event.
    this._pointerDownOnCanvas = false;

    canvas.addEventListener('mousedown', (e) => { this._pointerDownOnCanvas = true; this._onMouseDown(e); });
    canvas.addEventListener('mousemove', (e) => this._onMouseMove(e));
    window.addEventListener('mouseup', (e) => {
      if (!this._pointerDownOnCanvas) return;
      this._pointerDownOnCanvas = false;
      this._onMouseUp(e);
    });
    canvas.addEventListener('dblclick', (e) => this._onDblClick(e));
    canvas.addEventListener('wheel', (e) => this._onWheel(e), { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => this._onKeyDown(e));
  }

  _screenPt(e) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  _onMouseDown(e) {
    const s = this._screenPt(e);
    if (e.button === 1 || e.button === 2) {
      this._panning = true;
      this._lastScreen = s;
      return;
    }
    this._downScreen = s;
    this._dragConfirmed = false;
    const world = this.camera.screenToWorld(s.x, s.y);
    // Only used to scale point-marker/vertex/rotate-handle click tolerance (see ToolController's
    // HANDLE_HIT_TOLERANCE) so it keeps matching those markers' own constant on-screen drawn size at
    // any zoom — unrelated to (and doesn't reintroduce) the removed hitRadius/click-drag-threshold
    // coupling; the drag-vs-click gate above is deliberately still pure screen-pixel math. shiftKey/
    // ctrlKey ride along for LocationsController's click-to-select multi-selection (see
    // ToolController.pointerDown/LocationsController.selectCell) — every other tool ignores them.
    this.tools.pointerDown(world, this.camera.zoom, { shiftKey: e.shiftKey, ctrlKey: e.ctrlKey });
    this.requestRender();
  }

  _onMouseMove(e) {
    const s = this._screenPt(e);
    if (this._panning && this._lastScreen) {
      this.camera.pan(s.x - this._lastScreen.x, s.y - this._lastScreen.y);
      this._lastScreen = s;
      this.requestRender();
      return;
    }
    if (this._downScreen && !this._dragConfirmed) {
      const traveled = Math.hypot(s.x - this._downScreen.x, s.y - this._downScreen.y);
      if (traveled >= CLICK_DRAG_THRESHOLD_PX) this._dragConfirmed = true;
    }
    const world = this.camera.screenToWorld(s.x, s.y);
    this.tools.pointerMove(world, this._dragConfirmed);
    this.requestRender();
  }

  _onMouseUp(e) {
    if (e.button === 1 || e.button === 2) {
      this._panning = false;
      this._lastScreen = null;
      return;
    }
    this._downScreen = null;
    this._dragConfirmed = false;
    this.tools.pointerUp();
    this.requestRender();
  }

  _onDblClick() {
    this.tools.doubleClick();
    this.requestRender();
  }

  _onWheel(e) {
    e.preventDefault();
    const s = this._screenPt(e);
    const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
    this.camera.zoomAt(s.x, s.y, factor);
    this.requestRender();
  }

  _onKeyDown(e) {
    if (document.activeElement && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
    // Ctrl+Z (Cmd+Z on Mac) — undoes the last move-drag or delete (see ToolController.undo), OR, while
    // the Locations tab is active, the last cell type/biome edit or city regeneration (see
    // LocationsController.undo) — routed by `tools.view` at keypress time, since the two tabs keep
    // fully decoupled undo stacks (see LocationsController's header comment for why). Checked
    // separately from the plain-key set below since it's a modifier combo, not a bare key, and needs
    // preventDefault so it doesn't also trigger the browser's own page-level undo.
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (this.tools.view === 'locations') this.locationsController?.undo();
      else this.tools.undo();
      this.requestRender();
      return;
    }
    if (['Delete', 'Backspace', 'Enter', 'Escape'].includes(e.key)) {
      this.tools.keyDown(e.key);
      this.requestRender();
    }
  }
}
