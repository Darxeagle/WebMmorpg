// A small JavaScript tokenizer that finds the string literals of a source file with their line numbers, skipping comments and regular
// expressions. Used by the i18n check: it finds the ids passed to t() / tn() / tid() (a regex over the raw text would also match comments and
// strings that merely look like a call) and lists the literals that look like player-visible text.
//
//   scanStrings(source) -> [{ line, kind: 'string' | 'template', value, before }]
//     `value`   the text of a plain string (escapes resolved); for a template the static text with each `${...}` replaced by "{}"
//     `before`  the code of the current statement up to the literal, comments and string contents blanked (cut to ~100 chars): the context a
//               rule looks at ("setText(", "text:", ...)
//   callsOf(source, names) -> [{ line, name, arg: string | null, dynamic: boolean }]
//     the calls `name(...)`: `arg` is the first argument when it is one plain string literal, else `dynamic` is true

const REGEX_PRECEDERS = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);
const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'of', 'in', 'void', 'delete', 'throw', 'new', 'else', 'yield', 'await']);

function unescape(body) {
    return body.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (m, c) => {
        if (c[0] === 'u' && c.length > 1) return String.fromCodePoint(parseInt(c.length > 5 ? c.slice(2, -1) : c.slice(1), 16));
        if (c[0] === 'x' && c.length > 1) return String.fromCharCode(parseInt(c.slice(1), 16));
        switch (c) {
            case 'n': return '\n';
            case 't': return '\t';
            case 'r': return '\r';
            case 'b': return '\b';
            case 'f': return '\f';
            case 'v': return '\v';
            case '0': return '\0';
            case '\n': return '';
            default: return c;
        }
    });
}

/** Walks the source once: the literals (with offsets) and a copy where comments, regex bodies and string contents are blanked (newlines kept). */
function tokenize(src) {
    const n = src.length;
    const masked = src.split('');
    const literals = [];
    let i = 0;
    let lastSig = '';

    const blank = (from, to) => { for (let k = from; k < to && k < n; k++) if (masked[k] !== '\n') masked[k] = ' '; };
    const skipQuoted = (at) => {
        const q = src[at];
        let k = at + 1;
        while (k < n && src[k] !== q && src[k] !== '\n') k += src[k] === '\\' ? 2 : 1;
        return k + 1;
    };
    const skipTemplate = (at) => {
        let k = at + 1;
        while (k < n) {
            const c = src[k];
            if (c === '\\') { k += 2; continue; }
            if (c === '`') return k + 1;
            if (c === '$' && src[k + 1] === '{') {
                let depth = 1;
                k += 2;
                while (k < n && depth > 0) {
                    const d = src[k];
                    if (d === '{') depth++;
                    else if (d === '}') depth--;
                    else if (d === '`') { k = skipTemplate(k); continue; }
                    else if (d === '\'' || d === '"') { k = skipQuoted(k); continue; }
                    k++;
                }
                continue;
            }
            k++;
        }
        return k;
    };
    /** The static text of a template body: every `${...}` becomes "{}". */
    const templateText = (body) => {
        let out = '';
        let k = 0;
        while (k < body.length) {
            if (body[k] === '\\') { out += body.slice(k, k + 2); k += 2; continue; }
            if (body[k] === '$' && body[k + 1] === '{') {
                let depth = 1;
                k += 2;
                while (k < body.length && depth > 0) {
                    const d = body[k];
                    if (d === '{') depth++;
                    else if (d === '}') depth--;
                    k++;
                }
                out += '{}';
                continue;
            }
            out += body[k++];
        }
        return unescape(out);
    };

    while (i < n) {
        const c = src[i];
        if (c === ' ' || c === '\t' || c === '\r' || c === '\n') { i++; continue; }
        if (c === '/' && src[i + 1] === '/') { const e = src.indexOf('\n', i); const end = e < 0 ? n : e; blank(i, end); i = end; continue; }
        if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); const end = e < 0 ? n : e + 2; blank(i, end); i = end; continue; }
        if (c === '\'' || c === '"') {
            const end = skipQuoted(i);
            literals.push({ start: i, end, kind: 'string', value: unescape(src.slice(i + 1, end - 1)) });
            blank(i + 1, end - 1);
            i = end;
            lastSig = '"';
            continue;
        }
        if (c === '`') {
            const end = skipTemplate(i);
            literals.push({ start: i, end, kind: 'template', value: templateText(src.slice(i + 1, end - 1)), hasExpr: src.slice(i + 1, end - 1).includes('${') });
            blank(i + 1, end - 1);
            i = end;
            lastSig = '"';
            continue;
        }
        if (c === '/') {
            if (lastSig === '' || REGEX_PRECEDERS.has(lastSig) || REGEX_KEYWORDS.has(lastSig)) {
                let k = i + 1;
                let inClass = false;
                while (k < n && src[k] !== '\n') {
                    const d = src[k];
                    if (d === '\\') { k += 2; continue; }
                    if (d === '[') inClass = true;
                    else if (d === ']') inClass = false;
                    else if (d === '/' && !inClass) break;
                    k++;
                }
                blank(i + 1, k);
                i = k + 1;
                while (/[a-z]/.test(src[i] || '')) i++;
                lastSig = '"';
                continue;
            }
            lastSig = '/';
            i++;
            continue;
        }
        if (/[A-Za-z_$]/.test(c)) { let k = i + 1; while (k < n && /[\w$]/.test(src[k])) k++; lastSig = src.slice(i, k); i = k; continue; }
        if (/[0-9]/.test(c)) { let k = i + 1; while (k < n && /[\w.]/.test(src[k])) k++; lastSig = '0'; i = k; continue; }
        lastSig = c;
        i++;
    }
    return { masked: masked.join(''), literals };
}

