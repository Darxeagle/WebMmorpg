// Tiny event emitter: models emit change events, views subscribe. Same event names as the Godot signals.
export class Emitter {
    constructor() { this._h = new Map(); }

    on(event, fn) {
        let list = this._h.get(event);
        if (!list) this._h.set(event, (list = []));
        list.push(fn);
        return () => this.off(event, fn);
    }

    off(event, fn) {
        const list = this._h.get(event);
        if (!list) return;
        const i = list.indexOf(fn);
        if (i >= 0) list.splice(i, 1);
    }

    emit(event, ...args) {
        const list = this._h.get(event);
        if (!list) return;
        for (const fn of list.slice()) fn(...args);
    }
}
