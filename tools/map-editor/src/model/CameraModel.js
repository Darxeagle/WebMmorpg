// Pan/zoom state for the editor canvas + world<->screen coordinate conversion.
// The game client's CanvasView has no camera (it only ever draws around the player);
// this editor needs one since it authors an entire map.
export class CameraModel {
  constructor() {
    this.panX = 0;
    this.panY = 0;
    this.zoom = 1;
  }

  screenToWorld(sx, sy) {
    return { x: sx / this.zoom + this.panX, y: sy / this.zoom + this.panY };
  }

  worldToScreen(wx, wy) {
    return { x: (wx - this.panX) * this.zoom, y: (wy - this.panY) * this.zoom };
  }

  pan(dxScreen, dyScreen) {
    this.panX -= dxScreen / this.zoom;
    this.panY -= dyScreen / this.zoom;
  }

  zoomAt(sx, sy, factor) {
    const before = this.screenToWorld(sx, sy);
    // Lower bound down from 0.05: the Locations tab's Voronoi field (see src/locations/voronoi.js) is
    // 10x a map's own largest dimension on a side, so seeing the whole field at once needs zooming out
    // much further than any Gameplay/Visual content ever required.
    this.zoom = Math.max(0.01, Math.min(20, this.zoom * factor));
    const after = this.screenToWorld(sx, sy);
    this.panX += before.x - after.x;
    this.panY += before.y - after.y;
  }

  applyTransform(ctx) {
    ctx.setTransform(this.zoom, 0, 0, this.zoom, -this.panX * this.zoom, -this.panY * this.zoom);
  }
}
