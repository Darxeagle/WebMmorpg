// The ~100-line DOM helper (D6): build elements, bind model events with disposers, write only what changed.
//
//   h('div', { class: 'a b', onClick: fn, style: { color: 'red' }, dataset: { id: 3 } }, 'text', childEl, [more...])
//   const s = scope(); s.bind(model, 'changed', render); ...; s.dispose();
//   setText(node, value) / setClass(el, 'on', cond) / setVar(el, '--x', v) / setHidden(el, bool): no-ops when unchanged.
//
// Props: `class`/`className`, `style` (string or object; keys with a dash or `--` go through setProperty), `dataset`,
// `ref` (called with the element), `onXxx` (event name = the rest lower-cased: onPointerdown -> 'pointerdown'),
// everything else is an attribute (true = empty attribute, false/null/undefined = absent). Children: strings and
// numbers become text nodes, null/false are skipped, arrays are flattened.

let doc = typeof document !== 'undefined' ? document : null;

/** Tests inject a fake document. */
export function useDocument(d) {
    doc = d;
}

export function getDocument() {
    return doc;
}

export function h(tag, props, ...children) {
    const el = doc.createElement(tag);
    if (props) {
        for (const key of Object.keys(props)) applyProp(el, key, props[key]);
    }
    append(el, children);
    return el;
}

function applyProp(el, key, value) {
    if (value === undefined || value === null || value === false) return;
    if (key === 'class' || key === 'className') {
        el.className = String(value);
    } else if (key === 'style') {
        if (typeof value === 'string') {
            el.setAttribute('style', value);
        } else {
            for (const k of Object.keys(value)) setStyle(el, k, value[k]);
        }
    } else if (key === 'dataset') {
        for (const k of Object.keys(value)) el.dataset[k] = String(value[k]);
    } else if (key === 'ref') {
        value(el);
    } else if (key.length > 2 && key.startsWith('on') && typeof value === 'function') {
        el.addEventListener(key.slice(2).toLowerCase(), value);
    } else {
        el.setAttribute(key, value === true ? '' : String(value));
    }
}

function setStyle(el, name, value) {
    if (name.includes('-')) el.style.setProperty(name, String(value));
    else el.style[name] = value;
}

function append(el, children) {
    for (const c of children) {
        if (c === null || c === undefined || c === false || c === true) continue;
        if (Array.isArray(c)) append(el, c);
        else if (typeof c === 'string' || typeof c === 'number') el.appendChild(doc.createTextNode(String(c)));
        else el.appendChild(c);
    }
}

/** Removes every child of `el`. */
export function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
}

/** Replaces the children of `el` (strings allowed, see h). */
export function setChildren(el, ...children) {
    clear(el);
    append(el, children);
}

/** el.textContent = value, but only when the text differs from what this helper wrote last. */
export function setText(el, value) {
    const text = String(value ?? '');
    if (el.__text === text) return false;
    el.__text = text;
    el.textContent = text;
    return true;
}

export function setClass(el, name, on) {
    const flag = Boolean(on);
    const cache = el.__cls || (el.__cls = Object.create(null));
    if (cache[name] === flag) return false;
    cache[name] = flag;
    if (el.classList) el.classList.toggle(name, flag);
    return true;
}

/** A style property or custom property (`--x`), written only when it changed. */
export function setVar(el, name, value) {
    const text = String(value);
    const cache = el.__vars || (el.__vars = Object.create(null));
    if (cache[name] === text) return false;
    cache[name] = text;
    setStyle(el, name, text);
    return true;
}

export function setHidden(el, hidden) {
    return setClass(el, 'hidden', hidden);
}

export function setAttr(el, name, value) {
    const cache = el.__attrs || (el.__attrs = Object.create(null));
    const text = value === null || value === undefined || value === false ? null : value === true ? '' : String(value);
    if (cache[name] === text) return false;
    cache[name] = text;
    if (text === null) el.removeAttribute(name);
    else el.setAttribute(name, text);
    return true;
}

/** model.on(event, fn) that returns its disposer (Emitter.on already does; this also accepts DOM event targets). */
export function bind(model, event, fn) {
    if (typeof model.on === 'function') return model.on(event, fn);
    model.addEventListener(event, fn);
    return () => model.removeEventListener(event, fn);
}

/** A bag of disposers: everything a view subscribes to goes through it, dispose() undoes all (idempotent). */
export function scope() {
    let disposers = [];
    return {
        bind(model, event, fn) {
            const off = bind(model, event, fn);
            disposers.push(off);
            return off;
        },
        /** DOM listener on any EventTarget, removed with the scope. */
        listen(target, event, fn, opts) {
            target.addEventListener(event, fn, opts);
            disposers.push(() => target.removeEventListener(event, fn, opts));
        },
        add(fn) {
            disposers.push(fn);
        },
        dispose() {
            const list = disposers;
            disposers = [];
            for (const off of list.reverse()) off();
        },
    };
}
