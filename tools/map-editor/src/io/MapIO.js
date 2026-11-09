import { MapModel } from '../model/MapModel.js';
import { DECOR_REGISTRY_FILE, parseDecorRegistry } from '../model/decorRegistry.js';

// Dev-only authoring tool. Plain Save PUTs straight to shared/maps/<mapId>/<mapId>.json via
// devserver.py's /maps/ write handler when running locally (see tools/map-editor/devserver.py) — no
// more manually dropping a downloaded file into place. Save As / Compile / Compile Client instead
// always prompt via the native file picker (see saveFileAs) so the developer can see/redirect where
// each of the three save-type files goes, same as any other "Save As" in an editor.
function download(filename, mimeType, content) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

async function putOrDownload(mapId, filename, mimeType, content) {
  try {
    const res = await fetch(`/maps/${mapId}/${filename}`, { method: 'PUT', body: content });
    if (res.ok) return;
  } catch {
    // No write endpoint available (e.g. Docker/nginx) — fall through to download.
  }
  download(filename, mimeType, content);
}

/**
 * Explicit "Save As": always shows the browser's native file-save dialog (unlike MapIO.save's silent
 * write) via the File System Access API. Chrome/Edge remember the last directory *picked through this
 * API* per-origin on their own — no `startIn` handle-juggling needed on our end — so the first Save As
 * has the developer navigate to shared/maps/<mapId>/ once, and every one after that opens there by
 * default. Falls back to a plain download on browsers without the API (e.g. Firefox) or if the user's
 * pick otherwise fails.
 */
async function saveFileAs(filename, mimeType, content) {
  if (!window.showSaveFilePicker) {
    download(filename, mimeType, content);
    return;
  }
  try {
    const ext = filename.slice(filename.lastIndexOf('.'));
    const handle = await window.showSaveFilePicker({
      suggestedName: filename,
      types: [{ description: 'Map file', accept: { [mimeType]: [ext] } }],
    });
    const writable = await handle.createWritable();
    await writable.write(content);
    await writable.close();
  } catch (err) {
    if (err.name === 'AbortError') return; // user cancelled the picker
    download(filename, mimeType, content);
  }
}

export const MapIO = {
  save(mapModel) {
    const mapId = mapModel.mapId || 'map';
    return putOrDownload(mapId, `${mapId}.json`, 'application/json', JSON.stringify(mapModel.toJSON(), null, 2));
  },

  saveAs(mapModel) {
    const mapId = mapModel.mapId || 'map';
    return saveFileAs(`${mapId}.json`, 'application/json', JSON.stringify(mapModel.toJSON(), null, 2));
  },

  load(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          resolve(MapModel.fromJSON(JSON.parse(reader.result)));
        } catch (err) {
          reject(err);
        }
      };
      reader.onerror = reject;
      reader.readAsText(file);
    });
  },

  /** Fetches shared/maps/<mapId>/<mapId>.json for auto-load on startup (see EditorController.start). Null if there's no saved map yet. */
  async loadDefault(mapId) {
    try {
      const res = await fetch(`/maps/${mapId}/${mapId}.json`);
      if (!res.ok) return null;
      return MapModel.fromJSON(await res.json());
    } catch {
      return null;
    }
  },

  /**
   * Fetches the public decor registry shared/maps/decor_registry.json (see model/decorRegistry.js) — the editor needs it to draw decor footprints and to
   * compile a map that has decor. Never throws: `{ registry }` on success, `{ registry: null, error }` (a sentence) when it is missing or invalid.
   */
  async loadDecorRegistry() {
    try {
      const res = await fetch(`/maps/${DECOR_REGISTRY_FILE}`);
      if (!res.ok) return { registry: null, error: `${DECOR_REGISTRY_FILE} was not found (HTTP ${res.status})` };
      return { registry: parseDecorRegistry(await res.json(), { source: DECOR_REGISTRY_FILE }) };
    } catch (err) {
      return { registry: null, error: err.message };
    }
  },

  /** Compiles the server GeoJSON (see compileMap.js) — same silent PUT-to-the-map's-own-folder as
   * save() above (falls back to a download only if the write endpoint isn't available), so this always
   * lands in the same place as the raw save, never wherever a picker happens to be pointed. */
  saveCompiled(mapId, geoJson) {
    const id = mapId || 'map';
    return putOrDownload(id, `${id}.server.geojson`, 'application/geo+json', JSON.stringify(geoJson));
  },

  /** Compiles the client map (see compileClientMap.js) — same silent-PUT behavior as saveCompiled. */
  saveClientCompiled(mapId, clientMap) {
    const id = mapId || 'map';
    return putOrDownload(id, `${id}.client.json`, 'application/json', JSON.stringify(clientMap));
  },
};
