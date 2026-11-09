import { HINT_ROWS, hintIds, textFor, ttlOf, priorityOf } from '../logic/hintCatalog.js';
import { pick, isValidHostile } from '../logic/targetPicker.js';

// Decides which onboarding hint (logic/hintCatalog.js) is on screen. It runs on the client alone: createControllers ticks it 5 times a second
// from the frame loop with the other autopilot pieces, it reads the GameState, and it writes only into state.hints (model/hintStore.js), which
// gui/hud/hintLine.js draws and the storage keeps. Port of hint_director.gd.
//
// The rules:
//   - one hint at a time, and at least TUNING.gapMs of quiet after one ended (by its ttl, or by the player doing the thing);
//   - never twice: a hint counts as seen the moment it goes on screen (HintStore), and as learned (seen without showing) when the player did
//     what it teaches before it came up (a row's `dismiss` events);
//   - what waits is not a stored queue but the table itself: on every free tick the best row that is not seen, whose `after` are seen and
//     whose `when` holds NOW is shown, so a hint whose moment passed is simply never picked ("dropped");
//   - a hint on screen stays until its ttl or until one of its `dismiss` events, whatever its condition does meanwhile;
//   - a character the hint system has never seen (no stored record) that is already level >= 3 or has a completed quest is a veteran:
//     everything is marked seen silently. Judged once, TUNING.settleMs after entering the world, when the spawn burst (level, quest log) has
//     surely arrived; nothing shows or is learned before that.
//
// `when` names are the keys of CONDITIONS (a polled question about the GameState: the quest marker of an NPC is a plain field with no event, so
// polling beats listening), `dismiss` names are EVENTS (things that happened: events of the models, or `moved` found by tick). A new hint is one
// catalog row, and a new `when` one entry in CONDITIONS plus its method. The NPC windows (GameState.stations()) need no CONDITIONS entry: each
// one's `<kind>_open` is a condition, and its `<kind>_closed` is noted as an event (list it in EVENTS for a `dismiss`).
//
// All times are SERVER-clock ms (the clock every model interpolates on), like every other controller.

/** Every condition a row may name: `when` -> the method that answers it, called as method(nowMs, pos) -> boolean. */
export const CONDITIONS = Object.freeze({
    not_moved_yet: '_notMovedYet',
    quest_giver_near: '_questGiverNear',
    monster_near: '_monsterNear',
    hostile_selected: '_hostileSelected',
    loot_near: '_lootNear',
    level_up: '_levelUpRecent',
    skill_learned: '_skillLearnedRecent',
    quest_accepted: '_questAcceptedRecent',
    quest_ready: '_questReady',
    equipable_in_bag: '_equipableInBag',
    usable_in_bag: '_usableInBag',
    hp_low: '_hpLow',
});

/** Every event a row may name in `dismiss` (see noteEvent). `level_up`, `skill_learned` and `quest_accepted` also serve as conditions: they are "recent" for TUNING.eventWindowMs. */
export const EVENTS = Object.freeze([
    'moved', 'target_selected', 'attack_started', 'quest_dialogue_opened', 'shop_closed', 'craft_closed', 'item_gained',
    'item_equipped', 'item_used', 'level_up', 'skill_learned', 'quest_accepted',
]);

/** Times in ms, distances in server px. */
export const TUNING = Object.freeze({
    // Quiet between two hints (from the end of the one before).
    gapMs: 20000,
    // After entering the world nothing shows (and nothing is learned) until the spawn burst has landed; the veteran rule is judged then.
    settleMs: 3000,
    // How long a one-off happening (a level-up, an accepted quest) keeps its hint worth showing.
    eventWindowMs: 30000,
    // The player counts as having moved after this far from where the world was entered.
    movedPx: 40,
    questMarkerRadius: 500,
    monsterRadius: 350,
    lootRadius: 300,
    hpLowRatio: 0.3,
    // A level that is already past the tutorial: the veteran rule.
    veteranLevel: 3,
});

