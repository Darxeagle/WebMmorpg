// The map the character stands on, as far as the client needs it: id, display name, the `center` point of the active location and the
// world bounds the bake covers. The loader (bake/mapSource.js: manifest fetch, tiles, flat fallback) lives elsewhere; world/gameWorld.js
// builds a MapModel from the loaded manifest and hands it to GameState.acceptMap. Simplified from map_model.gd, which also parsed the
// obstacles / ground zones of the unbaked look.
export class MapModel {
    /**
     * @param {object} [o]
     * @param {string} [o.mapId]
     * @param {string} [o.name]
     * @param {{x:number,y:number}} [o.center]
     * @param {{x:number,y:number,w:number,h:number}|null} [o.bounds] world rectangle (null until a manifest tells it)
     */
    constructor({ mapId = '', name = '', center = { x: 0, y: 0 }, bounds = null } = {}) {
        this.mapId = mapId;
        this.name = name;
        this.center = { x: center.x, y: center.y };
        this.bounds = bounds ? { ...bounds } : null;
    }
}
