// Port of clientGodot/tests/test_auto_battle_link.gd: the client's side of the server-side Auto-battle, driven with a fake
// socket, a fake clock and hand-made AutoBattleStatus packets (a JSON round trip, as the router hands them over).
import { describe, it, expect, beforeEach } from 'vitest';
import { AutoBattleLink, ANSWER_TIMEOUT_MS } from '../../src/app/controllers/autoBattleLink.js';
import { AutoMode, SCHEME_JOYSTICK, SCHEME_MOUSE } from '../../src/model/controlSettings.js';
import { stripNulls } from '../../src/net/wire.js';
import { makeEnv } from './harness.js';

let env;
let net;
let state;
let link;
let now; // the link's clock

beforeEach(() => {
    env = makeEnv({ catalog: false });
    ({ net, state } = env);
    state.hotbar.setCatalog([
        { templateId: 1, name: 'Attack', class: 'Combat' },
        { templateId: 2, name: 'Bolt', class: 'Magic' },
        { templateId: 3, name: 'Nova', class: 'Magic' },
        { templateId: 4, name: 'Rain', class: 'Magic' },
        { templateId: 9, name: 'Howl', class: 'Monster' },
    ]);
    env.clock.t = 1000;
    now = env.clock;
    link = new AutoBattleLink(state, env.commands, env.clock);
});

const on = () => state.controls.setAutoMode(AutoMode.BATTLE);
const off = () => state.controls.setAutoMode(AutoMode.OFF);
const mode = () => state.controls.autoMode;
const toggles = () => net.payloads('SetAutoBattle');
const badge = () => state.autopilot.text();

/** The server's AutoBattleStatus, as the handler passes it on. */
function say(p) {
    link.onStatus(stripNulls(JSON.parse(JSON.stringify(p))));
}

/** The answer to a toggle (`ack` set). */
function answer(enabled, status = 'seeking', reason = '', ack = 1, extra = {}) {
    say({ enabled, status, reason, ack, ...extra });
}

/** Switched on and answered: the steady state of a running Auto-battle. */
function running(skills = []) {
    for (const id of skills) state.controls.setAutoSkill(id, true);
    on();
    answer(true, 'seeking');
    net.sent.length = 0;
}

describe('switching it on', () => {
    it('sends the full state and lights the button and badge at once', () => {
        on();
        expect(toggles()).toEqual([{ enabled: true, skills: [] }]);
        expect(mode()).toBe(AutoMode.BATTLE); // optimistic: the button is lit before any answer
        expect(badge()).toBe('Auto-battle: starting');
        expect(link.isWaiting()).toBe(true);
        expect(link.isOn()).toBe(true);
    });

    it('the answer moves the badge from starting to what the server says', () => {
        on();
        answer(true, 'seeking');
        expect(link.isWaiting()).toBe(false);
        expect(badge()).toBe('Auto-battle: seeking');
        say({ enabled: true, status: 'fighting', reason: '', targetId: -3 });
        expect(badge()).toBe('Auto-battle: fighting');
        say({ enabled: true, status: 'paused', reason: 'moving' });
        expect(badge()).toBe('Auto-battle: paused (moving)');
        say({ enabled: true, status: 'resting' });
        expect(badge()).toBe('Auto-battle: waiting'); // a word of a later protocol reads as waiting, it does not raise
        expect(mode()).toBe(AutoMode.BATTLE);
    });

    it('works whatever the scheme; a scheme switch never turns it off', () => {
        state.controls.setScheme(SCHEME_JOYSTICK);
        on();
        answer(true, 'fighting');
        net.sent.length = 0;
        state.controls.setScheme(SCHEME_MOUSE);
        state.controls.setScheme(SCHEME_JOYSTICK);
        state.controls.setScheme(SCHEME_MOUSE);
        expect(toggles()).toEqual([]); // not a word to the server: the intent did not change
        expect(mode()).toBe(AutoMode.BATTLE);
        expect(badge()).toBe('Auto-battle: fighting');
        off();
        expect(toggles()).toEqual([{ enabled: false, skills: [] }]); // stoppable from the mouse scheme
    });

    it('can be switched on from the mouse scheme too (the link never looks at the scheme)', () => {
        on();
        expect(toggles().length).toBe(1);
    });

    it('switching from Auto-attack to Auto-battle is just an ON', () => {
        state.controls.setScheme(SCHEME_JOYSTICK);
        state.controls.setAutoMode(AutoMode.ATTACK);
        expect(toggles()).toEqual([]); // Auto-attack is none of the server's business
        state.controls.toggleAutoMode(AutoMode.BATTLE);
        expect(toggles()).toEqual([{ enabled: true, skills: [] }]);
    });
});

