import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHotbar, skillTooltip, skillToastText, FLASH_MS, SKILL_TOAST_MS } from '../../../src/gui/hud/hotbar.js';
import { createHudGui } from '../../../src/gui/hud/index.js';
import { AutoMode } from '../../../src/model/controlSettings.js';
import { discoveryToast, achievementToast } from '../../../src/logic/discoveryText.js';
import { guiScaleFor } from '../../../src/core/uiScale.js';
import { makeHudEnv } from './hudEnv.js';

function skills(n) {
    const out = [];
    for (let i = 1; i <= n; i++) out.push({ templateId: i, name: `S${i}`, manaCost: i % 3 === 0 ? 0 : i * 5, cooldownMs: 3000, range: 100, class: 'Skill', tooltipLines: ['Hits things'] });
    return out;
}

let env;
beforeEach(() => { env = makeHudEnv(); });
afterEach(() => env.dispose());

function make(n = 12, extra = {}) {
    const calls = [];
    const flashes = [];
    env.state.hotbar.setCatalog(skills(n));
    const bar = createHotbar({ state: env.state, clock: env.clock, onSkill: (id, force) => calls.push([id, force]), flash: (t) => flashes.push(t), ...extra });
    env.gui.layers.hud.add(bar.widget);
    return { bar, calls, flashes };
}

describe('hotbar slots', () => {
    it('makes one slot per catalog entry with the key labels of logic/hotbarKeys (1-9 then 0, none after)', () => {
        const { bar } = make(12);
        expect(bar.slotCount()).toBe(12);
        expect(bar.slotFor(1).keyLabel.text).toBe('1');
        expect(bar.slotFor(9).keyLabel.text).toBe('9');
        expect(bar.slotFor(10).keyLabel.text).toBe('0');
        expect(bar.slotFor(11).keyLabel.text).toBe('');
        expect(bar.slotFor(1).nameLabel.text).toBe('S1');
        expect(bar.slotFor(1).costLabel.text).toBe('5 MP');
        expect(bar.slotFor(3).costLabel.text).toBe(''); // a free skill shows no cost
    });

    it('rebuilds on a catalog change: reuses slots, drops the extra ones', () => {
        const { bar } = make(5);
        const first = bar.slotFor(1);
        env.state.hotbar.setCatalog(skills(3));
        expect(bar.slotCount()).toBe(3);
        expect(bar.slotFor(1)).toBe(first);
        expect(bar.widget.children).toHaveLength(3);
        env.state.hotbar.setCatalog(skills(8));
        expect(bar.widget.children).toHaveLength(8);
    });

    it('the tooltip is the skill name, "20 mana . cooldown 3.0s . range 100" and the server lines', () => {
        const { bar } = make(4);
        const tip = bar.slotFor(4).tooltip();
        expect(tip.name).toBe('S4');
        expect(tip.meta).toBe('20 mana · cooldown 3.0s · range 100');
        expect(tip.lines).toEqual(['Hits things']);
        expect(skillTooltip({ name: 'X' }).lines).toEqual([]);
    });

    it('a press fires onSkill at pointer DOWN with the force flag from Ctrl / Shift', () => {
        const { bar, calls } = make(3);
        const slot = bar.slotFor(2);
        slot.onPointerDown({ type: 'touch', button: 0, ctrl: false, shift: false });
        slot.onPointerDown({ type: 'mouse', button: 0, ctrl: true, shift: false });
        slot.onPointerDown({ type: 'mouse', button: 2, ctrl: false, shift: false }); // right click: nothing
        expect(calls).toEqual([[2, false], [2, true]]);
    });

    it('forwards the model flash text', () => {
        const { flashes } = make(3);
        env.state.hotbar.flash('No target');
        expect(flashes).toEqual(['No target']);
        expect(FLASH_MS).toBe(1500);
    });

    it('marks only the armed ground skill', () => {
        const { bar } = make(4);
        bar.setArmed(3);
        expect(bar.entries.map((e) => e.slot._armed)).toEqual([false, false, true, false]);
        bar.setArmed(null);
        expect(bar.entries.some((e) => e.slot._armed)).toBe(false);
    });

    it('shows the auto mark on the Auto-battle skills in either scheme', () => {
        const { bar } = make(4);
        const c = env.state.controls;
        c.setAutoSkills([2, 3]);
        expect(bar.entries.map((e) => e.slot.autoBadge.visible)).toEqual([false, true, true, false]); // mouse scheme
        c.setScheme('joystick');
        expect(bar.entries.map((e) => e.slot.autoBadge.visible)).toEqual([false, true, true, false]);
        c.setScheme('mouse');
        c.setAutoMode(AutoMode.BATTLE);
        expect(bar.slotFor(2).autoBadge.visible).toBe(true);
        c.setAutoSkills([]);
        expect(bar.slotFor(2).autoBadge.visible).toBe(false);
    });
});

