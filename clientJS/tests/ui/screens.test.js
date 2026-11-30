// The DOM screens read every word through t(): in English they say what they always said, in the pseudo-language every word is in brackets
// (a word that is not was left in the code), and the language control lists the enabled languages.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useDocument } from '../../src/ui/dom.js';
import { createLoginScreen } from '../../src/ui/screens/login.js';
import { createCharacterSelectScreen } from '../../src/ui/screens/characterSelect.js';
import { createNewCharacterDialog } from '../../src/ui/screens/newCharacter.js';
import { createGuestClaimDialog } from '../../src/ui/screens/guestClaim.js';
import { createConnBanner } from '../../src/ui/connBanner.js';
import { createConfirmDialog } from '../../src/ui/components/confirmDialog.js';
import { createLanguageSwitch } from '../../src/ui/components/languageSwitch.js';
import { setLocale } from '../../src/i18n/index.js';
import { makeFakeDocument, findAll } from './fakeDom.js';
import { LOCALE_TABLES, useLanguage } from '../helpers/locale.js';

let doc;
beforeEach(() => {
    doc = makeFakeDocument();
    useDocument(doc);
});

/** Every piece of text a player can read under `root`: text nodes, button / label text, placeholders. */
function wordsOf(root) {
    const out = [];
    const walk = (n) => {
        if (n._text && n._text.trim() !== '') out.push(n._text.trim());
        if (n.attributes && n.attributes.placeholder) out.push(n.attributes.placeholder);
        for (const c of n.children || []) walk(c);
    };
    walk(root);
    return out;
}

describe('English is what the screens always said', () => {
    it('login', () => {
        expect(wordsOf(createLoginScreen().el)).toEqual(expect.arrayContaining([LOCALE_TABLES.en['login.game_title'], 'Log in to play', 'Email', 'Password', 'Log In', 'Register', 'Play as Guest']));
    });

    it('character select', () => {
        const words = wordsOf(createCharacterSelectScreen().el);
        expect(words).toEqual(expect.arrayContaining(['Choose your character', 'Enter World', 'Log Out']));
    });

    it('new character', () => {
        const words = wordsOf(createNewCharacterDialog().el);
        expect(words).toEqual(expect.arrayContaining(['New Character', 'Name', 'Create', 'Cancel']));
        expect(words.some((w) => /letters, digits, _/.test(w))).toBe(true);
    });

    it('guest claim', () => {
        const words = wordsOf(createGuestClaimDialog().el);
        expect(words).toEqual(expect.arrayContaining(['Save your progress', 'Log in or register to keep this character.', 'Email', 'Password', 'Log In', 'Register', 'Close']));
    });

    it('connection banner', () => {
        expect(wordsOf(createConnBanner().el)).toEqual(['Connection lost. Reconnecting...']);
    });

    it('confirm dialog buttons', () => {
        const dialog = createConfirmDialog({ doc });
        const words = wordsOf(dialog.el);
        expect(words).toEqual(expect.arrayContaining(['OK', 'Cancel']));
    });
});

describe('the pseudo-language shows a bracket round every word of every screen', () => {
    const screens = {
        login: () => createLoginScreen().el,
        characterSelect: () => createCharacterSelectScreen().el,
        newCharacter: () => createNewCharacterDialog().el,
        guestClaim: () => createGuestClaimDialog().el,
        connBanner: () => createConnBanner().el,
        confirmDialog: () => createConfirmDialog({ doc }).el,
    };
    for (const [name, make] of Object.entries(screens)) {
        it(name, () => {
            useLanguage('xx');
            const words = wordsOf(make()).filter((w) => /\p{L}{2}/u.test(w)); // a symbol such as "+" is not a word
            expect(words.length).toBeGreaterThan(0);
            for (const w of words) {
                // The language control writes each language in its own name; those are the only words that are not translated.
                if (['English', 'Русский'].includes(w)) continue;
                expect(/^\[[\s\S]*\]$/.test(w), `${name}: "${w}" is not in brackets`).toBe(true);
            }
        });
    }
});

describe('the language control', () => {
    const makeWin = () => {
        const store = new Map();
        return { store, localStorage: { getItem: () => null, setItem: (k, v) => store.set(k, v) }, location: { href: 'http://x.test/', reload: vi.fn(), replace: vi.fn() } };
    };

    it('lists the enabled languages, each in its own name: the current one is marked chosen, the other is a plain button', () => {
        useLanguage('en');
        const buttons = findAll(createLanguageSwitch(), (n) => n.tagName === 'BUTTON');
        expect(buttons.map((b) => b.textContent)).toEqual(['English', 'Русский']);
        expect(buttons.map((b) => b.attributes['aria-pressed'])).toEqual(['true', 'false']);
        expect(buttons.map((b) => b.classList.contains('current'))).toEqual([true, false]);
        expect(buttons.map((b) => 'disabled' in b.attributes)).toEqual([false, false]); // neither looks switched off
        expect(buttons.map((b) => b.classList.contains('link'))).toEqual([false, false]); // no underlined links: both are buttons
    });

    it('is on the login screen', () => {
        const buttons = findAll(createLoginScreen().el, (n) => n.tagName === 'BUTTON').map((b) => b.textContent);
        expect(buttons).toEqual(expect.arrayContaining(['English', 'Русский']));
    });

    it('pressing the chosen language does nothing', () => {
        const win = makeWin();
        setLocale({ lang: 'en', tables: LOCALE_TABLES, win });
        findAll(createLanguageSwitch(), (n) => n.tagName === 'BUTTON')[0].dispatch('click');
        expect(win.store.size).toBe(0);
        expect(win.location.reload).not.toHaveBeenCalled();
    });

    it('pressing a language saves it and restarts the page', () => {
        const win = makeWin();
        setLocale({ lang: 'en', tables: LOCALE_TABLES, win });
        const ru = findAll(createLanguageSwitch(), (n) => n.tagName === 'BUTTON')[1];
        ru.dispatch('click');
        expect(win.store.get('webrpg.lang')).toBe('ru');
        expect(win.location.reload).toHaveBeenCalledTimes(1);
    });
});
