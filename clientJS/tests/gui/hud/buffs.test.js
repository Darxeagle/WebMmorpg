import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createBuffRow } from '../../../src/gui/hud/buffRow.js';
import { BuffModel } from '../../../src/model/buffModel.js';
import { makeHudEnv } from './hudEnv.js';

let env;
let model;
beforeEach(() => {
    env = makeHudEnv();
    model = new BuffModel();
    env.state.buffCatalog.setCatalog([
        { buffId: 'bless', name: 'Blessing', tooltipLines: [{ depth: 0, text: '+10% damage' }] },
        { buffId: 'frost_root', name: 'Frost Root', tooltipLines: [] },
    ]);
});
afterEach(() => env.dispose());

function make(o = {}) {
    const row = createBuffRow({ model, catalog: env.state.buffCatalog, clock: env.clock, ...o });
    env.gui.layers.hud.add(row.widget);
    return row;
}
const visibleChips = (row) => row.chips.filter((c) => c.visible);

describe('buff row', () => {
    it('is hidden while empty and shows one chip per buff with its name (stacks as xN)', () => {
        const row = make();
        expect(row.widget.visible).toBe(false);
        const now = env.clock.now();
        model.apply('bless', 1, now, now + 10000);
        model.apply('unknown_buff', 3, now, now + 10000);
        expect(row.widget.visible).toBe(true);
        expect(visibleChips(row).map((c) => c.nameLabel.text)).toEqual(['Blessing', 'unknown_buff x3']);
    });

    it('a status-tagged buff reads as its label and gets the control chip', () => {
        const row = make();
        const now = env.clock.now();
        model.apply('frost_root', 1, now, now + 10000, 'Root');
        model.apply('bless', 1, now, now + 10000);
        const [root, bless] = visibleChips(row);
        expect(root.nameLabel.text).toBe('Rooted');
        expect(root.control).toBe(true);
        expect(bless.control).toBe(false);
    });

    it('the bar starts at the remaining ratio and depletes with the clock while the row updates', () => {
        const row = make();
        const now = env.clock.now();
        model.apply('bless', 1, now - 5000, now + 5000); // half gone
        const chip = row.chips[0];
        expect(chip.ratio).toBeCloseTo(0.5, 2);
        expect(chip.live).toBe(true);
        env.frame(2500);
        expect(chip.ratio).toBeCloseTo(0.25, 2);
        env.frame(2600); // past the expiry: empty and no longer live, the row leaves the update list
        expect(chip.ratio).toBe(0);
        expect(chip.live).toBe(false);
        expect(row.widget._updating).toBe(false);
    });

    it('a many-hours zone buff keeps an empty bar and never asks for updates', () => {
        const row = make();
        const now = env.clock.now();
        model.apply('hazard_slow', 1, now, now + 8 * 3600 * 1000, 'Slow');
        const chip = row.chips[0];
        expect(chip.live).toBe(false);
        expect(chip.ratio).toBe(0);
        expect(row.widget._updating).toBe(false);
        // Its tooltip hides the fake countdown.
        expect(chip.tooltip().meta).toBe('');
        expect(chip.tooltip().name).toBe('Slowed');
    });

    it('reuses pooled chips when buffs expire and come back', () => {
        const row = make();
        const now = env.clock.now();
        model.apply('bless', 1, now, now + 10000);
        model.apply('frost_root', 1, now, now + 10000);
        expect(row.chips).toHaveLength(2);
        model.expire('bless');
        expect(visibleChips(row)).toHaveLength(1);
        expect(visibleChips(row)[0].nameLabel.text).toBe('Frost Root');
        model.apply('bless', 2, now, now + 10000);
        expect(row.chips).toHaveLength(2); // nothing new was created
        model.clear();
        expect(row.widget.visible).toBe(false);
    });

    it('tapping a chip shows the buff tooltip (name, remaining seconds, stacks, catalog lines)', () => {
        const row = make();
        const now = env.clock.now();
        model.apply('bless', 2, now, now + 12000);
        const tip = row.chips[0].tooltip();
        expect(tip.name).toBe('Blessing');
        expect(tip.meta).toBe('12.0s · 2 stacks');
        expect(tip.lines).toEqual([{ depth: 0, text: '+10% damage' }]);
        expect(row.chips[0].interactive).toBe(true);
    });

    it('setSource swaps the model (the target frame follows the selection) and null empties the row', () => {
        const row = make();
        const other = new BuffModel();
        const now = env.clock.now();
        other.apply('bless', 1, now, now + 5000);
        row.setSource(other);
        expect(visibleChips(row)).toHaveLength(1);
        model.apply('frost_root', 1, now, now + 5000); // the old source no longer drives the row
        expect(visibleChips(row)).toHaveLength(1);
        row.setSource(null);
        expect(row.widget.visible).toBe(false);
    });

    it('the compact row has narrower chips', () => {
        const full = make();
        const compact = make({ compact: true });
        const now = env.clock.now();
        model.apply('bless', 1, now, now + 5000);
        env.frame();
        expect(compact.chips[0].w).toBeLessThan(full.chips[0].w);
    });
});
