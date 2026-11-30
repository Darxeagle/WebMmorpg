// The Settings window (port of ui/windows/settings.js, Godot settings_modal.gd + skill_check_row.gd): the control scheme (Mouse / Joystick) and the
// list of skills Auto-battle may cast. It only reads and writes state.controls (which persists itself through its injected storage); nothing
// here talks to the server. Logout / Switch Character live in the top bar's menu, as in Godot.
//
// The skill list is one check row per REAL manual hotbar skill (hotbar.manualSkills(): not the auto-attack swings of class Combat, not the
// Monster skills), rebuilt when the catalog changes; the marks and the lit scheme button follow the model IN PLACE, so the row being ticked is not
// torn down under the finger.

import { Flow } from '../core/widget.js';
import { Panel } from '../render/panel.js';
import { Label } from '../render/label.js';
import { tapSize } from '../core/theme.js';
import { skillMetaText } from '../../logic/skillUiMath.js';
import { SCHEME_MOUSE, SCHEME_JOYSTICK } from '../../model/controlSettings.js';
import { column, caption, note, hint, rule, TEXT, actionButton, ToggleStrip } from './parts.js';
import { t, languageOptions, switchLanguage } from '../../i18n/index.js';

/** The catalog entries the player may mark: the hotbar model's usable skills (learned manual ones; every manual one on an older server). */
export function listedSkills(hotbar) {
    return hotbar.usableSkills();
}

const BOX = 24;
const PAD = 10;

/** One tickable row: a box (with a check mark when on), the skill's name and its details underneath. A tap anywhere on the row toggles it. */
class CheckRow extends Panel {
    constructor(w, tap, skill, checked, onToggle) {
        super({ style: 'cell', w, h: tap, interactive: true });
        this.templateId = Number(skill.templateId);
        this._onToggle = onToggle;
        this.box = new Panel({ style: checked ? 'fieldFocus' : 'field', w: BOX, h: BOX });
        this.mark = new Label({ text: '✓', style: TEXT.check, visible: checked });
        this.box.add(this.mark);
        this.mark.setPos(Math.round((BOX - this.mark.w) / 2), Math.round((BOX - this.mark.h) / 2));
        const textX = PAD + BOX + 12;
        const name = new Label({ text: String(skill.name ?? ''), style: TEXT.strong, maxW: w - textX - PAD });
        const metaText = skillMetaText(skill);
        const meta = metaText ? new Label({ text: metaText, style: TEXT.hint, maxW: w - textX - PAD }) : null;
        const textH = name.h + (meta ? meta.h : 0);
        const h = Math.max(tap, textH + 10);
        this.box.setPos(PAD, Math.round((h - BOX) / 2));
        name.setPos(textX, Math.round((h - textH) / 2));
        this.add(this.box, name);
        if (meta) {
            meta.setPos(textX, name.y + name.h);
            this.add(meta);
        }
        this.setSize(w, h);
        this._checked = checked;
    }

    setChecked(on) {
        on = Boolean(on);
        if (on === this._checked) return;
        this._checked = on;
        this.box.setStyle(on ? 'fieldFocus' : 'field');
        this.mark.visible = on;
    }

    onTap(e) {
        if (e.type === 'mouse' && e.button !== 0) return;
        this._onToggle(this.templateId);
    }
}

export function createSettingsWindow({ gui, state, manager }) {
    const controls = state.controls;
    const hotbar = state.hotbar;
    const offs = [];
    let schemeBtns = null; // { mouse, joystick }
    let rows = [];
    let hintsRow = null; // the "Show hints" tick (a CheckRow that is not a skill row)

    const win = manager.createWindow({
        id: 'settings',
        title: t('window.settings.title'),
        build: (w, innerW) => build(innerW),
        onClose: () => { schemeBtns = null; rows = []; hintsRow = null; },
    });

    function choose(scheme) {
        controls.setScheme(scheme);
        syncScheme(); // pressing the lit button again must not leave it dark
    }

    function syncScheme() {
        if (!schemeBtns) return;
        schemeBtns.mouse.setLit(!controls.isJoystick());
        schemeBtns.joystick.setLit(controls.isJoystick());
    }

    function toggleSkill(id) {
        controls.setAutoSkill(id, !controls.isAutoSkill(id));
    }

    function syncMarks() {
        for (const r of rows) r.setChecked(controls.isAutoSkill(r.templateId));
    }

    function syncHints() {
        if (hintsRow) hintsRow.setChecked(state.hints.enabled);
    }

    function build(innerW) {
        const body = column(innerW, 10);
        const btnW = Math.floor((innerW - 8) / 2);
        const schemeRow = new Flow({ dir: 'row', gap: 8 });
        schemeBtns = {
            mouse: actionButton(t('window.settings.mouse'), { w: btnW, lit: !controls.isJoystick(), onTap: () => choose(SCHEME_MOUSE) }),
            joystick: actionButton(t('window.settings.joystick'), { w: btnW, lit: controls.isJoystick(), onTap: () => choose(SCHEME_JOYSTICK) }),
        };
        schemeRow.add(schemeBtns.mouse, schemeBtns.joystick);
        body.add(caption(t('window.settings.controls')), schemeRow, hint(t('window.settings.scheme_hint'), innerW), rule(innerW), caption(t('window.settings.autobattle_skills')), hint(t('window.settings.skills_hint'), innerW));
        const list = column(innerW, 6);
        rows = [];
        const skills = listedSkills(hotbar);
        if (skills.length === 0) list.add(note(t('window.settings.no_skills')));
        const tap = Math.round(tapSize());
        for (const skill of skills) {
            const row = new CheckRow(innerW, tap, skill, controls.isAutoSkill(Number(skill.templateId)), toggleSkill);
            rows.push(row);
            list.add(row);
        }
        body.add(list);
        // Hints: the character's switch (device-local, see model/hintStore.js) and a reset that lets every hint show once more.
        const tapH = Math.round(tapSize());
        hintsRow = new CheckRow(innerW, tapH, { name: t('window.settings.show_hints') }, state.hints.enabled, () => state.hints.setEnabled(!state.hints.enabled));
        hintsRow.templateId = undefined; // not a skill: the skill-row queries must not see it
        body.add(rule(innerW), caption(t('window.settings.hints_caption')), hint(t('window.settings.hints_note'), innerW), hintsRow, actionButton(t('window.settings.reset_hints'), { w: innerW, onTap: () => state.hints.resetSeen() }));
        // The language: one button per enabled language, each in its own name; a press restarts the page in it (i18n/index.js switchLanguage).
        const languages = languageOptions();
        if (languages.length > 1) {
            body.add(rule(innerW), caption(t('window.settings.language')), new ToggleStrip({
                w: innerW,
                labels: languages.map((l) => (l.current ? `✓ ${l.name}` : l.name)), // the lit, ticked one is the language in use; the others are plain buttons
                selected: languages.findIndex((l) => l.current), // -1 (none lit) for the pseudo-language, which is not in the list
                onChoose: (index) => switchLanguage(languages[index].code),
            }));
        }
        return body;
    }

    offs.push(state.hints.on('enabled_changed', syncHints));
    offs.push(controls.on('scheme_changed', syncScheme));
    offs.push(controls.on('auto_skills_changed', syncMarks));
    offs.push(hotbar.on('changed', () => win.rebuild()));

    return { win, skillIds: () => rows.map((r) => r.templateId), dispose: () => offs.forEach((off) => off()) };
}
