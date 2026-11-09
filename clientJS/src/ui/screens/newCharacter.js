import { Emitter } from '../../core/emitter.js';
import { h, setText } from '../dom.js';
import { button } from '../components/button.js';
import { createField } from '../components/field.js';
import { createDialogLayer } from '../components/dialogLayer.js';
import { MIN_NAME_LENGTH, MAX_NAME_LENGTH } from '../../net/telegramEnv.js';

/**
 * The "New Character" dialog (port of screens/new_character_dialog.gd): one name field, Create / Cancel.
 * Events: 'create'(name). Methods: open(suggestedName), close(), setError(text), setBusy(bool), isOpen().
 */
export function createNewCharacterDialog() {
    const events = new Emitter();
    const name = createField({ label: 'Name', name: 'character', maxLength: MAX_NAME_LENGTH, placeholder: `${MIN_NAME_LENGTH}-${MAX_NAME_LENGTH} letters, digits, _`, onSubmit: () => emit() });
    const error = h('p', { class: 'error-line' });
    const create = button({ text: 'Create', variant: 'primary', onClick: () => emit() });
    const cancel = button({ text: 'Cancel', onClick: () => api.close() });
    const card = h('div', { class: 'panel card', role: 'dialog', 'aria-modal': 'true' },
        h('h1', null, 'New Character'), name.el, error, h('div', { class: 'row' }, cancel, create));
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