export class HintDirector {
    /**
     * @param {object} o
     * @param {import('../model/gameState.js').GameState} o.state
     * @param {{now: () => number}} o.clock  the server clock: the time of events that carry none of their own (the model events)
     * @param {object[]} [o.rows]  the catalog (tests pass their own)
     */
    constructor({ state, clock, rows = HINT_ROWS }) {
        this._state = state;
        this._clock = clock;
        this._rows = rows;

        // --- this visit to the world (reset on every world entry)
        this._startedMs = -1;
        this._settled = false;
        this._checkVeteran = false;
        this._origin = { x: 0, y: 0 };
        this._events = new Map(); // event name -> server ms of its last occurrence
        this._gapUntil = -Infinity;
        this._until = Infinity; // the showing hint's ttl runs out at this time
        // Baselines of what existed before the spawn burst settled: what is NEW afterwards is an event.
        this._knownQuests = new Set();
        this._bagTotal = 0;
        this._equippedTotal = 0;
        // Station windows (GameState.stations()) that were open, by kind: a clear() of one that never was teaches nothing.
        this._stationsOpen = new Set();
        this._pos = { x: 0, y: 0 };
        this._playerOff = null;

        const s = state;
        this._offs = [
            s.on('reset_done', () => this._onSessionReset()),
            s.on('self_player_changed', (player) => this._watchPlayer(player)),
            s.hotbar.on('skill_learned', () => this.noteEvent('skill_learned')),
            s.targeting.on('target_changed', () => this._onTargetChanged()),
            s.quest.on('log_changed', () => this._onQuestLog()),
            s.quest.on('dialogue_changed', () => { if (s.quest.hasDialogue()) this.noteEvent('quest_dialogue_opened'); }),
            s.inventory.on('changed', () => this._onInventory()),
            s.inventory.on('item_used', () => this.noteEvent('item_used')),
        ];
        for (const station of s.stations()) {
            this._offs.push(station.on('opened', () => this._stationsOpen.add(station.kind)));
            // StationModel.clear also runs for a window that was never open (entering the world, closing everything): only a real close counts.
            this._offs.push(station.on('closed', () => {
                if (this._stationsOpen.delete(station.kind)) this.noteEvent(station.closedEvent());
            }));
        }
        if (s.selfPlayer) this._watchPlayer(s.selfPlayer);
    }

    dispose() {
        for (const off of this._offs) off();
        this._offs = [];
        if (this._playerOff) this._playerOff();
        this._playerOff = null;
    }

    // --- queries (tests, the agent hook) -------------------------------------------------------------------------------------

    /** The id on screen, or ''. */
    showing() {
        return this._state.hints.showing();
    }

    isSettled() {
        return this._settled;
    }

    /** Whether a row may name `condition` in `when`: a key of CONDITIONS or a station window's `<kind>_open`. */
    knowsCondition(condition) {
        return Object.hasOwn(CONDITIONS, condition) || this._stationOf(condition) !== null;
    }

    // --- ticking -------------------------------------------------------------------------------------------------------------

    /** Called ~5 times a second with server-clock ms. */
    tick(nowMs) {
        const me = this._state.selfPlayer;
        if (!me) return;
        const pos = me.positionAt(nowMs, this._pos);
        if (this._startedMs < 0) {
            this._startedMs = nowMs;
            this._origin = { x: pos.x, y: pos.y };
            this._checkVeteran = !this._state.hints.hasRecord;
        }
        // Before the spawn burst settles the position may still jump from the placeholder to the real one: the origin follows it until then
        // (only a walk counts as moving).
        if (!this._settled && !me.isMoving) {
            this._origin = { x: pos.x, y: pos.y };
        } else if (!this._events.has('moved') && (me.isMoving || Math.hypot(pos.x - this._origin.x, pos.y - this._origin.y) >= TUNING.movedPx)) {
            this.noteEvent('moved', nowMs);
        }
        if (!this._settled) {
            if (nowMs - this._startedMs < TUNING.settleMs) return;
            this._settle();
        }

        const hints = this._state.hints;
        if (hints.showing() !== '') {
            if (nowMs >= this._until) this._end(nowMs);
            return;
        }
        if (!hints.enabled || nowMs < this._gapUntil) return;
        const row = this._next(nowMs, pos);
        if (row) {
            this._until = nowMs + ttlOf(row) * 1000;
            hints.showHint(row.id, textFor(row, this._state.controls.scheme));
        }
    }

    /**
     * Something the player did or that happened to them (EVENTS). A hint on screen that names it in `dismiss` ends; a hint not yet shown
     * that names it counts as learned. `nowMs` omitted reads the clock.
     */
    noteEvent(event, nowMs = undefined) {
        const now = nowMs === undefined ? this._clock.now() : nowMs;
        this._events.set(event, now);
        if (!this._settled) return; // replayed by _learnAll when the burst has settled
        const showingId = this._state.hints.showing();
        for (const row of this._rows) {
            if (!(row.dismiss ?? []).includes(event)) continue;
            if (row.id === showingId) this._end(now);
            this._state.hints.markSeen(row.id);
        }
    }

    /** The first free tick after the burst: the veteran rule, then everything the player already did counts as learned. */
    _settle() {
        this._settled = true;
        if (this._checkVeteran) {
            if (this._isVeteran(this._state.selfPlayer)) this._state.hints.markAllSeen(hintIds(this._rows));
            else this._state.hints.settle();
        }
        this._learnAll();
    }

    _isVeteran(me) {
        if (me.level >= TUNING.veteranLevel) return true;
        return this._state.quest.log.some((q) => String(q.state ?? '') === 'Completed');
    }

    _learnAll() {
        for (const row of this._rows) {
            for (const event of row.dismiss ?? []) {
                if (this._events.has(event)) this._state.hints.markSeen(row.id);
            }
        }
    }

    /** The row to show now: the highest priority among those not seen, whose `after` are seen and whose `when` holds. */
    _next(nowMs, pos) {
        const hints = this._state.hints;
        let best = null;
        for (const row of this._rows) {
            if (hints.isSeen(row.id)) continue;
            if (!(row.after ?? []).every((id) => hints.isSeen(id))) continue;
            if (best && priorityOf(row) <= priorityOf(best)) continue;
            if (this._holds(row.when, nowMs, pos)) best = row;
        }
        return best;
    }

