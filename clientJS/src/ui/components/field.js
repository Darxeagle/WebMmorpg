import { h } from '../dom.js';

/**
 * A labelled text input (a real <input>: the soft keyboard and password managers just work).
 * Returns { el (the label + input wrapper), input, value(), setValue(), focus(), clear() }. `onSubmit(value)` fires on Enter.
 */
export function createField({ label = '', type = 'text', placeholder = '', maxLength, autocomplete = 'off', name, onSubmit } = {}) {
    const input = h('input', {
        class: 'field', type, placeholder, name, autocomplete, maxlength: maxLength,
        autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false',
        onKeydown: (e) => {
            if (e.key === 'Enter' && onSubmit) {
                e.preventDefault();
                onSubmit(input.value);
            }
        },
    });
    const el = h('label', null, label ? h('span', { class: 'field-label' }, label) : null, input);
    return {
        el,
        input,
        value: () => input.value,
        setValue: (v) => { input.value = v; },
        focus: () => input.focus(),
        clear: () => { input.value = ''; },
    };
}
