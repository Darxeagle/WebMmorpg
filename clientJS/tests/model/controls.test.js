import { describe, it, expect } from 'vitest';
import { ControlSettings, AutoMode, MODES, SCHEME_MOUSE, SCHEME_JOYSTICK, labelOf, STORAGE_KEY } from '../../src/model/controlSettings.js';
import { AutopilotState, Status, statusFromWire, describe as describeAuto } from '../../src/model/autopilotState.js';
import { GameState } from '../../src/model/gameState.js';

function counts(c) {
    const n = { changed: 0, scheme: [], mode: [], skills: 0 };
    c.on('changed', () => n.changed++);
    c.on('scheme_changed', (s) => n.scheme.push(s));
    c.on('auto_mode_changed', (m) => n.mode.push(m));
    c.on('auto_skills_changed', () => n.skills++);
    return n;
}

function fakeStorage(initial) {
    const data = new Map(initial ? Object.entries(initial) : []);
    return { data, getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)) };
}

describe('ControlSettings', () => {
    it('defaults to mouse and off', () => {
        const c = new ControlSettings();
        expect([c.scheme, c.autoMode, c.autoSkills, c.isJoystick()]).toEqual([SCHEME_MOUSE, AutoMode.OFF, [], false]);
    });

    it('setScheme fires each event once and only on a change', () => {
        const c = new ControlSettings();
        const n = counts(c);
        c.setScheme(SCHEME_JOYSTICK);
        expect(n.scheme).toEqual([SCHEME_JOYSTICK]);
        expect(n.changed).toBe(1);
        c.setScheme(SCHEME_JOYSTICK);
        c.setScheme('gamepad');
        expect(n.changed).toBe(1);
        c.setScheme(SCHEME_MOUSE);
        expect(n.scheme.length).toBe(2);
    });

    it('auto mode buttons are a radio group', () => {
        const c = new ControlSettings();
        const n = counts(c);
        c.toggleAutoMode(AutoMode.ATTACK);
        c.toggleAutoMode(AutoMode.BATTLE);
        expect(c.autoMode).toBe(AutoMode.BATTLE);
        c.toggleAutoMode(AutoMode.BATTLE);
        expect(c.autoMode).toBe(AutoMode.OFF);
        expect(n.mode).toEqual([AutoMode.ATTACK, AutoMode.BATTLE, AutoMode.OFF]);
        expect(n.changed).toBe(3);
    });

    it('setAutoMode rejects garbage and repeats', () => {
        const c = new ControlSettings();
        const n = counts(c);
        c.setAutoMode(7);
        c.setAutoMode(-1);
        c.setAutoMode(AutoMode.OFF);
        expect(n.changed).toBe(0);
    });

    it('auto skills are a sorted set', () => {
        const c = new ControlSettings();
        const n = counts(c);
        c.setAutoSkill(5, true);
        c.setAutoSkill(3, true);
        expect(c.autoSkills).toEqual([3, 5]);
        c.setAutoSkill(3, true);
        expect(n.skills).toBe(2);
        expect([c.isAutoSkill(5), c.isAutoSkill(4)]).toEqual([true, false]);
        c.setAutoSkill(5, false);
        c.setAutoSkill(5, false);
        expect(c.autoSkills).toEqual([3]);
        expect([n.skills, n.changed]).toEqual([3, 3]);
    });

    it('both auto modes run in either control scheme', () => {
        const c = new ControlSettings();
        c.setAutoMode(AutoMode.ATTACK);
        expect(c.effectiveAutoMode()).toBe(AutoMode.ATTACK);
        c.setScheme(SCHEME_JOYSTICK);
        expect(c.effectiveAutoMode()).toBe(AutoMode.ATTACK);
        c.setAutoMode(AutoMode.BATTLE);
        c.setScheme(SCHEME_MOUSE);
        expect(c.effectiveAutoMode()).toBe(AutoMode.BATTLE);
        c.setAutoMode(AutoMode.OFF);
        expect(c.effectiveAutoMode()).toBe(AutoMode.OFF);
    });

    it('both mode buttons show in either control scheme, an unknown mode never', () => {
        const c = new ControlSettings();
        const { ATTACK: attack, BATTLE: battle } = AutoMode;
        expect([c.showsMode(attack), c.showsMode(battle), c.showsMode(99)]).toEqual([true, true, false]);
        c.setScheme(SCHEME_JOYSTICK);
        expect([c.showsMode(attack), c.showsMode(battle), c.showsMode(99)]).toEqual([true, true, false]);
    });

    it('the marked list can be replaced as a whole', () => {
        const c = new ControlSettings();
        const n = counts(c);
        c.setAutoSkills([4.0, 2, 4, -1, 'x']);
        expect(c.autoSkills).toEqual([2, 4]);
        expect([n.skills, n.changed]).toEqual([1, 1]);
        c.setAutoSkills([2, 4]);
        expect(n.changed).toBe(1);
        c.setAutoSkills('garbage');
        expect(c.autoSkills).toEqual([]);
        expect(n.skills).toBe(2);
    });

    it('round-trips through a dictionary and a JSON trip', () => {
        const c = new ControlSettings();
        c.setScheme(SCHEME_JOYSTICK);
        c.setAutoMode(AutoMode.ATTACK);
        c.setAutoSkill(4, true);
        c.setAutoSkill(2, true);
        const restored = new ControlSettings();
        restored.applyDict(JSON.parse(JSON.stringify(c.toDict())));
        expect([restored.scheme, restored.autoMode, restored.autoSkills]).toEqual([SCHEME_JOYSTICK, AutoMode.ATTACK, [2, 4]]);
        expect(restored.toDict()).toEqual(c.toDict());
    });

    it('Auto-battle is persisted as off', () => {
        const c = new ControlSettings();
        c.setScheme(SCHEME_JOYSTICK);
        c.setAutoMode(AutoMode.BATTLE);
        expect(c.toDict().autoMode).toBe('off');
        const restored = new ControlSettings();
        restored.applyDict(c.toDict());
        expect(restored.autoMode).toBe(AutoMode.OFF);
        c.setAutoMode(AutoMode.ATTACK);
        expect(c.toDict().autoMode).toBe('attack');
    });

    it('garbage falls back to the defaults', () => {
        const garbage = ['nonsense', 42, null, [1, 2], { scheme: 5, autoMode: 9, autoSkills: 'x' },
            { scheme: 'gamepad', autoMode: 'battle', autoSkills: { a: 1 } }];
        for (const g of garbage) {
            const c = new ControlSettings();
            c.setScheme(SCHEME_JOYSTICK);
            c.setAutoMode(AutoMode.ATTACK);
            c.applyDict(g);
            expect([c.scheme, c.autoMode, c.autoSkills]).toEqual([SCHEME_MOUSE, AutoMode.OFF, []]);
        }
    });

    it('the default scheme is the callers choice, a stored one wins', () => {
        const c = new ControlSettings();
        c.applyDict({}, SCHEME_JOYSTICK);
        expect(c.isJoystick()).toBe(true);
        const d = new ControlSettings();
        d.applyDict({ scheme: 'mouse' }, SCHEME_JOYSTICK);
        expect(d.isJoystick()).toBe(false);
    });

    it('skill ids from a file are cleaned up', () => {
        const c = new ControlSettings();
        c.applyDict({ autoSkills: [3.0, 1, 3, -2, 0, 'x', 2] });
        expect(c.autoSkills).toEqual([1, 2, 3]);
    });

    it('applyDict fires events for what changed and is silent for the same values', () => {
        const c = new ControlSettings();
        const n = counts(c);
        c.applyDict({ scheme: 'joystick', autoMode: 'attack', autoSkills: [1] });
        expect([n.scheme, n.mode, n.skills]).toEqual([[SCHEME_JOYSTICK], [AutoMode.ATTACK], 1]);
        const before = n.changed;
        c.applyDict({ scheme: 'joystick', autoMode: 'attack', autoSkills: [1] });
        expect(n.changed).toBe(before);
    });

    it('dropBattle announces itself before it switches the mode off', () => {
        const c = new ControlSettings();
        const seen = [];
        c.on('per_session_mode_dropping', (mode) => seen.push(['dropping', mode, c.autoMode]));
        c.on('changed', () => seen.push(['changed', c.autoMode]));
        c.setAutoMode(AutoMode.ATTACK);
        c.dropBattle();
        expect(seen).toEqual([['changed', AutoMode.ATTACK]]);
        seen.length = 0;
        c.setAutoMode(AutoMode.BATTLE);
        c.dropBattle();
        expect(seen).toEqual([['changed', AutoMode.BATTLE], ['dropping', AutoMode.BATTLE, AutoMode.BATTLE], ['changed', AutoMode.OFF]]);
    });

    it('dropBattle leaves everything else alone', () => {
        const c = new ControlSettings();
        c.setScheme(SCHEME_JOYSTICK);
        c.setAutoMode(AutoMode.ATTACK);
        c.setAutoSkill(2, true);
        const n = counts(c);
        c.dropBattle();
        expect(n.changed).toBe(0);
        c.setAutoMode(AutoMode.BATTLE);
        c.dropBattle();
        expect([c.autoMode, c.scheme, c.autoSkills]).toEqual([AutoMode.OFF, SCHEME_JOYSTICK, [2]]);
    });

    it('every auto mode is in the table and only OFF has no name', () => {
        for (const mode of Object.values(AutoMode)) expect(MODES[mode]).toBeDefined();
        expect([labelOf(AutoMode.OFF), labelOf(AutoMode.ATTACK), labelOf(AutoMode.BATTLE), labelOf(99)])
            .toEqual(['', 'Auto-attack', 'Auto-battle', '']);
    });

    it('the table decides what is stored and what a world visit drops', () => {
        for (const mode of Object.values(AutoMode)) {
            const c = new ControlSettings();
            c.setAutoMode(mode);
            const restored = new ControlSettings();
            restored.applyDict(c.toDict());
            const expected = MODES[mode].perSession ? AutoMode.OFF : mode;
            expect(restored.autoMode).toBe(expected);
            c.dropBattle();
            expect(c.autoMode).toBe(expected);
        }
        const fresh = new ControlSettings();
        fresh.applyDict({ autoMode: 'battle' });
        expect(fresh.autoMode).toBe(AutoMode.OFF);
    });
});