describe('switching it off', () => {
    it('sends an OFF at once and clears the badge', () => {
        running();
        off();
        expect(toggles()).toEqual([{ enabled: false, skills: [] }]);
        expect(badge()).toBe('');
        expect(link.isOn()).toBe(false);
        answer(false, 'stopped', '');
        expect(mode()).toBe(AutoMode.OFF);
        expect(badge()).toBe('');
        expect(link.isWaiting()).toBe(false);
    });

    it('an OFF is never held back by an ON still in flight', () => {
        on();
        off();
        expect(toggles()).toEqual([{ enabled: true, skills: [] }, { enabled: false, skills: [] }]);
    });

    it('switching off something that is not on sends nothing', () => {
        state.controls.setAutoMode(AutoMode.ATTACK);
        off();
        expect(toggles()).toEqual([]);
    });

    it('an OFF into a closed socket is quietly lost and not waited for', () => {
        running();
        net.open = false;
        off();
        expect(link.isWaiting()).toBe(false); // a send that failed has no answer to wait for
        now.t += 60000;
        link.tick(now.t);
        expect(badge()).toBe('');
        expect(mode()).toBe(AutoMode.OFF);
    });
});

describe('the skills', () => {
    it('the ticked skills travel with the toggle, filtered and ascending', () => {
        state.controls.setAutoSkill(4, true);
        state.controls.setAutoSkill(2, true);
        state.controls.setAutoSkill(1, true); // an auto-attack swing: not the player's to choose
        state.controls.setAutoSkill(9, true); // a monster's skill
        state.controls.setAutoSkill(77, true); // not in the catalog at all
        expect(toggles()).toEqual([]); // ticking skills while it is off tells the server nothing
        on();
        expect(toggles()).toEqual([{ enabled: true, skills: [2, 4] }]);
        expect(Number.isInteger(net.last().payload.skills[0])).toBe(true);
    });

    it('changed skills are re-sent while on, and only then', () => {
        running([2]);
        state.controls.setAutoSkill(3, true);
        expect(toggles()).toEqual([{ enabled: true, skills: [2, 3] }]); // the whole list again, with enabled true
        expect(badge()).not.toBe('Auto-battle: starting'); // it is running already
        answer(true, 'fighting', '', 2);
        state.controls.setAutoSkill(2, false);
        expect(toggles()).toEqual([{ enabled: true, skills: [2, 3] }, { enabled: true, skills: [3] }]);
    });

    it('a change that leaves the filtered list alone sends nothing', () => {
        running([2]);
        state.controls.setAutoSkill(1, true); // a swing
        state.controls.setAutoSkill(77, true); // unknown
        state.controls.setScheme(SCHEME_JOYSTICK);
        state.controls.setAutoSkill(1, false);
        expect(toggles()).toEqual([]);
    });

    it('changed skills wait for the answer in flight and then go out once', () => {
        on();
        state.controls.setAutoSkill(2, true);
        state.controls.setAutoSkill(3, true);
        expect(toggles()).toEqual([{ enabled: true, skills: [] }]); // one ON in flight at a time: the newer ones coalesce
        answer(true, 'seeking');
        expect(toggles()).toEqual([{ enabled: true, skills: [] }, { enabled: true, skills: [2, 3] }]); // ...into ONE, the latest
        answer(true, 'fighting', '', 2);
        expect(toggles().length).toBe(2);
        expect(badge()).toBe('Auto-battle: fighting');
    });

    it('the skills the server accepted are not adopted on an answer and cause no resend', () => {
        state.controls.setAutoSkill(2, true);
        state.controls.setAutoSkill(3, true);
        on();
        answer(true, 'seeking', '', 1, { skills: [2] }); // the server dropped one of them
        expect(state.controls.autoSkills).toEqual([2, 3]); // the player's marks are the player's
        expect(toggles().length).toBe(1); // and the difference does not start a loop of re-sends
        say({ enabled: true, status: 'fighting', reason: '', skills: [2] });
        expect(toggles().length).toBe(1);
    });

    it('an OFF restates the list the server already has, not a possibly empty local one', () => {
        running([2, 3]);
        state.hotbar.clear(); // the catalog is gone (a reconnect): the local list cannot be filtered right now
        off();
        expect(toggles()).toEqual([{ enabled: false, skills: [2, 3] }]); // never clobber the server's list with an empty one
    });
});

