import * as read from './read.js';
import { StationModel } from './stationModel.js';

// The crafting window's data (CraftOpen). 'opened' fires on every CraftOpen (the server re-sends it after each craft) so the view
// re-renders; the window shows itself once and stays where it is. Port of craft_model.gd.
export class CraftModel extends StationModel {
    constructor() {
        super('craft', 'npcId');
        /**
         * Each: { recipeId, name, resultTemplateId, resultItemName, minLevel, meetsLevel, canCraft,
         *         ingredients: [{ templateId, name, need, have }] }, ordered by minLevel then recipeId.
         */
        this.recipes = [];
    }

    _readPayload(p) {
        this.recipes = read.list(p, 'recipes');
    }

    _clearPayload() {
        this.recipes = [];
    }
}