describe('ControlSettings persistence', () => {
    it('loads stored values without writing them back, then saves every change', () => {
        const st = fakeStorage({ [STORAGE_KEY]: JSON.stringify({ scheme: 'joystick', autoMode: 'attack', autoSkills: [3] }) });
        const writes = [];
        const orig = st.setItem;
        st.setItem = (k, v) => { writes.push(v); orig(k, v); };
        const c = new ControlSettings(st);
        c.loadFromStorage();
        expect([c.scheme, c.autoMode, c.autoSkills]).toEqual([SCHEME_JOYSTICK, AutoMode.ATTACK, [3]]);
        expect(writes).toEqual([]);
        c.setScheme(SCHEME_MOUSE);
        expect(JSON.parse(writes[0]).scheme).toBe('mouse');
    });

    it('Auto-battle is never saved as on', () => {
        const st = fakeStorage();
        const c = new ControlSettings(st);
        c.setAutoMode(AutoMode.BATTLE);
        expect(JSON.parse(st.data.get(STORAGE_KEY)).autoMode).toBe('off');
    });

    it('uses the default scheme when nothing is stored or the stored text is broken', () => {
        const a = new ControlSettings(fakeStorage());
        a.loadFromStorage(SCHEME_JOYSTICK);
        expect(a.isJoystick()).toBe(true);
        const b = new ControlSettings(fakeStorage({ [STORAGE_KEY]: '{not json' }));
        b.loadFromStorage(SCHEME_JOYSTICK);
        expect(b.isJoystick()).toBe(true);
    });

    it('a storage that throws never breaks the settings', () => {
        const bad = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
        const c = new ControlSettings(bad);
        expect(() => c.loadFromStorage(SCHEME_JOYSTICK)).not.toThrow();
        expect(() => c.setAutoMode(AutoMode.ATTACK)).not.toThrow();
        expect(c.autoMode).toBe(AutoMode.ATTACK);
    });

    it('works with no storage at all', () => {
        const c = new ControlSettings();
        c.loadFromStorage(SCHEME_JOYSTICK);
        expect(c.isJoystick()).toBe(true);
    });
});