describe('hotbar: learned, locked and hidden skills', () => {
    // 1..6 manual: 1 unlocked from the start, 2 at level 2, 3 at level 3, 4 grant-only, 5 a Combat swing, 6 a monster skill.
    function lockedCatalog() {
        return [
            { templateId: 1, name: 'Rush', manaCost: 10, class: 'Warlord', unlockLevel: 0, cooldownMs: 3000, tooltipLines: [] },
            { templateId: 2, name: 'Strike', manaCost: 5, class: 'Warlord', unlockLevel: 2, cooldownMs: 3000, tooltipLines: [] },
            { templateId: 3, name: 'Charge', manaCost: 0, class: 'Warlord', unlockLevel: 3, cooldownMs: 3000, tooltipLines: [] },
            { templateId: 4, name: 'Fireball', manaCost: 20, class: 'Mage', unlockLevel: -1 },
            { templateId: 5, name: 'Swing', class: 'Combat', unlockLevel: 0 },
            { templateId: 6, name: 'Gore', class: 'Monster', unlockLevel: 0 },
        ];
    }

    function makeLocked(learned) {
        const calls = [];
        const toasts = [];
        env.state.hotbar.setCatalog(lockedCatalog());
        if (learned) env.state.hotbar.setLearned(learned);
        const bar = createHotbar({ state: env.state, clock: env.clock, onSkill: (id) => calls.push(id), skillToast: (t) => toasts.push(t) });
        env.gui.layers.hud.add(bar.widget);
        return { bar, calls, toasts };
    }

    it('no LearnedSkills ever received: every catalog entry has a slot, none dimmed (an older server)', () => {
        const { bar } = makeLocked(null);
        expect(bar.slotCount()).toBe(6);
        for (const e of bar.entries) {
            expect(e.slot.lockedLevel).toBe(0);
            expect(e.slot.alpha).toBe(1);
        }
    });

    it('shows learned + locked slots only; a locked one is dimmed and reads "Ур. N" instead of the cost', () => {
        const { bar } = makeLocked([1]);
        expect(bar.entries.map((e) => e.id)).toEqual([1, 2, 3]); // 4 (grant-only), 5 (swing) and 6 (monster) have no slot
        expect(bar.slotFor(4)).toBe(null);
        const learned = bar.slotFor(1);
        expect(learned.alpha).toBe(1);
        expect(learned.costLabel.text).toBe('10 MP');
        const locked = bar.slotFor(2);
        expect(locked.lockedLevel).toBe(2);
        expect(locked.alpha).toBeLessThan(1);
        expect(locked.costLabel.text).toBe('Ур. 2');
        expect(bar.slotFor(3).costLabel.text).toBe('Ур. 3'); // a free locked skill shows the level too
    });

    it('the key labels count the displayed slots', () => {
        const { bar } = makeLocked([1]);
        expect(bar.entries.map((e) => e.slot.keyLabel.text)).toEqual(['1', '2', '3']);
        env.state.hotbar.setLearned([1, 4]); // the grant-only skill appears in its templateId place
        expect(bar.entries.map((e) => [e.id, e.slot.keyLabel.text])).toEqual([[1, '1'], [2, '2'], [3, '3'], [4, '4']]);
    });

    it('a level-up unlock re-lights the slot in place and keeps its cooldown (the bar is rebuilt, not re-made)', () => {
        const { bar } = makeLocked([1]);
        const slot = bar.slotFor(2);
        env.state.hotbar.setLearned([1, 2]);
        expect(bar.slotFor(2)).toBe(slot);
        expect(slot.lockedLevel).toBe(0);
        expect(slot.alpha).toBe(1);
        expect(slot.costLabel.text).toBe('5 MP');
    });

    it('a locked slot still forwards the press (the controller answers it); no auto mark on it', () => {
        const { bar, calls } = makeLocked([1]);
        bar.slotFor(3).onPointerDown({ type: 'touch', button: 0 });
        expect(calls).toEqual([3]);
        env.state.controls.setAutoSkills([1, 2]);
        env.state.controls.setScheme('joystick');
        expect(bar.slotFor(1).autoBadge.visible).toBe(true);
        expect(bar.slotFor(2).autoBadge.visible).toBe(false);
    });

    it('the tooltip of a locked slot says when it opens', () => {
        const { bar } = makeLocked([1]);
        expect(bar.slotFor(2).tooltip().meta).toBe('Откроется на уровне 2 · 5 mana · cooldown 3.0s');
        expect(skillTooltip({ name: 'X' }, 4).meta).toBe('Откроется на уровне 4');
        expect(skillTooltip({ name: 'X' }, 0).meta).toBe('');
    });

    it('SkillLearned shows "Новый навык: <name>!" through the toast callback', () => {
        const { toasts } = makeLocked([1]);
        env.state.hotbar.noteLearned({ skillId: 2, name: 'Strike', source: 'level', level: 2 });
        expect(toasts).toEqual(['Новый навык: Strike!']);
        expect(skillToastText('Charge')).toBe('Новый навык: Charge!');
    });

    it('a discovery and an achievement ceremony go through the same toast callback', () => {
        const { toasts } = makeLocked([1]);
        env.state.discovery.noteDiscovery({ id: 1, name: 'Wolf Den', xp: 60 });
        env.state.discovery.noteAchievement({ id: 2, name: 'First Blood', title: 'Hunter' });
        expect(toasts).toEqual([discoveryToast({ name: 'Wolf Den', xp: 60 }), achievementToast({ name: 'First Blood', title: 'Hunter' })]);
        expect(toasts[0]).toContain('Wolf Den');
        expect(toasts[1]).toContain('Hunter');
    });

    it('several ceremonies at once stack in the gui (a level-up: skill + discovery + achievement) and none replaces another', () => {
        env.state.hotbar.setCatalog(lockedCatalog());
        env.state.hotbar.setLearned([1]);
        const hud = createHudGui({ gui: env.gui, state: env.state, renderer: env.renderer, clock: env.clock });
        hud.setActive(true);
        env.state.hotbar.noteLearned({ skillId: 2, name: 'Strike', source: 'level', level: 2 });
        env.state.discovery.noteDiscovery({ id: 1, name: 'Wolf Den', xp: 60 });
        env.state.discovery.noteAchievement({ id: 2, name: 'First Blood' });
        const shown = env.gui.toasts.toasts.filter((t) => t.visible).map((t) => t.text);
        expect(shown).toHaveLength(3);
        expect(shown).toContain(skillToastText('Strike'));
        expect(shown).toContain(discoveryToast({ name: 'Wolf Den', xp: 60 }));
        expect(shown).toContain(achievementToast({ name: 'First Blood' }));
        hud.dispose();
    });

    it('in the hud the skill toast is a 3 s info toast above the hotbar', () => {
        env.state.hotbar.setCatalog(lockedCatalog());
        env.state.hotbar.setLearned([1]);
        const hud = createHudGui({ gui: env.gui, state: env.state, renderer: env.renderer, clock: env.clock });
        hud.setActive(true);
        env.state.hotbar.noteLearned({ skillId: 2, name: 'Strike', source: 'level', level: 2 });
        const shown = () => env.gui.toasts.toasts.filter((t) => t.visible).map((t) => t.text);
        expect(shown()).toEqual(['Новый навык: Strike!']);
        env.frame(FLASH_MS + 100);
        expect(shown()).toEqual(['Новый навык: Strike!']); // longer than the 1.5 s flash
        env.frame(SKILL_TOAST_MS);
        expect(shown()).toEqual([]);
        hud.dispose();
    });
});