describe('a toggle in flight', () => {
    it('a newer ON waits for the older toggles; their answers are not mistaken for a refusal', () => {
        on(); // #1
        off(); // #2: not held back
        on(); // #3: has to wait
        expect(toggles()).toEqual([{ enabled: true, skills: [] }, { enabled: false, skills: [] }]);
        answer(true, 'seeking', '', 1);
        expect(mode()).toBe(AutoMode.BATTLE); // the answer to #1 describes a state we have already left
        expect(toggles().length).toBe(2); // still waiting for #2
        answer(false, 'stopped', '', 2);
        expect(mode()).toBe(AutoMode.BATTLE); // the OFF's answer is not a refusal of the ON that follows it
        expect(toggles().length).toBe(3); // the newest ON goes out once the older ones are answered
        expect(toggles()[2]).toEqual({ enabled: true, skills: [] });
        expect(badge()).toBe('Auto-battle: starting');
        answer(true, 'seeking', '', 3);
        expect(badge()).toBe('Auto-battle: seeking');
        expect(link.isWaiting()).toBe(false);
    });

    it('a status change that beats the answer to the ON is shown and does not end the wait', () => {
        on();
        say({ enabled: true, status: 'fighting', reason: '' }); // no ack: a change, not the answer
        expect(badge()).toBe('Auto-battle: fighting');
        expect(link.isWaiting()).toBe(true);
        answer(true, 'fighting');
        expect(link.isWaiting()).toBe(false);
        expect(mode()).toBe(AutoMode.BATTLE);
    });

    it('an unsolicited ON status while the player is switching it off is ignored', () => {
        running();
        off();
        say({ enabled: true, status: 'fighting', reason: '' }); // the driver reporting before it saw the OFF
        expect(mode()).toBe(AutoMode.OFF); // not adopted back: the OFF is on its way
        expect(badge()).toBe('');
        answer(false, 'stopped', '', 2);
        expect(mode()).toBe(AutoMode.OFF);
    });
});

describe('refusals and stops by the server', () => {
    it('a refusal turns the mode off without echoing, and says why', () => {
        on();
        answer(false, 'stopped', 'dead');
        expect(mode()).toBe(AutoMode.OFF);
        expect(badge()).toBe('Auto-battle stopped: dead');
        expect(toggles().length).toBe(1); // no OFF goes back: the server already said it is off
        expect(link.isOn()).toBe(false);
        expect(link.isWaiting()).toBe(false);
    });

    it('the server stopping it by itself turns the mode off without echoing', () => {
        for (const reason of ['died', 'map changed', 'timeout', 'error']) {
            running();
            say({ enabled: false, status: 'stopped', reason });
            expect(mode(), reason).toBe(AutoMode.OFF);
            expect(badge(), reason).toBe(`Auto-battle stopped: ${reason}`);
            expect(toggles(), reason).toEqual([]); // nothing goes back
            expect(link.isOn(), reason).toBe(false);
        }
    });

    it('a stopped message stays up until the player does something else', () => {
        on();
        answer(false, 'stopped', 'dead');
        say({ enabled: false, status: 'stopped', reason: 'dead' }); // a redundant status
        state.controls.setScheme(SCHEME_JOYSTICK);
        expect(badge()).toBe('Auto-battle stopped: dead');
        on();
        expect(badge()).toBe('Auto-battle: starting'); // pressing the button again starts afresh
    });

    it('after a stop the next press switches it on again', () => {
        running();
        say({ enabled: false, status: 'stopped', reason: 'died' });
        net.sent.length = 0;
        on();
        expect(toggles()).toEqual([{ enabled: true, skills: [] }]);
    });
});

