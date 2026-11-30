// A yes/no dialog on top of whatever is open (port of ui/components/confirmDialog.js, Godot's ConfirmDialog), as a gui.modal entry.
//
//   const confirm = createConfirm({ gui, scrap });
//   const yes = await confirm.ask('Abandon quest "X"? Progress will be lost.', 'Abandon');   // true = OK, false = Cancel / scrim / Escape
//   confirm.isOpen()   confirm.close()   (answers false)
// Asking again while open answers the old question with false. The modal stack gives the Escape rule of the DOM manager for free: Escape closes
// only the TOP modal, so while this prompt is up the window under it stays.

import { Panel } from '../render/panel.js';
import { Button } from '../render/button.js';
import { tapSize } from '../core/theme.js';
import { PAD_X, MARGIN } from './frame.js';
import { text } from './parts.js';
import { t } from '../../i18n/index.js';

const WIDTH = 360;
const GAP = 10;

export function createConfirm({ gui, scrap }) {
    let panel = null;
    let resolve = null;

    function finish(answer) {
        if (!resolve) return;
        const r = resolve;
        resolve = null;
        const p = panel;
        panel = null;
        if (p) {
            gui.modal.close(p);
            scrap(p);
        }
        r(answer);
    }

    return {
        isOpen: () => resolve !== null,
        get panel() { return panel; },

        ask(message, okText = t('common.ok')) {
            finish(false);
            const w = Math.max(220, Math.min(WIDTH, gui.safeRect.w - MARGIN * 2));
            const innerW = w - PAD_X * 2;
            const msg = text(message, innerW);
            const btnW = Math.floor((innerW - GAP) / 2);
            const tap = Math.round(tapSize());
            const y = 16 + msg.h + 16;
            const cancel = new Button({ text: t('common.cancel'), x: PAD_X, y, w: btnW, h: tap, onTap: () => finish(false) });
            const ok = new Button({ text: okText, kind: 'primary', x: PAD_X + btnW + GAP, y, w: btnW, h: tap, onTap: () => finish(true) });
            msg.setPos(PAD_X, 16);
            const p = new Panel({ style: 'window', w, h: y + tap + 16, blocks: true });
            p.add(msg, cancel, ok);
            panel = p;
            gui.modal.open(p, {
                onClose: () => { if (panel === p) { panel = null; scrap(p); const r = resolve; resolve = null; if (r) r(false); } },
            });
            return new Promise((r) => { resolve = r; });
        },

        close: () => finish(false),
    };
}
