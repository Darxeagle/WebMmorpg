import { describe, it, expect } from 'vitest';
import { HintStore, HINTS_KEY_PREFIX } from '../../src/model/hintStore.js';
import { GameState } from '../../src/model/gameState.js';

function fakeStorage(initial = {}) {
    const data = { ...initial };
    return {
        data,
        getItem: (k) => (k in data ? data[k] : null),
        setItem: (k, v) => { data[k] = v; },
    };
}

describe('hint store', () => {
    it('round-trips through a dict, and loading a record is not a change', () => {
        const store = new HintStore();
        let changes = 0;
        store.on('changed', () => changes++);
        store.markSeen('b');
        store.markSeen('a');
        store.markSeen('a');
        store.setEnabled(false);
        expect(changes).toBe(3); // two new ids and the switch; a repeat is not a change
        expect(store.toDict()).toEqual({ seen: ['a', 'b'], off: true });

        const loaded = new HintStore();
        loaded.on('changed', () => changes++);
        loaded.applyDict(store.toDict());
        expect(changes).toBe(3);
        expect(loaded.isSeen('a') && loaded.isSeen('b')).toBe(true);
        expect(loaded.enabled).toBe(false);
        expect(loaded.hasRecord).toBe(true);
    });

    it('no stored record is a store without a record; anything that is not an id string is dropped', () => {
        const store = new HintStore();
        store.applyDict({});
        expect([store.hasRecord, store.enabled]).toEqual([false, true]);
        store.applyDict('garbage');
        expect(store.hasRecord).toBe(false);
        store.applyDict(['seen']);
        expect(store.hasRecord).toBe(false);
        store.applyDict({ seen: ['x', 5, ''], off: false });
        expect(store.seenIds()).toEqual(['x']);
    });

    it('showing a hint counts it as seen, ending it is announced once', () => {
        const store = new HintStore();
        const events = [];
        store.on('hint_shown', (id, text) => events.push(['shown', id, text]));
        store.on('hint_ended', () => events.push('ended'));
        store.showHint('x', 'text');
        expect(store.isSeen('x')).toBe(true);
        expect([store.showing(), store.showingText()]).toEqual(['x', 'text']);
        store.endHint();
        store.endHint();
        expect(events).toEqual([['shown', 'x', 'text'], 'ended']);
        expect(store.showing()).toBe('');
    });

    it('markAllSeen is one change and gives the character a record; reset and the switch clear the line', () => {
        const store = new HintStore();
        let changes = 0;
        store.on('changed', () => changes++);
        store.markAllSeen(['a', 'b', 'c']);
        expect([changes, store.seenIds(), store.hasRecord]).toEqual([1, ['a', 'b', 'c'], true]);
        store.markAllSeen(['a']);
        expect(changes).toBe(1);

        store.showHint('z', 'zz');
        store.setEnabled(false);
        expect(store.showing()).toBe('');
        store.setEnabled(true);
        store.showHint('y', 'yy');
        store.resetSeen();
        expect([store.showing(), store.seenIds()]).toEqual(['', []]);
        expect(store.hasRecord).toBe(true);
    });

    it('settle gives a record once', () => {
        const store = new HintStore();
        let changes = 0;
        store.on('changed', () => changes++);
        store.settle();
        store.settle();
        expect([store.hasRecord, changes]).toEqual([true, 1]);
    });
});

describe('hint store persistence', () => {
    it('saves under webrpg.hints.<characterId> on every change and reloads it on bind', () => {
        const storage = fakeStorage();
        const store = new HintStore(storage);
        store.bind(7);
        expect(storage.data).toEqual({}); // loading a missing record saves nothing
        store.markSeen('first_move');
        expect(JSON.parse(storage.data[`${HINTS_KEY_PREFIX}7`])).toEqual({ seen: ['first_move'], off: false });

        const again = new HintStore(storage);
        again.bind(7);
        expect(again.isSeen('first_move')).toBe(true);
        expect(again.hasRecord).toBe(true);
        again.bind(8); // another character on the same device starts clean
        expect(again.isSeen('first_move')).toBe(false);
        expect(again.hasRecord).toBe(false);
    });

    it('survives a blocked, throwing or corrupt storage', () => {
        const throwing = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
        const store = new HintStore(throwing);
        store.bind(1);
        expect(() => store.markSeen('a')).not.toThrow();
        expect(store.isSeen('a')).toBe(true);

        const corrupt = new HintStore(fakeStorage({ [`${HINTS_KEY_PREFIX}1`]: '{not json' }));
        corrupt.bind(1);
        expect(corrupt.hasRecord).toBe(false);
    });

    it('saves nothing while unbound (the lobby)', () => {
        const storage = fakeStorage();
        const store = new HintStore(storage);
        store.markSeen('a');
        expect(storage.data).toEqual({});
        store.bind(2);
        store.unbind();
        store.markSeen('b');
        expect(storage.data).toEqual({});
    });

    it('GameState binds the store on beginSession and unbinds it on endSession', () => {
        const storage = fakeStorage({ [`${HINTS_KEY_PREFIX}5`]: JSON.stringify({ seen: ['hp_low'], off: false }) });
        const state = new GameState({ storage });
        state.beginSession(5);
        expect(state.hints.isSeen('hp_low')).toBe(true);
        state.hints.markSeen('level_up');
        expect(JSON.parse(storage.data[`${HINTS_KEY_PREFIX}5`]).seen).toEqual(['hp_low', 'level_up']);
        state.beginSession(6); // a new session wipes the store, the other character's record does not leak
        expect(state.hints.seenIds()).toEqual([]);
        expect(state.hints.hasRecord).toBe(false);
        state.endSession();
        state.hints.markSeen('x');
        expect(JSON.parse(storage.data[`${HINTS_KEY_PREFIX}5`]).seen).toEqual(['hp_low', 'level_up']);
        expect(storage.data[`${HINTS_KEY_PREFIX}6`]).toBeUndefined();
    });
});
