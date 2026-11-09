import { Emitter } from '../core/emitter.js';
import * as read from './read.js';

// The base of every NPC "station" window (merchant, crafting; a stable or a bank would be the next): the NPC it is open with and the
// 'opened' / 'closed' pair. 'opened' fires on every server push (the view (re)renders and shows itself); 'closed' is fired by clear():
// the window must close. A subclass adds its own payload by overriding _readPayload / _clearPayload and passes its `kind` and the
// wire key of the NPC id to super(). GameState.stations() lists them, so closeWindows and beginSession walk the list instead of
// naming each window. Port of station_model.gd.
export class StationModel extends Emitter {
    /**
     * @param {string} [kind]  names the station ('shop', 'craft'): `<kind>_open` is its hint condition, `<kind>_closed` its hint event
     * @param {string} [idKey]  the wire key of the NPC id in this station's payload
     */
    constructor(kind = '', idKey = 'npcId') {
        super();
        this.kind = kind;
        /** The NPC the window is open with (NPC ids are NEGATIVE numbers), null when closed. */
        this.npcId = null;
        this.npcName = '';
        this._idKey = idKey;
    }

    hasNpc() {
        return this.npcId != null;
    }

    /** The hint condition that holds while this window is open. */
    openCondition() {
        return `${this.kind}_open`;
    }

    /** The hint event for this window closing. */
    closedEvent() {
        return `${this.kind}_closed`;
    }

    setData(p) {
        this.npcId = p[this._idKey] == null ? null : read.intId(p[this._idKey]);
        this.npcName = read.text(p, 'npcName');
        this._readPayload(p);
        this.emit('opened');
    }

    clear() {
        this.npcId = null;
        this.npcName = '';
        this._clearPayload();
        this.emit('closed');
    }

    /** The subclass's own fields from the server push (the NPC id and name are already read). */
    _readPayload(_p) {}

    _clearPayload() {}
}
