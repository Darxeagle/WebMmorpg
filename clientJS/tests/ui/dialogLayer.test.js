import { describe, it, expect, beforeEach } from 'vitest';
import { useDocument, h } from '../../src/ui/dom.js';
import { createDialogLayer } from '../../src/ui/components/dialogLayer.js';
import { createNewCharacterDialog } from '../../src/ui/screens/newCharacter.js';
import { createGuestClaimDialog } from '../../src/ui/screens/guestClaim.js';
import { MAX_NAME_LENGTH } from '../../src/net/telegramEnv.js';
import { makeFakeDocument, find } from './fakeDom.js';

beforeEach(() => useDocument(makeFakeDocument()));

describe('createDialogLayer', () => {
    it('starts hidden, and only a press on the scrim itself dismisses', () => {
        let dismissed = 0;
        const card = h('div', { class: 'card' });
        const el = createDialogLayer(card, () => dismissed++);
        expect(el.classList.contains('dialog-layer')).toBe(true);
        expect(el.classList.contains('hidden')).toBe(true);
        expect(el.children).toContain(card);
        el.dispatch('pointerdown', { target: card });
        expect(dismissed).toBe(0);
        el.dispatch('pointerdown', { target: el });
        expect(dismissed).toBe(1);
    });

    it('the lobby dialogs close by a press on the scrim', () => {
        const dialog = createNewCharacterDialog();
        dialog.open('Hero');
        expect(dialog.isOpen()).toBe(true);
        dialog.el.dispatch('pointerdown', { target: dialog.el });
        expect(dialog.isOpen()).toBe(false);
        const claim = createGuestClaimDialog();
        claim.open();
        claim.el.dispatch('pointerdown', { target: claim.el });
        expect(claim.isOpen()).toBe(false);
    });

    it('the name field takes its limit from the server rule in telegramEnv', () => {
        const dialog = createNewCharacterDialog();
        expect(find(dialog.el, (n) => n.tagName === 'INPUT').attributes.maxlength).toBe(String(MAX_NAME_LENGTH));
    });
});
