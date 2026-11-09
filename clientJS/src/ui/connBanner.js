import { h, setText } from './dom.js';

/**
 * The red "Connection lost. Reconnecting..." strip on top of everything (lobby and game alike). Owned by the app, so it
 * is not part of the HUD. Methods: show(text?), hide(), isShown().
 */
export function createConnBanner(defaultText = 'Connection lost. Reconnecting...') {
    const el = h('div', { class: 'conn-banner hidden', role: 'status' }, defaultText);
    return {
        el,
        show(text = defaultText) { setText(el, text); el.classList.remove('hidden'); },
        hide() { el.classList.add('hidden'); },
        isShown: () => !el.classList.contains('hidden'),
    };
}
