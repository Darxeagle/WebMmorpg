// The pure text helpers of the localization system, shared by the runtime (i18n/index.js) and the Node tools (tools/i18n): placeholders,
// plural categories, the QA pseudo-language. No DOM, no state.

/** The plural categories a table may carry, in the order they are listed. */
export const PLURAL_CATEGORIES = Object.freeze(['zero', 'one', 'two', 'few', 'many', 'other']);

const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** The `{name}` placeholders of a text, sorted, without duplicates. */
export function placeholdersOf(text) {
    const found = new Set();
    for (const m of String(text ?? '').matchAll(PLACEHOLDER)) found.add(m[1]);
    return [...found].sort();
}

/** Replaces every `{name}` with `params.name`; a placeholder with no value stays as it is (a visible bug rather than an empty hole). */
export function interpolate(text, params) {
    if (!params) return text;
    return text.replace(PLACEHOLDER, (whole, name) => (Object.prototype.hasOwnProperty.call(params, name) && params[name] !== undefined && params[name] !== null ? String(params[name]) : whole));
}

/** The language whose plural rules a language uses (the pseudo-language reads like English). */
export function ruleLocale(lang) {
    return lang === 'xx' ? 'en' : lang;
}

const rulesCache = new Map();

/** The `Intl.PluralRules` of a language (cached). */
export function pluralRules(lang) {
    const key = ruleLocale(lang);
    let rules = rulesCache.get(key);
    if (!rules) {
        try { rules = new Intl.PluralRules(key); } catch { rules = new Intl.PluralRules('en'); }
        rulesCache.set(key, rules);
    }
    return rules;
}

/** The plural category of `count` in `lang` ("one" | "few" | "many" | "other" ...). A count that is not a finite number is "other". */
export function pluralCategory(lang, count) {
    const n = Number(count);
    return Number.isFinite(n) ? pluralRules(lang).select(n) : 'other';
}

/** The categories a language needs forms for, in PLURAL_CATEGORIES order (ru: one, few, many, other; en: one, other). */
export function pluralCategoriesOf(lang) {
    const have = new Set(pluralRules(lang).resolvedOptions().pluralCategories);
    return PLURAL_CATEGORIES.filter((c) => have.has(c));
}

// ---- the pseudo-language -----------------------------------------------------------------------------------------------

const ACCENTS = {
    a: 'à', c: 'ç', d: 'ď', e: 'é', f: 'ƒ', g: 'ĝ', h: 'ĥ', i: 'î', j: 'ĵ', k: 'ķ', l: 'ĺ', n: 'ñ', o: 'ö', p: 'þ', r: 'ŕ', s: 'š', t: 'ţ', u: 'û', w: 'ŵ', y: 'ý', z: 'ž',
    A: 'Â', C: 'Ç', D: 'Ď', E: 'É', G: 'Ĝ', H: 'Ĥ', I: 'Î', J: 'Ĵ', K: 'Ķ', L: 'Ĺ', N: 'Ñ', O: 'Ö', P: 'Þ', R: 'Ŕ', S: 'Š', T: 'Ţ', U: 'Û', W: 'Ŵ', Y: 'Ý', Z: 'Ž',
};

/**
 * The QA pseudo-language form of an English text: letters accented, about 30 % longer (tildes after the text), the whole thing in brackets;
 * `{placeholders}` and line breaks stay as they are. A text that is NOT in brackets on screen is hard-coded in the code; one that is cut off overflows.
 */
export function pseudoText(text) {
    const s = String(text ?? '');
    let out = '';
    let visible = 0;
    let i = 0;
    while (i < s.length) {
        if (s[i] === '{') {
            const m = /^\{[A-Za-z_][A-Za-z0-9_]*\}/.exec(s.slice(i));
            if (m) { out += m[0]; visible += 3; i += m[0].length; continue; }
        }
        const ch = s[i];
        out += ACCENTS[ch] || ch;
        if (ch !== '\n') visible++;
        i++;
    }
    return `[${out}${'~'.repeat(Math.ceil(visible * 0.3))}]`;
}

/** The pseudo-language table of an English table. */
export function pseudoTable(en) {
    const out = {};
    for (const id of Object.keys(en)) out[id] = pseudoText(en[id]);
    return out;
}
