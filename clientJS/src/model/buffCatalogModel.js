// Client-side cache of every buff's tooltip content (display name + effect lines), sent once per connection
// (BuffCatalog) and looked up by buffId when a buff chip needs a tooltip. Port of buff_catalog_model.gd.
export class BuffCatalogModel {
    constructor() {
        /** buffId -> { name, tooltipLines: [{ depth, text }] } */
        this._byBuffId = new Map();
    }

    setCatalog(entries) {
        this._byBuffId.clear();
        if (!Array.isArray(entries)) return;
        for (const e of entries) {
            if (!e) continue;
            this._byBuffId.set(String(e.buffId ?? ''), {
                name: String(e.name ?? ''),
                tooltipLines: Array.isArray(e.tooltipLines) ? e.tooltipLines : [],
            });
        }
    }

    /** The catalog entry for a buffId, or null if unknown (catalog not here yet, or a stale id). */
    getEntry(buffId) {
        return this._byBuffId.get(buffId) ?? null;
    }

    clear() {
        this._byBuffId.clear();
    }
}