describe('AutopilotState', () => {
    it('emits only on a change', () => {
        const s = new AutopilotState();
        const seen = [];
        s.on('status_changed', (status, reason) => seen.push([status, reason]));
        s.setStatus(AutoMode.ATTACK, Status.FIGHTING);
        s.setStatus(AutoMode.ATTACK, Status.FIGHTING);
        expect(seen).toEqual([[Status.FIGHTING, '']]);
        s.setStatus(AutoMode.ATTACK, Status.PAUSED, 'moving');
        expect(seen.at(-1)).toEqual([Status.PAUSED, 'moving']);
        s.reset();
        expect([s.status, s.reason, s.mode]).toEqual([Status.IDLE, '', AutoMode.OFF]);
    });

    it("the server's status words map to statuses, anything else is waiting", () => {
        expect(statusFromWire('seeking')).toBe(Status.SEEKING);
        expect(statusFromWire('fighting')).toBe(Status.FIGHTING);
        expect(statusFromWire('paused')).toBe(Status.PAUSED);
        expect(statusFromWire('stopped')).toBe(Status.STOPPED);
        for (const unknown of ['', 'resting', 'Fighting', 'starting', 'toString', '__proto__']) {
            expect(statusFromWire(unknown)).toBe(Status.IDLE);
        }
        expect(describeAuto(AutoMode.BATTLE, statusFromWire('whatever'))).toBe('Auto-battle: waiting');
    });

    it('a writer clears only its own status', () => {
        const s = new AutopilotState();
        const seen = [];
        s.on('status_changed', () => seen.push(1));
        s.setStatus(AutoMode.BATTLE, Status.STOPPED, 'died');
        s.clearIf(AutoMode.ATTACK);
        expect(s.text()).toBe('Auto-battle stopped: died');
        s.clearIf(AutoMode.BATTLE);
        expect(s.text()).toBe('');
        expect(s.mode).toBe(AutoMode.OFF);
        s.setStatus(AutoMode.ATTACK, Status.FIGHTING);
        s.clearIf(AutoMode.BATTLE);
        expect(s.text()).toBe('Auto-attack: fighting');
        const before = seen.length;
        s.reset();
        s.clearIf(AutoMode.ATTACK);
        expect(seen.length).toBe(before + 1);
    });

    it('badge text is plain English', () => {
        const { ATTACK: attack, BATTLE: battle } = AutoMode;
        expect(describeAuto(battle, Status.SEEKING)).toBe('Auto-battle: seeking');
        expect(describeAuto(attack, Status.FIGHTING)).toBe('Auto-attack: fighting');
        expect(describeAuto(attack, Status.PAUSED, 'moving')).toBe('Auto-attack: paused (moving)');
        expect(describeAuto(attack, Status.PAUSED)).toBe('Auto-attack: paused');
        expect(describeAuto(battle, Status.STOPPED, 'died')).toBe('Auto-battle stopped: died');
        expect(describeAuto(battle, Status.STOPPED)).toBe('Auto-battle stopped');
        expect(describeAuto(attack, Status.IDLE)).toBe('Auto-attack: waiting');
        expect(describeAuto(battle, Status.STARTING)).toBe('Auto-battle: starting');
        expect(describeAuto(AutoMode.OFF, Status.IDLE)).toBe('');
        const s = new AutopilotState();
        s.setStatus(battle, Status.STOPPED, 'map changed');
        expect(s.text()).toBe('Auto-battle stopped: map changed');
    });
});

