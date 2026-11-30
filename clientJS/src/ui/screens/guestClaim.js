import { Emitter } from '../../core/emitter.js';
import { h, setText } from '../dom.js';
import { button } from '../components/button.js';
import { createField } from '../components/field.js';
import { createDialogLayer } from '../components/dialogLayer.js';
import { t } from '../../i18n/index.js';

/**
 * The account-link dialog a guest opens from the HUD nag (port of hud/account_link_dialog.gd): log in or register, and the
 * app's guest-claim flow (AuthClient.guestClaimFields) decides what happens to the guest's characters.
 *
 * Events: 'login'(email, password), 'register'(email, password), 'opened', 'closed' (the app pauses the running world while the dialog is up: it is DOM). Methods: open(), close(), setError(text), setBusy(bool), isOpen().
 */
export function createGuestClaimDialog() {
    const events = new Emitter();
    const password = createField({ label: t('common.password'), type: 'password', name: 'password', autocomplete: 'current-password', onSubmit: () => emit('login') });
    const email = createField({ label: t('common.email'), type: 'email', name: 'email', autocomplete: 'username', onSubmit: () => password.focus() });
    const error = h('p', { class: 'error-line' });
    const btnLogin = button({ text: t('common.log_in'), variant: 'primary', onClick: () => emit('login') });
    const btnRegister = button({ text: t('common.register'), onClick: () => emit('register') });
    const btnClose = button({ text: t('common.close'), onClick: () => api.close() });
    const card = h('div', { class: 'panel card', role: 'dialog', 'aria-modal': 'true' },
        h('h1', null, t('claim.title')),
        h('p', { class: 'subtitle' }, t('claim.subtitle')),
        email.el, password.el, error, h('div', { class: 'row' }, btnLogin, btnRegister), h('div', { class: 'stack' }, btnClose));
    const el = createDialogLayer(card, () => api.close());

    function emit(kind) {
        events.emit(kind, email.value().trim(), password.value());
    }

    const api = {
        el,
        events,
        isOpen: () => !el.classList.contains('hidden'),
        open() {
            setText(error, '');
            const was = api.isOpen();
            el.classList.remove('hidden');
            if (!was) events.emit('opened');
            email.focus();
        },
        close() {
            const was = api.isOpen();
            el.classList.add('hidden');
            if (was) events.emit('closed');
        },
        setError(text) { setText(error, text); },
        setBusy(busy) {
            btnLogin.disabled = Boolean(busy);
            btnRegister.disabled = Boolean(busy);
        },
    };
    return api;
}
