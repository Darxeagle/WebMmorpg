import { h } from '../dom.js';

/**
 * The scaffold every modal dialog shares: a full-size `.dialog-layer` (scrim) that starts hidden and holds the dialog `card`.
 * A press on the scrim itself (not on the card) calls `onDismiss`. Showing and hiding is the dialog's job (the `hidden` class).
 */
export function createDialogLayer(card, onDismiss) {
    const el = h('div', { class: 'dialog-layer hidden' }, card);
    el.addEventListener('pointerdown', (e) => { if (e.target === el) onDismiss(); });
    return el;
}
