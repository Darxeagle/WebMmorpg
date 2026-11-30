import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { listedSkills } from '../../../src/gui/windows/settings.js';
import { SCHEME_MOUSE, SCHEME_JOYSTICK } from '../../../src/model/controlSettings.js';
import { makeHarness, findAll, labelWith, labels, buttonWith, tap } from './harness.js';
import { Label } from '../../../src/gui/render/label.js';
import { TEXT } from '../../../src/gui/windows/parts.js';
import { useLanguage } from '../../helpers/locale.js';

let t;
beforeEach(() => { t = makeHarness(); });
afterEach(() => t.dispose());

const win = () => t.windows.windows.settings.win;
const panel = () => win().panel;
const open = () => t.hudEvents.emit('openWindow', 'settings');
const checkRows = () => findAll(panel(), (w) => w.templateId !== undefined && w.setChecked);

const CATALOG = [
    { templateId: 1, name: 'Fireball', class: 'Skill', manaCost: 20, cooldownMs: 3000 },
    { templateId: 2, name: 'Auto swing', class: 'Combat', manaCost: 0, cooldownMs: 1000 },
    { templateId: 3, name: 'Bite', class: 'Monster', manaCost: 0, cooldownMs: 2000 },
    { templateId: 4, name: 'Heal', class: 'Skill', manaCost: 15, cooldownMs: 0 },
];

