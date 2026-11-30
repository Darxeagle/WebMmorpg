import { Emitter } from '../../core/emitter.js';
import { h, setText, clear } from '../dom.js';
import { button } from '../components/button.js';
import { createNewCharacterDialog } from './newCharacter.js';
import { num } from '../../logic/fmt.js';
import { intId as wireId } from '../../model/read.js';
import { t } from '../../i18n/index.js';

export const MAX_SLOTS = 7;

/**
 * Character lobby (port of screens/character_select_screen.gd): up to 7 cards plus a dashed "+ Create" card, Enter World /
 * Log Out and the New Character dialog. A pure view.
 *
 * Events: 'enter'(characterId), 'create'(name), 'logout'.
 * Methods: show(), hide(), setCharacters(list), setError(text), setGuestMode(bool) (hides Log Out), openCreate(suggestedName),
 * closeCreate(), setCreateError(text), setCreateBusy(bool), selectedId().
 */
export function createCharacterSelectScreen() {
    const events = new Emitter();
    const dialog = createNewCharacterDialog();
    dialog.events.on('create', (name) => events.emit('create', name));
    const slots = h('div', { class: 'char-slots' });
    const error = h('p', { class: 'error-line' });
    const btnEnter = button({ text: t('lobby.enter_world'), variant: 'primary', disabled: true, onClick: () => { if (selected !== null) events.emit('enter', selected); } });
    const btnLogout = button({ text: t('common.log_out'), onClick: () => events.emit('logout') });
    const card = h('div', { class: 'panel card wide' }, h('h1', null, t('lobby.title')), slots, error,
        h('div', { class: 'row' }, btnLogout, btnEnter));
    const el = h('div', { class: 'screen hidden', 'data-screen': 'characters' }, card, dialog.el);
    let characters = [];
    let selected = null;

    function render() {
        clear(slots);
        for (const c of characters) {
            const id = wireId(c.id ?? 0);
            const slot = h('button', {
                type: 'button', class: id === selected ? 'char-slot selected' : 'char-slot', 'data-id': id,
                onClick: () => { selected = id; render(); },
            },
            h('div', { class: 'avatar' }, String(c.name ?? '?').slice(0, 1).toUpperCase()),
            h('div', { class: 'c-name' }, String(c.name ?? '')),
            h('div', { class: 'c-level' }, t('lobby.level', { level: num(c.level ?? 1) })));
            slots.appendChild(slot);
        }
        if (characters.length < MAX_SLOTS) {
            slots.appendChild(h('button', { type: 'button', class: 'char-slot empty', onClick: () => api.openCreate() },
                h('div', { class: 'plus' }, '+'), h('div', { class: 'c-level' }, t('lobby.create_slot'))));
        }
        btnEnter.disabled = selected === null;
    }

    const api = {
        el,
        events,
        show() { el.classList.remove('hidden'); },
        hide() { el.classList.add('hidden'); dialog.close(); },
        setCharacters(list) {
            characters = Array.isArray(list) ? list : [];
            selected = null;
            render();
        },
        selectedId: () => selected,
        setError(text) { setText(error, text); },
        setGuestMode(isGuest) { btnLogout.classList.toggle('hidden', Boolean(isGuest)); },
        openCreate(suggested = '') { dialog.open(suggested); },
        closeCreate() { dialog.close(); },
        setCreateError(text) { dialog.setError(text); },
        setCreateBusy(busy) { dialog.setBusy(busy); },
        isCreateOpen: () => dialog.isOpen(),
    };
    render();
    return api;
}
