import { h } from '../dom.js';
import { button } from './button.js';
import { createDialogLayer } from './dialogLayer.js';
import { t } from '../../i18n/index.js';

/**
 * A yes/no dialog on a scrim (Godot's ConfirmDialog). `ask(message, okText)` resolves true (OK) or false (Cancel / scrim /
 * Escape). Mount `el` once in the layer it should cover; asking again while open answers the old question with false.
 */
export function createConfirmDialog({ doc = globalThis.document } = {}) {
    const message = h('p', { class: 'message' });
    const ok = button({ text: t('common.ok'), variant: 'primary' });
    const cancel = button({ text: t('common.cancel') });
    const card = h('div', { class: 'panel card', role: 'dialog', 'aria-modal': 'true' }, message, h('div', { class: 'row' }, cancel, ok));
    let resolve = null;

    function onKey(e) {
        if (e.key === 'Escape') finish(false);
    }
    function finish(answer) {
        if (!resolve) return;
        const r = resolve;
        resolve = null;
        el.classList.add('hidden');
        doc.removeEventListener('keydown', onKey);
        r(answer);
    }
    const el = createDialogLayer(card, () => finish(false));
    ok.addEventListener('click', () => finish(true));
    cancel.addEventListener('click', () => finish(false));

    return {
        el,
        isOpen: () => resolve !== null,
        ask(text, okText = t('common.ok')) {
            finish(false);
            message.textContent = text;
            ok.textContent = okText;
            el.classList.remove('hidden');
            doc.addEventListener('keydown', onKey);
            ok.focus();
            return new Promise((r) => { resolve = r; });
        },
        close: () => finish(false),
    };
}