function lineStarts(src) {
    const starts = [0];
    for (let k = 0; k < src.length; k++) if (src.charCodeAt(k) === 10) starts.push(k + 1);
    return starts;
}

function lineOf(starts, offset) {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= offset) lo = mid;
        else hi = mid - 1;
    }
    return lo + 1;
}

export function scanStrings(source) {
    const src = String(source);
    const { masked, literals } = tokenize(src);
    const starts = lineStarts(src);
    return literals.map((lit) => {
        // The statement so far: back to the last ';', '{' or '}' (blanked strings keep the keys readable: `text: '   '`).
        let from = Math.max(0, lit.start - 100);
        const stmt = Math.max(masked.lastIndexOf(';', lit.start), masked.lastIndexOf('{', lit.start), masked.lastIndexOf('}', lit.start));
        if (stmt >= from) from = stmt + 1;
        return { line: lineOf(starts, lit.start), kind: lit.kind, value: lit.value, before: masked.slice(from, lit.start).replace(/\s+/g, ' ').trim() };
    });
}

export function callsOf(source, names) {
    const src = String(source);
    const { masked, literals } = tokenize(src);
    const starts = lineStarts(src);
    const byStart = new Map(literals.map((l) => [l.start, l]));
    const wanted = new Set(names);
    const calls = [];
    // A lookbehind, not a consumed character: in `f(t('x'))` the "(" belongs to the match of `f(` and must still count as the start of `t(`.
    const re = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(\s*/g;
    let m;
    while ((m = re.exec(masked))) {
        const name = m[1];
        if (!wanted.has(name)) continue;
        const line = lineOf(starts, m.index);
        const lit = byStart.get(m.index + m[0].length);
        const plain = lit && (lit.kind === 'string' || (lit.kind === 'template' && !lit.hasExpr));
        const closes = plain && /^\s*[,)]/.test(masked.slice(lit.end, lit.end + 40));
        calls.push(plain && closes ? { line, name, arg: lit.value, dynamic: false } : { line, name, arg: null, dynamic: true });
    }
    return calls;
}
