// type string -> handler(s) (port of clientGodot/src/net/message_router.gd). Each feature module registers the packet
// types it owns; the router just dispatches.
//
// Handlers are called as fn(payload, envelope): `payload` is msg.payload (undefined for top-level packets such as
// AuthResult/Pong/CharacterCreateResult, whose fields live on the envelope; SkillCatalog's payload is an ARRAY).
// Explicit JSON nulls are stripped before dispatch (see wire.stripNulls). A handler that throws is logged and never
// breaks the socket or the other handlers.

import { stripNulls } from './wire.js';

export class MessageRouter {
    constructor({ log = console } = {}) {
        this._routes = new Map(); // type -> [fn]
        this.log = log;
    }

    /** Registers `fn(payload, envelope)` for a packet type. Several handlers per type are allowed and run in order. Returns an unsubscribe function. */
    on(type, fn) {
        let list = this._routes.get(type);
        if (!list) this._routes.set(type, (list = []));
        list.push(fn);
        return () => {
            const i = list.indexOf(fn);
            if (i >= 0) list.splice(i, 1);
        };
    }

    /** True if at least one handler is registered for the type. */
    has(type) {
        const list = this._routes.get(type);
        return list !== undefined && list.length > 0;
    }

    /** Returns true if at least one handler ran. Unknown types are ignored (forward compatibility with new packets). */
    dispatch(msg) {
        if (msg === null || typeof msg !== 'object') return false;
        stripNulls(msg);
        const list = this._routes.get(String(msg.type ?? ''));
        if (!list || list.length === 0) return false;
        for (const fn of list.slice()) {
            try {
                fn(msg.payload, msg);
            } catch (err) {
                this.log.error(`MessageRouter: handler for ${msg.type} threw:`, err);
            }
        }
        return true;
    }
}
