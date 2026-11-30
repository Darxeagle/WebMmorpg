import { Emitter } from '../../core/emitter.js';
import { h, setText } from '../dom.js';
import { button } from '../components/button.js';
import { createField } from '../components/field.js';
import { createDialogLayer } from '../components/dialogLayer.js';
import { MIN_NAME_LENGTH, MAX_NAME_LENGTH } from '../../net/telegramEnv.js';
import { t } from '../../i18n/index.js';

/**
 * The "New Character" dialog (port of screens/new_character_dialog.gd): one name field, Create / Cancel.
 * Events: 'create'(name). Methods: open(suggestedName), close(), setError(text), setBusy(bool), isOpen().
 */
export function createNewCharacterDialog() {
    const events = new Emitter();
    const name = createField({ label: t('create.name'), name: 'character', maxLength: MAX_NAME_LENGTH, placeholder: t('create.name_hint', { min: MIN_NAME_LENGTH, max: MAX_NAME_LENGTH }), onSubmit: () => emit() });
    const error = h('p', { class: 'error-line' });
    const create = button({ text: t('common.create'), variant: 'primary', onClick: () => emit() });
    const cancel = button({ text: t('common.cancel'), onClick: () => api.close() });
    const card = h('div', { class: 'panel card', role: 'dialog', 'aria-modal': 'true' },
        h('h1', null, t('create.title')), name.el, error, h('div', { class: 'row' }, cancel, create));
    const el = createDialogLayer(card, () => api.close());

    function emit() {
        events.emit('create', name.value().trim());
    }

    const api = {
        el,
        events,
        isOpen: () => !el.classList.contains('hidden'),
        open(suggested = '') {
            name.setValue(suggested);
            setText(error, '');
            el.classList.remove('hidden');
            name.focus();
        },
        close() { el.classList.add('hidden'); },
        setError(text) { setText(error, text); },
        setBusy(busy) { create.disabled = Boolean(busy); },
    };
    return api;
}
