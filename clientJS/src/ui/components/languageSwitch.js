import { h } from '../dom.js';
import { button } from './button.js';
import { languageOptions, switchLanguage } from '../../i18n/index.js';

/**
 * The language control of the DOM screens: one button per enabled language, each written in its own name (languages.js). The current one is
 * drawn lit and ticked (`.current`, `aria-pressed`) and does nothing; every other one is a plain button, and a press on it saves the choice and
 * restarts the page in that language (i18n/index.js `switchLanguage`). Empty while only one language is enabled.
 */
export function createLanguageSwitch() {
    const options = languageOptions();
    return h('div', { class: 'lang-switch', role: 'group' }, options.length < 2 ? null : options.map((o) => {
        const el = button({ text: o.name, class: o.current ? 'current' : '', onClick: o.current ? undefined : () => switchLanguage(o.code) });
        el.setAttribute('aria-pressed', o.current ? 'true' : 'false');
        return el;
    }));
}