describe('settings window', () => {
    it('lists only real manual hotbar skills (not Combat swings or Monster skills)', () => {
        t.state.hotbar.setCatalog(CATALOG);
        open();
        expect(checkRows().map((r) => r.templateId)).toEqual([1, 4]);
        expect(listedSkills(t.state.hotbar).map((s) => s.templateId)).toEqual([1, 4]);
        expect(t.windows.windows.settings.skillIds()).toEqual([1, 4]);
        expect(labels(panel())).toEqual(expect.arrayContaining(['Fireball', 'Heal']));
        expect(labels(panel())).not.toContain('Bite');
    });

    it('lists the learned skills only once the server sent a learned list, and follows a new skill', () => {
        t.state.hotbar.setCatalog(CATALOG.map((s) => ({ ...s, unlockLevel: s.templateId === 4 ? 3 : 0 })));
        open();
        t.state.hotbar.setLearned([1]);
        expect(checkRows().map((r) => r.templateId)).toEqual([1]); // Heal (level 3) is locked: not Auto-battle's to cast yet
        t.state.hotbar.noteLearned({ skillId: 4, name: 'Heal', source: 'level', level: 3 });
        expect(checkRows().map((r) => r.templateId)).toEqual([1, 4]);
    });

    it('shows details under each skill and a placeholder when there are none', () => {
        open();
        expect(labels(panel())).toContain('No skills yet');
        t.state.hotbar.setCatalog(CATALOG); // the open window follows the catalog
        expect(labels(panel())).toEqual(expect.arrayContaining(['20 mana · cooldown 3.0s', '15 mana']));
        expect(labels(panel())).not.toContain('No skills yet');
    });

    it('ticking a skill writes the model; marks loaded from storage show up in place', () => {
        t.state.hotbar.setCatalog(CATALOG);
        open();
        const rowsBefore = checkRows();
        tap(t, rowsBefore[0]);
        expect(t.state.controls.autoSkills).toEqual([1]);
        t.state.controls.setAutoSkills([4]);
        expect(checkRows().map((r) => r._checked)).toEqual([false, true]);
        expect(checkRows()[0]).toBe(rowsBefore[0]); // the same row widgets: nothing torn down under the finger
        tap(t, rowsBefore[1]); // untick
        expect(t.state.controls.autoSkills).toEqual([]);
        expect(checkRows().map((r) => r._checked)).toEqual([false, false]);
    });

    it('starts with the current marks and rebuilds the list when the catalog changes', () => {
        t.state.controls.setAutoSkills([4]);
        t.state.hotbar.setCatalog(CATALOG);
        open();
        expect(checkRows().map((r) => r._checked)).toEqual([false, true]);
        t.state.hotbar.setCatalog([CATALOG[0]]);
        expect(checkRows().map((r) => r.templateId)).toEqual([1]);
        t.state.hotbar.clear();
        expect(labels(panel())).toContain('No skills yet');
    });

    it('switches the control scheme and lights the active button', () => {
        open();
        const mouse = buttonWith(panel(), 'Mouse');
        const joystick = buttonWith(panel(), 'Joystick');
        expect(t.state.controls.scheme).toBe(SCHEME_MOUSE);
        expect(mouse.lit).toBe(true);
        expect(joystick.lit).toBe(false);
        tap(t, joystick);
        expect(t.state.controls.scheme).toBe(SCHEME_JOYSTICK);
        expect(joystick.lit).toBe(true);
        expect(mouse.lit).toBe(false);
        tap(t, joystick); // pressing the lit button again leaves it lit
        expect(joystick.lit).toBe(true);
        t.state.controls.setScheme(SCHEME_MOUSE); // changed elsewhere (stored preference)
        expect(mouse.lit).toBe(true);
        expect(joystick.lit).toBe(false);
    });

    it('every section header is in capitals, in every language (one rule, made by the code)', () => {
        for (const lang of ['en', 'ru', 'xx']) {
            t.dispose();
            useLanguage(lang);
            t = makeHarness();
            open();
            const headers = findAll(panel(), (w) => w instanceof Label && w.style === TEXT.caption).map((l) => l.text);
            expect(headers.length, lang).toBeGreaterThanOrEqual(4); // controls, auto-battle skills, hints, language
            for (const text of headers) expect(text, lang).toBe(text.toLocaleUpperCase(lang));
        }
    });

    it('the language strip shows the language in use as the lit, ticked button and the others as plain buttons', () => {
        open();
        const strip = findAll(panel(), (w) => w.buttons && w.selected !== undefined).pop();
        expect(strip.buttons.map((b) => b.label.text)).toEqual(['✓ English', 'Русский']);
        expect(strip.buttons.map((b) => b.lit)).toEqual([true, false]);
        expect(strip.buttons.every((b) => b.enabled)).toBe(true); // neither looks switched off
    });

    it('in the pseudo-language (not in the list) no language button is lit', () => {
        t.dispose();
        useLanguage('xx');
        t = makeHarness();
        open();
        const strip = findAll(panel(), (w) => w.buttons && w.selected !== undefined).pop();
        expect(strip.buttons.map((b) => b.lit)).toEqual([false, false]);
    });

    it('explains both sections', () => {
        open();
        expect(labelWith(panel(), 'CONTROLS')).toBeTruthy();
        expect(labelWith(panel(), 'AUTO-BATTLE SKILLS')).toBeTruthy();
    });

    it('keeps every check row a finger-sized target', () => {
        t.dispose();
        t = makeHarness({ w: 400, h: 600, scale: 0.5 });
        t.state.hotbar.setCatalog(CATALOG);
        open();
        for (const row of checkRows()) expect(row.h).toBeGreaterThanOrEqual(40);
    });

    it('has a Show hints tick and a Reset hints button that drive the hint store', () => {
        t.state.hints.bind(7);
        open();
        expect(labels(panel())).toEqual(expect.arrayContaining(['HINTS', 'Show hints', 'Reset hints']));
        const tick = findAll(panel(), (w) => w.setChecked && w.templateId === undefined)[0];
        expect(tick._checked).toBe(true);
        tap(t, tick);
        expect(t.state.hints.enabled).toBe(false);
        expect(tick._checked).toBe(false);
        t.state.hints.setEnabled(true); // the model moves: the open window follows
        expect(tick._checked).toBe(true);
        t.state.hints.markSeen('first_move');
        tap(t, buttonWith(panel(), 'Reset hints'));
        expect(t.state.hints.seenIds().length).toBe(0);
    });
});