describe('hotbar cooldowns', () => {
    it('picks a new cooldown anchor up on the next poll and counts it down with the gui update', () => {
        const { bar } = make(3);
        const slot = bar.slotFor(1);
        env.state.hotbar.startCooldown(1, env.clock.now(), 3000);
        expect(slot.cooldownRemaining).toBe(0); // the model has no event: the poll notices it
        bar.tick();
        expect(slot.cooldownRemaining).toBe(3000);
        expect(slot.shade.visible).toBe(true);
        env.frame(1000);
        expect(slot.cooldownRemaining).toBe(2000);
        env.frame(2100);
        expect(slot.cooldownRemaining).toBe(0);
        expect(slot.shade.visible).toBe(false);
    });

    it('starts from the REMAINING time when the anchor is already running (a cast started 1 s ago)', () => {
        const { bar } = make(3);
        env.state.hotbar.startCooldown(2, env.clock.now() - 1000, 3000);
        bar.tick();
        expect(bar.slotFor(2).cooldownRemaining).toBe(2000);
    });

    it('ignores an anchor that already ran out and clears a removed one', () => {
        const { bar } = make(3);
        env.state.hotbar.startCooldown(1, env.clock.now() - 5000, 3000);
        bar.tick();
        expect(bar.slotFor(1).cooldownRemaining).toBe(0);
        env.state.hotbar.startCooldown(3, env.clock.now(), 3000);
        bar.tick();
        expect(bar.slotFor(3).cooldownRemaining).toBe(3000);
        env.state.hotbar.cooldownStart.delete(3);
        bar.tick();
        expect(bar.slotFor(3).cooldownRemaining).toBe(0);
    });

    it('resyncs a running slot with the server clock when it drifted (a long frame, a hidden tab)', () => {
        const { bar } = make(3);
        env.state.hotbar.startCooldown(1, env.clock.now(), 3000);
        bar.tick();
        env.clock.t += 2000; // the clock moved on, the gui did not update meanwhile
        bar.tick();
        expect(bar.slotFor(1).cooldownRemaining).toBe(1000);
    });

    it('polls only while active, ~20 times a second, and nothing is on the update list when idle', () => {
        const { bar } = make(3);
        env.state.hotbar.startCooldown(1, env.clock.now(), 3000);
        env.frame(100);
        expect(bar.slotFor(1).cooldownRemaining).toBe(0); // inactive: no poll
        bar.setActive(true);
        expect(bar.slotFor(1).cooldownRemaining).toBeGreaterThan(0);
        env.frame(10); // the first update after activation polls at once
        env.state.hotbar.startCooldown(2, env.clock.now(), 3000);
        env.frame(10);
        expect(bar.slotFor(2).cooldownRemaining).toBe(0); // under the 50 ms step
        env.frame(60);
        expect(bar.slotFor(2).cooldownRemaining).toBeGreaterThan(0);
        bar.setActive(false);
        env.state.hotbar.startCooldown(3, env.clock.now(), 3000);
        env.frame(100);
        env.frame(100);
        expect(bar.slotFor(3).cooldownRemaining).toBe(0);
    });

    it('a catalog change keeps the running cooldowns (re-read from the model)', () => {
        const { bar } = make(3);
        env.state.hotbar.startCooldown(1, env.clock.now(), 3000);
        bar.tick();
        env.state.hotbar.setCatalog(skills(3));
        expect(bar.slotFor(1).cooldownRemaining).toBe(3000);
    });
});