    /** The station whose `<kind>_open` is `condition`, or null. */
    _stationOf(condition) {
        return this._state.stations().find((station) => station.openCondition() === condition) ?? null;
    }

    _holds(condition, nowMs, pos) {
        const station = this._stationOf(condition); // an NPC window is open
        if (station) return station.hasNpc();
        if (!Object.hasOwn(CONDITIONS, condition)) return false;
        return Boolean(this[CONDITIONS[condition]](nowMs, pos));
    }

    _end(nowMs) {
        if (this._state.hints.showing() === '') return;
        this._state.hints.endHint();
        this._gapUntil = nowMs + TUNING.gapMs;
        this._until = Infinity;
    }

    // --- conditions: method(nowMs, pos) -> boolean ---------------------------------------------------------------------------

    _notMovedYet() {
        return !this._events.has('moved');
    }

    /** A quest giver with the gold "!" in reach. */
    _questGiverNear(nowMs, pos) {
        const p = { x: 0, y: 0 };
        for (const npc of this._state.world.npcs.values()) {
            if (npc.questIndicator !== 'GoldExclamation') continue;
            npc.positionAt(nowMs, p);
            if (Math.hypot(p.x - pos.x, p.y - pos.y) <= TUNING.questMarkerRadius) return true;
        }
        return false;
    }

    _monsterNear(nowMs, pos) {
        return pick(this._state.world, pos, nowMs, { radius: TUNING.monsterRadius }) !== null;
    }

    /** A monster is selected and not being attacked yet. */
    _hostileSelected() {
        const t = this._state.targeting;
        return t.hasTarget() && t.attackTargetId == null && isValidHostile(this._state.world.npcs.get(t.targetId));
    }

    _lootNear(_nowMs, pos) {
        for (const item of this._state.world.groundItems.values()) {
            if (Math.hypot(item.pos.x - pos.x, item.pos.y - pos.y) <= TUNING.lootRadius) return true;
        }
        return false;
    }

    _levelUpRecent(nowMs) {
        return this._recent('level_up', nowMs);
    }

    /** A skill was learned (SkillLearned) lately. */
    _skillLearnedRecent(nowMs) {
        return this._recent('skill_learned', nowMs);
    }

    _questAcceptedRecent(nowMs) {
        return this._recent('quest_accepted', nowMs);
    }

    /** Some accepted quest is done and waits for its turn-in. */
    _questReady() {
        return this._state.quest.log.some((q) => String(q.state ?? '') === 'Active' && Boolean(q.readyToTurnIn));
    }

    /** The bag holds something that can be worn. */
    _equipableInBag() {
        return this._state.inventory.bagItems().some((item) => String(item.equipSlot ?? '') !== '');
    }

    /** The bag holds something that can be used (a potion). */
    _usableInBag() {
        return this._state.inventory.usableItems().length > 0;
    }

    _hpLow() {
        const me = this._state.selfPlayer;
        return me.hp > 0 && me.maxHp > 0 && me.hp <= me.maxHp * TUNING.hpLowRatio;
    }

    _recent(event, nowMs) {
        return this._events.has(event) && nowMs - this._events.get(event) <= TUNING.eventWindowMs;
    }

    // --- the model events, turned into director events -----------------------------------------------------------------------

    _onSessionReset() {
        this._startedMs = -1;
        this._settled = false;
        this._checkVeteran = false;
        this._events.clear();
        this._gapUntil = -Infinity;
        this._until = Infinity;
        this._knownQuests.clear();
        this._bagTotal = 0;
        this._equippedTotal = 0;
        this._stationsOpen.clear();
    }

    _watchPlayer(player) {
        if (this._playerOff) this._playerOff();
        this._playerOff = player.on('level_up', () => this.noteEvent('level_up'));
    }

    _onTargetChanged() {
        const t = this._state.targeting;
        if (t.hasTarget()) this.noteEvent('target_selected');
        if (t.attackTargetId != null) this.noteEvent('attack_started');
    }

    /** A quest that was not in the log before is a new one. Until the burst has settled the log only builds the baseline. */
    _onQuestLog() {
        let fresh = false;
        for (const q of this._state.quest.log) {
            const id = Number(q.questId ?? 0);
            if (!this._knownQuests.has(id)) {
                this._knownQuests.add(id);
                fresh = true;
            }
        }
        if (fresh && this._settled) this.noteEvent('quest_accepted');
    }

    /** What the bag gained, and what got worn, since the last look. */
    _onInventory() {
        const inv = this._state.inventory;
        let total = 0;
        let equipped = 0;
        for (const item of inv.items) {
            total += Number(item.count ?? 1);
            if (inv.isEquipped(item)) equipped++;
        }
        const gained = total > this._bagTotal;
        const worn = equipped > this._equippedTotal;
        this._bagTotal = total;
        this._equippedTotal = equipped;
        if (!this._settled) return;
        if (gained) this.noteEvent('item_gained');
        if (worn) this.noteEvent('item_equipped');
    }
}