describe('GameState', () => {
    it('beginSession resets everything', () => {
        const state = new GameState();
        state.world.addNpc({ id: -3 });
        state.inventory.setAll([{ objectId: 1 }], { armor: 1 });
        state.buffs.apply('x', 1, 0, 1);
        state.chat.addMessage({ text: 'x' });
        state.beginSession(9);
        expect(state.selfPlayer.id).toBe(9);
        expect(state.world.npcs.size).toBe(0);
        expect(state.inventory.items).toEqual([]);
        expect(state.buffs.isEmpty()).toBe(true);
        expect(state.chat.messages).toEqual([]);
        expect(state.isInGame()).toBe(true);
    });

    it('announces the new player and the reset', () => {
        const state = new GameState();
        const seen = [];
        state.on('self_player_changed', (p) => seen.push(['self', p.id]));
        state.on('reset_done', () => seen.push(['reset']));
        state.beginSession(4);
        state.endSession();
        expect(seen).toEqual([['self', 4], ['reset'], ['reset']]);
        expect(state.isInGame()).toBe(false);
    });

    it('entering and leaving the world drops Auto-battle but keeps the rest', () => {
        const state = new GameState();
        state.controls.setScheme(SCHEME_JOYSTICK);
        state.controls.setAutoSkill(3, true);
        state.controls.setAutoMode(AutoMode.BATTLE);
        state.beginSession(1);
        expect(state.controls.autoMode).toBe(AutoMode.OFF);
        expect(state.controls.isJoystick()).toBe(true);
        expect(state.controls.autoSkills).toEqual([3]);
        state.controls.setAutoMode(AutoMode.BATTLE);
        state.endSession();
        expect(state.controls.autoMode).toBe(AutoMode.OFF);
        state.controls.setAutoMode(AutoMode.ATTACK);
        state.beginSession(2);
        expect(state.controls.autoMode).toBe(AutoMode.ATTACK);
    });

    it('a new session clears the stick flag and the badge', () => {
        const state = new GameState();
        state.stickDriving = true;
        state.autopilot.setStatus(AutoMode.BATTLE, Status.FIGHTING);
        state.beginSession(1);
        expect(state.stickDriving).toBe(false);
        expect([state.autopilot.status, state.autopilot.mode]).toEqual([Status.IDLE, AutoMode.OFF]);
    });

    it('resolveMover: self, NPC (never created), player (created on demand)', () => {
        const state = new GameState();
        state.beginSession(1);
        expect(state.resolveMover(1)).toBe(state.selfPlayer);
        expect(state.resolveMover(-5)).toBeNull();
        const p = state.resolveMover(42);
        expect(p.id).toBe(42);
        expect(state.world.otherPlayers.get(42)).toBe(p);
        expect(state.resolveEntity(77)).toBeNull();
        expect(state.world.otherPlayers.has(77)).toBe(false);
        expect(state.resolveEntity(42)).toBe(p);
    });

    it('closeWindows closes the server-fed windows and announces', () => {
        const state = new GameState();
        const seen = [];
        state.shop.on('closed', () => seen.push('shop'));
        state.on('windows_close_requested', () => seen.push('all'));
        state.closeWindows();
        expect(seen).toEqual(['shop', 'all']);
    });

    it('acceptMap only takes the map of the current character map', () => {
        const state = new GameState();
        state.beginSession(1);
        state.currentMapId = 'a';
        expect(state.acceptMap({ mapId: 'b' })).toBe(false);
        expect(state.world.map).toBeNull();
        expect(state.acceptMap({ mapId: 'a' })).toBe(true);
        expect(state.world.map.mapId).toBe('a');
    });

    it('persists the control preferences through the injected storage', () => {
        const st = fakeStorage();
        const state = new GameState({ storage: st });
        state.controls.setScheme(SCHEME_JOYSTICK);
        expect(JSON.parse(st.data.get(STORAGE_KEY)).scheme).toBe('joystick');
    });
});
