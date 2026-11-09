// The quick-use choice (port of item_use_controller.gd): which bag stack the key uses, and the flash when there is none.
import { describe, it, expect } from 'vitest';
import { ItemUseController } from '../../src/app/controllers/itemUseController.js';
import { createControllers } from '../../src/app/controllers/index.js';
import { GameState } from '../../src/model/gameState.js';
import { GameCommands } from '../../src/net/commands.js';
import { FakeNet, fakeClock } from './harness.js';

const POTION = { objectId: 11, name: 'Health Potion', use: { healHp: 50, cooldownMs: 15000, cooldownGroup: 'potion' } };
const BREAD = { objectId: 13, name: 'Bread', use: { healHp: 5, cooldownMs: 5000, cooldownGroup: 'food' } };
const LOG = { objectId: 14, name: 'Log', use: null };

function make() {
    const net = new FakeNet();
    const clock = fakeClock(1_000_000);
    const commands = new GameCommands(net, clock);
    const state = new GameState();
    state.beginSession(1);
    const flashes = [];
    state.hotbar.on('flash_requested', (t) => flashes.push(t));
    return { net, clock, state, flashes, controller: new ItemUseController(state, commands, clock) };
}

describe('item use controller', () => {
    it('uses the first usable stack', () => {
        const t = make();
        t.state.inventory.setAll([LOG, POTION, BREAD], {});
        expect(t.controller.useFirstUsable()).toBe(true);
        expect(t.net.payloads('UseItem')).toEqual([{ objectId: 11 }]);
    });

    it('skips a stack whose group is cooling down, and falls back to the first one when all are', () => {
        const t = make();
        t.state.inventory.setAll([POTION, BREAD], {});
        t.state.inventory.noteUsed('Health Potion', 'potion', 15000, t.clock.now());
        t.controller.useFirstUsable();
        t.state.inventory.noteUsed('Bread', 'food', 5000, t.clock.now());
        t.controller.useFirstUsable();
        expect(t.net.payloads('UseItem')).toEqual([{ objectId: 13 }, { objectId: 11 }]);
    });

    it('flashes "nothing to use" and sends nothing when the bag holds no usable stack', () => {
        const t = make();
        t.state.inventory.setAll([LOG, { ...POTION, slot: 'Armor' }], {});
        expect(t.controller.useFirstUsable()).toBe(false);
        expect(t.flashes).toEqual(['Нечего использовать']);
        expect(t.net.count('UseItem')).toBe(0);
    });

    it('is part of createControllers', () => {
        const net = new FakeNet();
        const clock = fakeClock();
        const state = new GameState();
        const c = createControllers({ state, commands: new GameCommands(net, clock), clock });
        expect(c.itemUse).toBeInstanceOf(ItemUseController);
        c.dispose();
    });
});
