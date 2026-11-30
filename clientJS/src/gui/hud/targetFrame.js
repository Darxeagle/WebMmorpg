// The selected target (player or NPC): name, level, (i) flavour icon, HP bar, MP bar (the local player only: mana is owner-only on the wire) and
// that actor's compact buff row. Hidden with no target. Port of ui/hud/targetFrame.js: re-renders on a selection change and whenever the
// entity's own stats change.
//   const target = createTargetFrame({ state, clock });     mount target.widget;   target.dispose()

import { Label } from '../render/label.js';
import { Bar } from '../render/bar.js';
import { Panel } from '../render/panel.js';
import { texts, textStyle, palette, metrics } from '../core/theme.js';
import { createBinds } from './binds.js';
import { FramePanel, HeadRow } from './framePanel.js';
import { createBuffRow } from './buffRow.js';
import { BAR_HEIGHT } from './playerStatus.js';
import { t } from '../../i18n/index.js';

export const TARGET_WIDTH = 190;
const ICON_SIZE = 20;
const LEVEL_STYLE = textStyle({ size: metrics.fsSm, color: palette.goldHot });
const INFO_STYLE = textStyle({ size: metrics.fsSm, color: palette.gold });
const INFO_PANEL = { fill: palette.btn, fillAlpha: 1, border: palette.border, borderWidth: 1, radius: ICON_SIZE / 2, shadow: null };

export function createTargetFrame({ state, clock }) {
    const binds = createBinds();
    const name = new Label({ text: '', style: texts.bodyStrong, maxW: 100, maxLines: 1 });
    const level = new Label({ text: '', style: LEVEL_STYLE });
    // The (i) icon: a round button whose tooltip is the entity's description (touch: tap toggles it; mouse: hover).
    const info = new Panel({ style: INFO_PANEL, w: ICON_SIZE, h: ICON_SIZE, interactive: true, hitPad: 8, name: 'TargetInfo', visible: false });
    const infoLabel = new Label({ text: 'i', style: INFO_STYLE });
    info.add(infoLabel);
    infoLabel.setPos(Math.round((ICON_SIZE - infoLabel.w) / 2), Math.round((ICON_SIZE - infoLabel.h) / 2));
    const head = new HeadRow({ left: name, right: [level, info], name: 'TargetHead' });
    const hp = new Bar({ kind: 'hp', colorByRatio: true, w: 100, h: BAR_HEIGHT });
    const mp = new Bar({ kind: 'mp', w: 100, h: BAR_HEIGHT, visible: false });
    const buffs = createBuffRow({ catalog: state.buffCatalog, clock, compact: true, maxW: TARGET_WIDTH - 14 });
    const panel = new FramePanel({ w: TARGET_WIDTH, name: 'TargetFrame' });
    panel.col.add(head, hp, mp, buffs.widget);
    panel.visible = false;
    let entity = null;
    let entityOff = null;
    let infoText = '';
    info.tooltip = () => (infoText ? { name: entity ? entity.name : '', lines: [infoText] } : null);

    function render() {
        if (!entity) {
            panel.visible = false;
            return;
        }
        panel.visible = true;
        name.setText(entity.name);
        level.setText(t('hud.target_level', { level: entity.level }));
        infoText = entity.description ? String(entity.description) : '';
        info.visible = infoText !== '';
        hp.setValue(entity.hp, entity.maxHp);
        const hasMp = entity.hasMana === true && entity.maxMp > 0;
        mp.visible = hasMp;
        if (hasMp) mp.setValue(entity.mp, entity.maxMp);
    }

    function onTargetChanged() {
        if (entityOff) entityOff();
        entityOff = null;
        const t = state.targeting;
        entity = t.hasTarget() && state.selfPlayer ? state.resolveEntity(t.targetId) : null;
        if (entity) {
            entityOff = entity.on('changed', render);
            buffs.setSource(state.world.buffsFor(t.targetId));
        } else {
            buffs.setSource(null);
        }
        render();
    }

    binds.on(state.targeting, 'target_changed', onTargetChanged);
    binds.on(state, 'reset_done', onTargetChanged);
    onTargetChanged();

    return {
        widget: panel, name, level, info, hp, mp, buffs, render,
        dispose() {
            binds.dispose();
            if (entityOff) entityOff();
            entityOff = null;
            buffs.dispose();
            panel.destroy();
        },
    };
}
