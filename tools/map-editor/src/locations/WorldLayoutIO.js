import { WorldLayoutModel } from './WorldLayoutModel.js';

// Dev-only sidecar file for the Locations tab's free-form layout (see WorldLayoutModel's header
// comment for why this isn't real game data) — lives at the map-editor's own root rather than under
// shared/maps/, written via devserver.py's /world-layout.json PUT handler when running locally.
// Unlike MapIO's explicit Save button, LocationsController calls `save` after every edit (add/rename/
// remove a location, assign/unassign a cell), so there's no download-fallback here the way MapIO has —
// popping a save-file dialog on every single click would be far more disruptive than just silently
// no-op'ing when there's no write endpoint (e.g. serving over plain static hosting).
export const WorldLayoutIO = {
  async save(worldLayout) {
    try {
      await fetch('/world-layout.json', { method: 'PUT', body: JSON.stringify(worldLayout.toJSON(), null, 2) });
    } catch {
      // no write endpoint available — nothing sensible to fall back to for a silent autosave
    }
  },

  /** Fetches the sidecar file for auto-load on startup (see LocationsController.start). Null if there's no saved layout yet. */
  async loadDefault() {
    try {
      const res = await fetch('/world-layout.json');
      if (!res.ok) return null;
      return WorldLayoutModel.fromJSON(await res.json());
    } catch {
      return null;
    }
  },
};