describe('hotbar layout in the hud', () => {
    function hudAt(cssW, cssH, mobile = true, count = 17) {
        env.dispose();
        env = makeHudEnv({ w: cssW, h: cssH, scale: guiScaleFor(cssW, cssH) });
        env.state.hotbar.setCatalog(skills(count));
        const hud = createHudGui({ gui: env.gui, state: env.state, renderer: env.renderer, clock: env.clock, mobile });
        hud.setActive(true);
        env.frame();
        env.frame();
        return hud;
    }

    function rows(hud) {
        const by = new Map();
        for (const e of hud.parts.hotbar.entries) {
            const k = e.slot.y;
            if (!by.has(k)) by.set(k, []);
            by.get(k).push(e.slot);
        }
        return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
    }

    it('upright, the slots stand in columns at the right edge, above the chat bar', () => {
        const hud = hudAt(384, 800);
        const uiW = env.gui.size.uiW;
        const hb = hud.parts.hotbar.widget;
        const slots = hud.parts.hotbar.entries.map((e) => e.slot);
        expect(slots).toHaveLength(17);
        // Columns: every slot of a column shares its x; the whole block hugs the right margin.
        const xs = [...new Set(slots.map((sl) => sl.x))];
        expect(xs.length).toBeGreaterThan(1);
        expect(hb.x + hb.w).toBeCloseTo(uiW - 8, 0);
        for (const sl of slots) expect(hb.y + sl.y + sl.h).toBeLessThanOrEqual(hb.y + hb.h + 0.01);
        // Slots are 48 UI px, and the block ends above the chat bar at the bottom.
        expect(slots[0].w).toBeGreaterThanOrEqual(48 - 0.01);
        expect(hb.y + hb.h).toBeLessThan(env.gui.size.uiH - 8 - 40);
    });

    it('a landscape phone keeps the column at the right edge (the stick and the chat corner take the rest)', () => {
        const hud = hudAt(812, 375);
        const hb = hud.parts.hotbar.widget;
        expect(hb.dir).toBe('column');
        expect(hb.x + hb.w).toBeCloseTo(env.gui.size.uiW - 8, 0);
        expect(new Set(hud.parts.hotbar.entries.map((e) => e.slot.x)).size).toBeGreaterThan(0);
    });

    it('a PC is one row at the bottom (a few skills fit one row, more wrap)', () => {
        const hud = hudAt(1280, 720, false, 8);
        expect(hud.parts.hotbar.widget.dir).toBe('row');
        expect(rows(hud)).toHaveLength(1);
        const many = hudAt(390, 844, false, 17);
        expect(rows(many).length).toBeGreaterThan(1);
    });

    it('keeps the hotbar inside the Telegram safe area', () => {
        env.dispose();
        env = makeHudEnv({ w: 384, h: 800, scale: guiScaleFor(384, 800), tgSafe: { left: 0, top: 0, right: 0, bottom: 30 } });
        env.state.hotbar.setCatalog(skills(17));
        const hud = createHudGui({ gui: env.gui, state: env.state, renderer: env.renderer, clock: env.clock });
        hud.setActive(true);
        env.frame();
        const hb = hud.parts.hotbar.widget;
        expect(hb.y + hb.h).toBeLessThanOrEqual(env.gui.size.uiH - 30 / env.gui.uiScale + 0.01);
    });
});