describe('no answer', () => {
    it('three seconds without an answer turns it off and tries one OFF', () => {
        on();
        now.t = 1000 + ANSWER_TIMEOUT_MS - 1;
        link.tick(now.t);
        expect(mode()).toBe(AutoMode.BATTLE); // not yet
        now.t = 1000 + ANSWER_TIMEOUT_MS;
        link.tick(now.t);
        expect(mode()).toBe(AutoMode.OFF);
        expect(badge()).toBe('Auto-battle stopped: no response');
        expect(toggles()).toEqual([{ enabled: true, skills: [] }, { enabled: false, skills: [] }]); // a best-effort OFF
        expect(link.isWaiting()).toBe(false);
        expect(link.isOn()).toBe(false);
        now.t += 60000;
        link.tick(now.t);
        expect(toggles().length).toBe(2); // and it does not keep trying
    });

    it('an ON into a refusing socket gives up the same way', () => {
        net.accept = false;
        on();
        expect(net.attempts).toEqual(['SetAutoBattle']);
        expect(mode()).toBe(AutoMode.BATTLE); // optimistic all the same
        expect(badge()).toBe('Auto-battle: starting');
        link.tick(1000 + ANSWER_TIMEOUT_MS);
        expect(mode()).toBe(AutoMode.OFF);
        expect(badge()).toBe('Auto-battle stopped: no response');
        expect(net.attempts).toEqual(['SetAutoBattle', 'SetAutoBattle']);
    });

    it('an ON into a closed socket gives up the same way', () => {
        net.open = false;
        on();
        expect(link.isWaiting()).toBe(true);
        link.tick(1000 + ANSWER_TIMEOUT_MS);
        expect(mode()).toBe(AutoMode.OFF);
        expect(badge()).toBe('Auto-battle stopped: no response');
    });

    it('an answer in time cancels the timeout', () => {
        on();
        now.t = 3500;
        answer(true, 'seeking');
        now.t = 60000;
        link.tick(now.t);
        expect(mode()).toBe(AutoMode.BATTLE);
        expect(badge()).toBe('Auto-battle: seeking');
    });

    it('each older answer restarts the wait for the rest', () => {
        on();
        off();
        now.t = 3900;
        answer(true, 'seeking', '', 1); // one of two answers is in, 2.9 s after the start
        link.tick(5000);
        expect(mode()).toBe(AutoMode.OFF); // it was switched off, and that is not undone by a timeout
        expect(badge()).toBe(''); // the timeout of an OFF is not worth a message
        expect(link.isWaiting()).toBe(true); // the last answer is still owed, 1.1 s into its wait
        link.tick(3900 + ANSWER_TIMEOUT_MS);
        expect(link.isWaiting()).toBe(false);
    });

    it('a running one is not timed out (a quiet server is a busy server)', () => {
        running();
        now.t += 600000;
        link.tick(now.t);
        expect(mode()).toBe(AutoMode.BATTLE);
    });
});

describe('the server is the only truth on attach', () => {
    it('an unsolicited ON status turns the mode on and adopts the skills, without an echo', () => {
        state.controls.setScheme(SCHEME_JOYSTICK);
        state.controls.setAutoMode(AutoMode.ATTACK);
        state.controls.setAutoSkill(4, true); // a local mark the server does not know about
        say({ enabled: true, status: 'fighting', reason: '', targetId: -3, skills: [3, 2] });
        expect(mode()).toBe(AutoMode.BATTLE);
        expect(state.controls.autoSkills).toEqual([2, 3]); // the server's list replaces the local one
        expect(badge()).toBe('Auto-battle: fighting');
        expect(link.isOn()).toBe(true);
        expect(net.sent.length).toBe(0); // adopting the server's word sends nothing
        state.controls.setScheme(SCHEME_MOUSE);
        state.controls.setScheme(SCHEME_JOYSTICK);
        expect(net.sent.length).toBe(0); // and nothing later either
    });

    it('attaching in the mouse scheme works and it can be stopped from there', () => {
        say({ enabled: true, status: 'seeking', reason: '', skills: [] });
        expect(mode()).toBe(AutoMode.BATTLE);
        expect(state.controls.isJoystick()).toBe(false);
        off();
        expect(toggles()).toEqual([{ enabled: false, skills: [] }]);
    });

    it('a status with no skill list keeps the local marks', () => {
        state.controls.setAutoSkill(2, true);
        say({ enabled: true, status: 'seeking', reason: '' });
        expect(state.controls.autoSkills).toEqual([2]);
        expect(net.sent.length).toBe(0);
    });

    it('adopting before the skill catalog arrives never clobbers the server\'s list', () => {
        state.hotbar.clear(); // the burst's status can beat the SkillCatalog
        say({ enabled: true, status: 'seeking', reason: '', skills: [2, 3] });
        expect(state.controls.autoSkills).toEqual([2, 3]);
        state.controls.setScheme(SCHEME_JOYSTICK); // any change before the catalog is here
        expect(toggles()).toEqual([]); // no ON with an empty list over the server's own
        state.hotbar.setCatalog([{ templateId: 2, name: 'Bolt', class: 'Magic' }, { templateId: 3, name: 'Nova', class: 'Magic' }]);
        state.controls.setScheme(SCHEME_MOUSE);
        expect(toggles()).toEqual([{ enabled: true, skills: [2, 3] }]); // with the catalog known, the list is restated once
    });

    it('an OFF status on a fresh entry changes nothing', () => {
        say({ enabled: false, status: 'stopped', reason: '' });
        expect(mode()).toBe(AutoMode.OFF);
        expect(badge()).toBe('');
        expect(net.sent.length).toBe(0);
    });

    it('an attach while Auto-attack was stored switches to Auto-battle (the radio group)', () => {
        state.controls.setScheme(SCHEME_JOYSTICK);
        state.controls.setAutoMode(AutoMode.ATTACK);
        say({ enabled: true, status: 'seeking', reason: '' });
        expect(mode()).toBe(AutoMode.BATTLE);
    });

    it('the packet arrives through GameState auto_battle_status (what the handler emits)', () => {
        state.emit('auto_battle_status', { enabled: true, status: 'seeking', reason: '' });
        expect(mode()).toBe(AutoMode.BATTLE);
        expect(badge()).toBe('Auto-battle: seeking');
    });
});

