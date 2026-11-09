import { describe, it, expect, beforeEach } from 'vitest';
import { h, setText, setClass, setVar, setAttr, scope, useDocument, bind, clear } from '../../src/ui/dom.js';
import { Emitter } from '../../src/core/emitter.js';
import { makeFakeDocument } from './fakeDom.js';

beforeEach(() => useDocument(makeFakeDocument()));

describe('h', () => {
    it('builds elements with class, style, dataset, attributes, handlers and flattened children', () => {
        let clicked = 0;
        const el = h('div', { class: 'a b', style: { color: 'red', '--x': '3' }, dataset: { id: 7 }, title: 't', hidden: true, nope: false, onClick: () => clicked++ },
            'text', 5, null, [h('span'), [h('i')]]);
        expect(el.className).toBe('a b');
        expect(el.style.color).toBe('red');
        expect(el.style['--x']).toBe('3');
        expect(el.dataset.id).toBe('7');
        expect(el.attributes.title).toBe('t');
        expect(el.attributes.hidden).toBe('');
        expect('nope' in el.attributes).toBe(false);
        expect(el.children.map((c) => c.tagName)).toEqual(['#TEXT', '#TEXT', 'SPAN', 'I']);
        el.dispatch('click');
        expect(clicked).toBe(1);
    });

    it('maps onPointerdown to the pointerdown event and passes the element to ref', () => {
        let ref = null;
        let n = 0;
        const el = h('button', { onPointerdown: () => n++, ref: (e) => { ref = e; } });
        el.dispatch('pointerdown');
        expect(n).toBe(1);
        expect(ref).toBe(el);
    });
});

describe('write-if-changed helpers', () => {
    it('setText writes only when the text changes', () => {
        const el = h('div');
        expect(setText(el, 'a')).toBe(true);
        expect(setText(el, 'a')).toBe(false);
        expect(setText(el, 'b')).toBe(true);
        expect(el.textContent).toBe('b');
    });

    it('setClass / setVar / setAttr skip unchanged values', () => {
        const el = h('div');
        expect(setClass(el, 'on', true)).toBe(true);
        expect(setClass(el, 'on', true)).toBe(false);
        expect(el.classList.contains('on')).toBe(true);
        expect(setVar(el, '--k', 1)).toBe(true);
        expect(setVar(el, '--k', 1)).toBe(false);
        expect(setAttr(el, 'aria-x', 'y')).toBe(true);
        expect(setAttr(el, 'aria-x', 'y')).toBe(false);
        expect(setAttr(el, 'aria-x', null)).toBe(true);
        expect('aria-x' in el.attributes).toBe(false);
    });
});

describe('scope', () => {
    it('unsubscribes everything on dispose, once', () => {
        const model = new Emitter();
        let calls = 0;
        const s = scope();
        s.bind(model, 'changed', () => calls++);
        const target = h('div');
        s.listen(target, 'click', () => calls++);
        model.emit('changed');
        target.dispatch('click');
        expect(calls).toBe(2);
        s.dispose();
        s.dispose();
        model.emit('changed');
        target.dispatch('click');
        expect(calls).toBe(2);
    });

    it('bind returns the model disposer', () => {
        const model = new Emitter();
        let n = 0;
        const off = bind(model, 'x', () => n++);
        model.emit('x');
        off();
        model.emit('x');
        expect(n).toBe(1);
    });

    it('clear removes all children', () => {
        const el = h('div', null, h('a'), h('b'));
        clear(el);
        expect(el.children.length).toBe(0);
    });
});
