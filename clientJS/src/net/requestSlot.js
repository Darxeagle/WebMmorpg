// One in-flight request/response exchange over the shared socket (auth, character list/create/select;
// port of clientGodot/src/net/request_slot.gd). begin() BEFORE sending, then await the promise it returned; the
// message handler resolves it with the reply, or a connection close rejects it so nothing hangs forever.
//
// The promise always RESOLVES to { ok, value, error, offline? } (never rejects).
// `offline` marks a connectivity failure (socket closed / timed out) as opposed to the server answering "no".

export class RequestSlot {
    constructor() {
        this.pending = false;
        this._done = null;
    }

    /** Marks the slot as awaiting a reply and returns the promise of the result. A request still pending is failed as superseded. */
    begin() {
        this.reject('superseded');
        this.pending = true;
        return new Promise((resolve) => { this._done = resolve; });
    }

    resolve(value = null) {
        this._finish({ ok: true, value, error: '' });
    }

    reject(error, offline = false) {
        this._finish({ ok: false, value: null, error, offline });
    }

    _finish(result) {
        if (!this.pending) return;
        const done = this._done;
        this.pending = false;
        this._done = null;
        done(result);
    }
}