describe('connection and session boundaries', () => {
    it('a lost connection keeps the intent: the character keeps fighting', () => {
        running([2]);
        net.open = false; // the socket drops; the link is not even told
        now.t += 120000;
        link.tick(now.t);
        expect(mode()).toBe(AutoMode.BATTLE);
        expect(link.isOn()).toBe(true);
        expect(badge()).toBe('Auto-battle: seeking'); // no 'stopped: disconnected'
    });

    it('entering and leaving the world forget the intent without a word', () => {
        running([2]);
        state.endSession(); // back in the lobby (Log Out, Switch Character, the reconnect's first step)
        expect(mode()).toBe(AutoMode.OFF);
        expect(link.isOn()).toBe(false);
        expect(toggles()).toEqual([]); // Auto-battle is meant to keep going on the server
        expect(badge()).toBe('');
        state.beginSession(2);
        state.controls.setScheme(SCHEME_JOYSTICK);
        state.controls.setScheme(SCHEME_MOUSE);
        expect(toggles()).toEqual([]);
        expect(link.isWaiting()).toBe(false);
    });

    it('a world entry with a toggle in flight forgets it too and never times out', () => {
        on();
        state.beginSession(2);
        expect(link.isWaiting()).toBe(false);
        expect(toggles().length).toBe(1); // only the original ON
        now.t += 60000;
        link.tick(now.t);
        expect(badge()).toBe(''); // nothing to give up on
    });

    it('the burst after a login re-learns the truth after a boundary', () => {
        running([2]);
        state.endSession();
        state.beginSession(1);
        say({ enabled: true, status: 'fighting', reason: '', skills: [2] });
        expect(mode()).toBe(AutoMode.BATTLE);
        expect(badge()).toBe('Auto-battle: fighting');
        expect(toggles()).toEqual([]);
    });

    it('reset_done clears the link silently', () => {
        on();
        state.emit('reset_done');
        expect(link.isOn()).toBe(false);
        expect(link.isWaiting()).toBe(false);
        expect(toggles().length).toBe(1);
        link.tick(now.t + 60000);
        expect(toggles().length).toBe(1);
    });

    it('a late answer after the world was re-entered is just the server\'s word', () => {
        on();
        state.beginSession(2);
        answer(true, 'fighting'); // the old ON's answer, now unsolicited: the server really is fighting
        expect(mode()).toBe(AutoMode.BATTLE);
        expect(badge()).toBe('Auto-battle: fighting');
        expect(toggles().length).toBe(1); // and no echo
    });

    it('dispose unsubscribes', () => {
        link.dispose();
        on();
        state.emit('auto_battle_status', { enabled: false, status: 'stopped', reason: 'x' });
        expect(toggles()).toEqual([]);
    });
});
