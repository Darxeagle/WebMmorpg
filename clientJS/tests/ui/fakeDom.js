// A tiny fake DOM for the view tests (the vitest environment is plain node: no jsdom is installed).
// Supports what ui/dom.js and the views use: createElement/createTextNode, appendChild/append/removeChild/remove,
// classList, style (+ setProperty), dataset, attributes, text content, listeners with dispatch(), contains(), getBoundingClientRect().

class FakeClassList {
    constructor(owner) { this.owner = owner; this.set = new Set(); }
    add(...n) { n.forEach((x) => this.set.add(x)); this.sync(); }
    remove(...n) { n.forEach((x) => this.set.delete(x)); this.sync(); }
    toggle(n, force) {
        const on = force === undefined ? !this.set.has(n) : Boolean(force);
        if (on) this.set.add(n); else this.set.delete(n);
        this.sync();
        return on;
    }
    contains(n) { return this.set.has(n); }
    sync() { this.owner._className = [...this.set].join(' '); }
}

export class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.children = [];
        this.parentNode = null;
        this.attributes = {};
        this.dataset = {};
        this.style = { setProperty(k, v) { this[k] = v; }, cssText: '' };
        this.listeners = {};
        this.classList = new FakeClassList(this);
        this._className = '';
        this._text = '';
        this.value = '';
        this.rect = { left: 0, top: 0, width: 0, height: 0 };
    }

    get className() { return this._className; }
    set className(v) { this.classList.set = new Set(String(v).split(/\s+/).filter(Boolean)); this._className = String(v); }
    get firstChild() { return this.children[0] ?? null; }
    get childNodes() { return this.children; }
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
    set textContent(v) { this.children = []; this._text = String(v); }
    appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; }
    append(...cs) { cs.forEach((c) => this.appendChild(c)); }
    removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; return c; }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    setAttribute(k, v) { this.attributes[k] = String(v); }
    removeAttribute(k) { delete this.attributes[k]; }
    getAttribute(k) { return this.attributes[k] ?? null; }
    contains(n) { return n === this || this.children.some((c) => c.contains && c.contains(n)); }
    addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
    removeEventListener(t, fn) { this.listeners[t] = (this.listeners[t] || []).filter((f) => f !== fn); }
    dispatch(t, e = {}) {
        const ev = { target: this, type: t, preventDefault() { this.prevented = true; }, stopPropagation() {}, ...e };
        for (const fn of (this.listeners[t] || []).slice()) fn(ev);
        return ev;
    }
    getBoundingClientRect() { return this.rect; }
    focus() { this.focused = true; }
    blur() { this.focused = false; }
}

export class FakeText extends FakeNode {
    constructor(text) { super('#text'); this._text = String(text); }
}

export function makeFakeDocument() {
    const doc = new FakeNode('#document');
    doc.createElement = (tag) => new FakeNode(tag);
    doc.createTextNode = (t) => new FakeText(t);
    doc.documentElement = new FakeNode('html');
    doc.body = new FakeNode('body');
    doc.activeElement = doc.body;
    return doc;
}

/** Depth-first search for the first node satisfying `pred`. */
export function find(node, pred) {
    if (pred(node)) return node;
    for (const c of node.children) {
        const r = find(c, pred);
        if (r) return r;
    }
    return null;
}

export function findAll(node, pred, out = []) {
    if (pred(node)) out.push(node);
    node.children.forEach((c) => findAll(c, pred, out));
    return out;
}

export const byClass = (cls) => (n) => n.classList && n.classList.contains(cls);
