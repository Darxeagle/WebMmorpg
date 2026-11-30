import { Emitter } from '../../core/emitter.js';
import { h, setText } from '../dom.js';
import { button } from '../components/button.js';
import { createField } from '../components/field.js';
import { createLanguageSwitch } from '../components/languageSwitch.js';
import { t } from '../../i18n/index.js';

/**
 * Email / password login + register + "Play as Guest" (port of screens/login_screen.gd). A pure view: it emits what the
 * player asked for and the app talks to the server.
 *
 * Events (`screen.events`): 'login'(email, password), 'register'(email, password), 'guest'.
 * Methods: show(), hide(), openForm(), openStatus(text) (the "Telegram login..." line, no form), setError(text), setBusy(bool).
 */
export function createLoginScreen() {
    const events = new Emitter();
    const password = createField({ label: t('common.password'), type: 'password', name: 'password', autocomplete: 'current-password', onSubmit: () => emitLogin() });
    const email = createField({ label: t('common.email'), type: 'email', name: 'email', autocomplete: 'username', onSubmit: () => password.focus() });
    const error = h('p', { class: 'error-line' });
    const status = h('div', { class: 'status-line hidden' });
    const btnLogin = button({ text: t('common.log_in'), variant: 'primary', onClick: () => emitLogin() });
    const btnRegister = button({ text: t('common.register'), onClick: () => events.emit('register', email.value().trim(), password.value()) });
    const btnGuest = button({ text: t('login.guest'), onClick: () => events.emit('guest') });
    const form = h('div', { class: 'form' }, email.el, password.el,
        h('div', { class: 'row' }, btnLogin, btnRegister), h('div', { class: 'stack' }, btnGuest));
    const card = h('div', { class: 'panel card' }, h('h1', null, t('login.game_title')), h('p', { class: 'subtitle' }, t('login.subtitle')), form, status, error, createLanguageSwitch());
    const el = h('div', { class: 'screen hidden', 'data-screen': 'login' }, card);

    function emitLogin() {
        events.emit('login', email.value().trim(), password.value());
    }

    const api = {
        el,
        events,
        show() { el.classList.remove('hidden'); },
        hide() { el.classList.add('hidden'); },
        /** The full form (after a status line or an error). */
        openForm() {
            form.classList.remove('hidden');
            status.classList.add('hidden');
            setText(status, '');
            api.setError('');
            api.show();
            email.focus();
        },
        /** Only a status line, no form (the automatic Telegram login). */
        openStatus(text) {
            form.classList.add('hidden');
            status.classList.remove('hidden');
            setText(status, text);
            api.setError('');
            api.show();
        },
        setError(text) { setText(error, text); },
        setBusy(busy) {
            for (const b of [btnLogin, btnRegister, btnGuest]) b.disabled = Boolean(busy);
        },
    };
    return api;
}
