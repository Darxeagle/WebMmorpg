// Reads the client's source for the i18n check: the ids passed to t() / tn() / tid(), and the string literals that look like player-visible
// text but are not behind an id ("suspects").
//
// A suspect is a literal that reads like words (a sentence, a capitalised label, Cyrillic text) in code that is not a log line, an error for the
// developer, an event / packet / style name or a CSS class. The rule is a heuristic, so a literal that is deliberately not translated carries
// the comment `// i18n-ok: <why>` on its line (or the line above): the reason stays next to the code and the check stays quiet.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { callsOf, scanStrings } from './jsStrings.mjs';

/** The functions of the runtime a call to which names an id. */
export const ID_FUNCTIONS = Object.freeze(['t', 'tn', 'tid']);

/** Folders of src/ that hold no player-visible text of the product (debug panel, renderers, map loading, the runtime itself, generated data). */
export const SKIPPED_DIRS = Object.freeze(['i18n', 'perf', 'render', 'bake', 'core', 'data']);

export function listSources(srcDir) {
    const out = [];
    const walk = (dir) => {
        for (const name of readdirSync(dir).sort()) {
            const path = join(dir, name);
            if (statSync(path).isDirectory()) walk(path);
            else if (name.endsWith('.js')) out.push(path);
        }
    };
    walk(srcDir);
    return out;
}

// Code in front of a literal that says the literal is NOT shown to the player.
const NOT_TEXT_CONTEXT = [
    /\bthrow\b/, /\bnew\s+\w*Error\b/, /\bconsole\s*\./, /\b(log|logger)\s*\.\s*\w+\s*\(\s*$/, /\.\s*(warn|error|info|debug)\s*\(/, /\brecord\s*\(/, /\bimport\b/, /\bfrom\s*$/,
    /\b(on|once|emit|off|addEventListener|removeEventListener|dispatchEvent|dispatch|setProperty|getItem|setItem|removeItem|getAttribute|setAttribute|createElement|querySelector|classList\s*\.\s*\w+|startsWith|endsWith|includes|indexOf|test|match|replace|split|padStart|padEnd)\s*\(\s*[^,)]*$/,
    /\b(errors|problems|issues|violations)\s*\.\s*push\s*\(\s*$/, // the messages a data validator returns to the developer (world/spriteSetDef.js)
    /\b(class|className|style|key|code|type|kind|name|id|role|href|src|rel|font|fillStyle|strokeStyle|dataset|variant|align|valign|dir|anchor|to|layer|scheme|mode|status|state|reason|channel|event|cursor|display|position|color|colour|origin|method|headers|credentials|cache|signal|format|target|pose|clip|frame|sheet|shape|slot|tier|indicator|glyph|texture|atlas|icon|stroke)\s*[:=]\s*(\w+\s*(\?|===|!==|==)\s*)?[^,;{}]*$/,
    /\bcase\s+$/, /(===|!==|==|!=)\s*$/, /\[\s*$/, /\bin\s*$/, /\bnew\s+(Set|Map)\s*\(\s*\[/, /\bObject\s*\.\s*freeze\s*\(\s*\[\s*$/,
];

// Code in front of a literal that says it IS shown to the player (these win over the lists above).
const TEXT_SINK = [
    /\b(text|title|label|placeholder|actionText|caption|message|description|hint|tooltip|tip|header|subtitle|kicker|okText|confirmText)\s*:\s*[^,;{}]*$/,
    /\b(setText|setTitle|setPlaceholder|setError|setCreateError|openStatus|flash|toast|notice|showNotice|note|caption|hint|text|ask|addMessage|setLabel|setCost|setMeta|show|setStatus|actionButton)\s*\(\s*[^,;{}]*$/,
    /\bask\s*\([^;{}]*,\s*$/, // the confirm button of a dialog
    /\btextContent\s*=\s*[^;]*$/,
    /\bh\(\s*['"][a-z0-9]+['"]\s*,\s*(null|\{[^}]*\})\s*,\s*([^,;]*,\s*)*$/,
];

const LETTERS = /[A-Za-zÀ-ɏЀ-ӿ]{2}/;
// One word that reads like a label: "Settings", "Loading...", "Equip!", "CONTROLS", "OK". Only a text position (a `text:` key, a `setText(` call)
// makes such a word a suspect: elsewhere it is a key or an enum name.
const SINGLE_WORD = /^(?:[A-Z][a-z]+(?:\.\.\.|…|[!?:])?|[A-Z]{2,})$/;

/** Whether `value` (a literal's static text) reads like words a player would see. */
export function looksLikeText(value) {
    const v = value.replace(/\{\}/g, ' ').trim();
    if (!LETTERS.test(v)) return false;
    if (/[Ѐ-ӿ]/.test(v)) return true;
    const words = v.split(/\s+/).filter((w) => /[A-Za-z]{2}/.test(w));
    if (/^(https?:|\.{0,2}\/|#|rgba?\(|--|\$)/.test(v)) return false;
    if (/\b(monospace|sans-serif|serif)\b/.test(v)) return false; // a font stack
    if (/^[a-z-]+\s*:\s*\S/.test(v) && /[;()]/.test(v)) return false; // a CSS declaration list ("position:fixed;left:0")
    if (words.length >= 2) return !/^[a-z0-9_.:\-/ ]+$/.test(v) || /[.!?]$/.test(v) || words.length >= 3;
    return SINGLE_WORD.test(v);
}

/** The suspect literals of a source: [{ line, text }]. */
export function suspectsOf(source) {
    const lines = String(source).split(/\r?\n/);
    const out = [];
    for (const lit of scanStrings(source)) {
        const sink = TEXT_SINK.some((re) => re.test(lit.before));
        // In a text position even "{} gold" (a template with a value and one lowercase word) is text; elsewhere it could be "{}px".
        if (!looksLikeText(lit.value) && !(sink && /{}/.test(lit.value) && /[A-Za-z]{3,}/.test(lit.value))) continue;
        if (!sink && NOT_TEXT_CONTEXT.some((re) => re.test(lit.before))) continue;
        const here = lines[lit.line - 1] || '';
        const above = lines[lit.line - 2] || '';
        if (/i18n-ok/.test(here) || /i18n-ok/.test(above)) continue;
        if (!sink && SINGLE_WORD.test(lit.value.trim())) continue; // a lone word outside a text position: a key / enum name
        out.push({ line: lit.line, text: lit.value });
    }
    return out;
}

/** Everything the check wants to know about the client's source: { files: [{ file, calls, suspects, moduleLevel }] }, `file` relative to srcDir with "/". */
export function scanSource(srcDir) {
    const files = [];
    for (const path of listSources(srcDir)) {
        const rel = relative(srcDir, path).split(sep).join('/');
        const top = rel.split('/')[0];
        if (rel === 'i18n' || SKIPPED_DIRS.includes(top)) continue;
        const source = readFileSync(path, 'utf8');
        const calls = callsOf(source, ID_FUNCTIONS);
        const moduleLevel = [];
        source.split(/\r?\n/).forEach((line, i) => {
            if (/^(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*=(?!.*=>).*\bt[n]?\(/.test(line) && !/^\s*(\/\/|\*)/.test(line)) moduleLevel.push(i + 1);
        });
        files.push({ file: rel, calls, suspects: suspectsOf(source), moduleLevel });
    }
    return { files };
}
