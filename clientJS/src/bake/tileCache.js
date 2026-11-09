// LRU store of decoded tiles by bytes (port of MapBake.TileCache). Map insertion order = recency (oldest first).

export const MEMORY_BUDGET_BYTES = 48 * 1024 * 1024;

export class TileCache {
    constructor(capacity = MEMORY_BUDGET_BYTES) {
        this.capacity = capacity;
        this._entries = new Map(); // key -> {value, bytes}
        this._total = 0;
    }

    has(key) { return this._entries.has(key); }

    /** The value of `key` (undefined when absent) WITHOUT touching its recency. */
    peek(key) {
        const e = this._entries.get(key);
        return e ? e.value : undefined;
    }

    /** The value of `key` (undefined when absent); marks it most recently used. */
    get(key) {
        const e = this._entries.get(key);
        if (!e) return undefined;
        this._entries.delete(key);
        this._entries.set(key, e);
        return e.value;
    }

    put(key, value, bytes) {
        const old = this._entries.get(key);
        if (old) { this._total -= old.bytes; this._entries.delete(key); }
        this._entries.set(key, { value, bytes });
        this._total += bytes;
    }

    /**
     * Evicts the oldest entries not in `protect` (a Set of keys) until the total fits the capacity. `onEvict(key, value)` is called for each
     * (to release the GPU texture). Returns the number evicted.
     */
    trim(protect, onEvict) {
        let n = 0;
        if (this._total <= this.capacity) return 0;
        for (const [key, e] of this._entries) {
            if (this._total <= this.capacity) break;
            if (protect && protect.has(key)) continue;
            this._entries.delete(key);
            this._total -= e.bytes;
            n++;
            if (onEvict) onEvict(key, e.value);
        }
        return n;
    }

    /** Drops everything, calling `onEvict` for each entry. */
    clear(onEvict) {
        if (onEvict) for (const [key, e] of this._entries) onEvict(key, e.value);
        this._entries.clear();
        this._total = 0;
    }

    get totalBytes() { return this._total; }
    get size() { return this._entries.size; }
}
