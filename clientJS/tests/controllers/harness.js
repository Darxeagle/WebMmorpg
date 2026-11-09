// Shared harness for the controller tests: a fake socket that records every packet, the real GameCommands over it, a
// fake server clock and a GameState with a hand-made world. Mirrors clientGodot/tests/fake_net.gd.
import { GameState } from '../../src/model/gameState.js';
import { NpcModel } from '../../src/model/npcModel.js';
import { GameCommands } from '../../src/net/commands.js';
import { SCHEME_JOYSTICK } from '../../src/model/controlSettings.js';

export class FakeNet {
    constructor() {
        /** Packets that went out. */
        this.sent = [];
        /** The type of EVERY send tried, accepted or not, in order. */
        this.attempts = [];
        /** false = the socket is closed (isOpen() and every send fail). */
        this.open = true;
        /** false = the socket is open but every send is refused (a dying connection). */
        this.accept = true;
    }

    isOpen() {
        return this.open;
    }

    send(packet) {
        this.attempts.push(packet.type);
        if (!this.accept || !this.open) return false;
        this.sent.push(JSON.parse(JSON.stringify(packet)));
        return true;
    }

    types() {
        return this.sent.map((p) => p.type);
    }

    last() {
        return this.sent[this.sent.length - 1];
    }

    count(type) {
        return this.sent.filter((p) => p.type === type).length;
    }

    /** The payloads of every packet of `type`. */
    payloads(type) {
        return this.sent.filter((p) => p.type === type).map((p) => p.payload);
    }
}

/** A server clock the test moves by hand. */
export function fakeClock(start = 1_000_000) {
    return {
        t: start,
        now() { return this.t; },
        localNow() { return this.t; },
    };
}

/**
 * A GameState in a session (character id 1, standing at 1000,1000) with the real GameCommands over a FakeNet. The
 * catalog has an auto-attack swing (1), a targeted skill (2), a self skill (3) and a ground skill (4).
 */
export function makeEnv({ joystick = false, selfAt = { x: 1000, y: 1000 }, catalog = true } = {}) {
    const net = new FakeNet();
    const clock = fakeClock();
    const commands = new GameCommands(net, clock);
    const state = new GameState();
    state.beginSession(1);
    state.selfPlayer.stopAt(selfAt);
    if (catalog) {
        state.hotbar.setCatalog([
            { templateId: 1, name: 'Attack', class: 'Combat' },
            { templateId: 2, name: 'Bolt', class: 'Magic', requiresTarget: true, manaCost: 10, cooldownMs: 3000 },
            { templateId: 3, name: 'Nova', class: 'Magic', manaCost: 20, cooldownMs: 5000 },
            { templateId: 4, name: 'Rain', class: 'Magic', isGroundTargeted: true, radius: 60, manaCost: 5, cooldownMs: 4000 },
            { templateId: 9, name: 'Howl', class: 'Monster' },
        ]);
    }
    if (joystick) state.controls.setScheme(SCHEME_JOYSTICK);
    return { net, clock, commands, state };
}

/** Adds an NPC of `kind` (default a living Monster) at `pos`. */
export function addNpc(state, id, pos, kind = 'Monster', hp = 10, size = 72) {
    const npc = NpcModel.fromSpawn({ objectId: id, name: `N${id}`, hp, maxHp: 10, kind, size, pos: { x: pos.x, y: pos.y } });
    state.world.addNpc(npc);
    return npc;
}
