import { describe, it, expect } from 'vitest';
import { callsOf, scanStrings } from '../../tools/i18n/jsStrings.mjs';
import { suspectsOf, looksLikeText } from '../../tools/i18n/scan.mjs';

const IDS = ['t', 'tn', 'tid'];

describe('callsOf: the ids passed to t() / tn() / tid()', () => {
    it('finds plain calls with their line, name and id', () => {
        const calls = callsOf("const a = t('x.one');\nconst b = tn('x.items', 3);\nconst c = tid(\"x.three\");\n", IDS);
        expect(calls).toEqual([
            { line: 1, name: 't', arg: 'x.one', dynamic: false },
            { line: 2, name: 'tn', arg: 'x.items', dynamic: false },
            { line: 3, name: 'tid', arg: 'x.three', dynamic: false },
        ]);
    });

    it('finds a call that is the first argument of another call (the "(" is shared)', () => {
        const calls = callsOf("actionButton(t('window.settings.mouse'), { w: 1 });\nlist.add(note(t('a.b')));\n", IDS);
        expect(calls.map((c) => c.arg)).toEqual(['window.settings.mouse', 'a.b']);
    });

    it('a template literal without ${} is a plain id; one with it is computed', () => {
        const calls = callsOf('t(`x.y`); t(`x.${kind}`);', IDS);
        expect(calls.map((c) => [c.arg, c.dynamic])).toEqual([['x.y', false], [null, true]]);
    });

    it('a variable, a ternary or a concatenation is a computed id', () => {
        const calls = callsOf("t(id); t(a ? 'x.a' : 'x.b'); t('x.' + kind);", IDS);
        expect(calls.every((c) => c.dynamic && c.arg === null)).toBe(true);
        expect(calls).toHaveLength(3);
    });

    it('ignores comments, strings that look like a call, methods and longer names', () => {
        const src = [
            "// t('in.comment')",
            "/* tn('in.block') */",
            "const s = \"t('in.string')\";",
            "const r = /t\\('in.regex'\\)/;",
            "obj.t('a.method');",
            "format('x.y'); set('x.y'); get('x.y'); unit('x.y');",
            "const real = t('real.one');",
        ].join('\n');
        expect(callsOf(src, IDS).map((c) => c.arg)).toEqual(['real.one']);
    });

    it('a call with a second argument or a space before the parenthesis is still one call', () => {
        expect(callsOf("t ( 'a.b' , { x: 1 } )", IDS).map((c) => c.arg)).toEqual(['a.b']);
    });
});

describe('scanStrings', () => {
    it('finds string and template literals with the line and the code before them', () => {
        const lits = scanStrings("const a = 1;\nlabel.setText('Hello there');\nconst b = `x ${y} z`;\n");
        expect(lits[0]).toMatchObject({ line: 2, kind: 'string', value: 'Hello there', before: 'label.setText(' });
        expect(lits[1]).toMatchObject({ line: 3, kind: 'template', value: 'x {} z' });
    });

    it('is not fooled by a regex with a quote in it, a division, nested templates or escapes', () => {
        const lits = scanStrings("const r = /it's/g;\nconst d = a / b;\nconst n = `a ${`b ${c}`} d`;\nconst e = 'it\\'s';\nconst after = 'seen';\n");
        expect(lits.map((l) => l.value)).toEqual(['a {} d', "it's", 'seen']);
    });

    it('skips literals inside comments', () => {
        expect(scanStrings("// 'no'\n/* 'no' */ const a = 'yes';").map((l) => l.value)).toEqual(['yes']);
    });
});

describe('looksLikeText', () => {
    it('words, sentences, labels and any Cyrillic are text', () => {
        for (const v of ['Hello there', 'Log in to play', 'Loading...', 'Settings', 'OK', 'CONTROLS', 'Привет', 'я', 'Lv {}', 'Enter a name']) expect(looksLikeText(v), v).toBe(v !== 'я');
    });

    it('identifiers, paths, colours, CSS and font stacks are not', () => {
        for (const v of ['panel card', 'hud-top', 'snake_case_id', 'a.b.c', 'https://x.test/a', './x.js', '#fff', 'rgba(0,0,0,0.5)', '--ui-scale', 'x', '12', '',
            'ui-monospace, Menlo, Consolas, monospace', 'position:fixed;left:0;top:0', 'padding:env(safe-area-inset-top,0px)']) expect(looksLikeText(v), v).toBe(false);
    });
});

describe('suspectsOf: text a player reads that is not behind an id', () => {
    const lines = (src) => suspectsOf(src).map((s) => `${s.line}:${s.text}`);

    it('flags text in a text position', () => {
        expect(lines("new Label({ text: 'Hello there' });")).toEqual(['1:Hello there']);
        expect(lines("label.setText('Loading...');")).toEqual(['1:Loading...']);
        expect(lines("flash('Not enough mana');")).toEqual(['1:Not enough mana']);
        expect(lines("actionButton('Equip', {});")).toEqual(['1:Equip']);
        expect(lines("confirm.ask(msg, 'Continue');")).toEqual(['1:Continue']);
        expect(lines('label.setText(`Lvl ${level}`);')).toEqual(['1:Lvl {}']);
        expect(lines('label.setText(`${n} gold`);')).toEqual(['1:{} gold']);
        expect(lines('el.style.width = `${w}px`;')).toEqual([]);
    });

    it('flags Cyrillic anywhere', () => {
        expect(lines("const x = 'Привет';")).toEqual(['1:Привет']);
    });

    it('lets pass log lines, errors for developers, event names, keys, enums and CSS classes', () => {
        expect(lines("console.warn('Could not do the thing');")).toEqual([]);
        expect(lines("this.log.error('could not load the game');")).toEqual([]);
        expect(lines("throw new Error('Something went wrong here');")).toEqual([]);
        expect(lines("emitter.on('window opened', fn);")).toEqual([]);
        expect(lines("h('div', { class: 'panel card wide' });")).toEqual([]);
        expect(lines("if (kind === 'Monster') return;")).toEqual([]);
        expect(lines("case 'Merchant': break;")).toEqual([]);
        expect(lines("errors.push('R6: face must be an object');")).toEqual([]);
        expect(lines("const MONO = 'ui-monospace, Menlo, Consolas, monospace';")).toEqual([]);
    });

    it('a one-word label is text in a text position and a key elsewhere', () => {
        expect(lines("x = { name: 'Chat' };")).toEqual([]);
        expect(lines("x = { text: 'Chat' };")).toEqual(['1:Chat']);
        expect(lines("export const KINDS = ['Quest', 'Merchant'];")).toEqual([]);
    });

    it('an "i18n-ok" comment on the line or the line above silences it and says why', () => {
        expect(lines("label.setText('Hello there'); // i18n-ok: a brand name")).toEqual([]);
        expect(lines("// i18n-ok: the demo's own text\nlabel.setText('Hello there');")).toEqual([]);
        expect(lines("// something else\nlabel.setText('Hello there');")).toEqual(['2:Hello there']);
    });

    it('does not flag an id passed to t()', () => {
        expect(lines("label.setText(t('hud.menu.more'));")).toEqual([]);
        expect(lines("new Label({ text: t('window.shop.title') });")).toEqual([]);
    });
});
