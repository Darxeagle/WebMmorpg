import { h } from '../dom.js';

/**
 * A themed button. variant: '' | 'primary' | 'danger' | 'link'. Extra `class` is appended. Returns the <button>.
 * `onClick` runs on click (windows); HUD buttons that must feel instant pass `onPointerdown` instead.
 */
export function button({ text = '', variant = '', class: extra = '', onClick, onPointerdown, title, disabled = false, type = 'button' } = {}) {
    const cls = ['btn', variant, extra].filter(Boolean).join(' ');
    return h('button', { class: cls, type, title, disabled: disabled || undefined, onClick, onPointerdown }, text);
}
