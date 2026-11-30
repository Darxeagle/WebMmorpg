// The esbuild plugin that turns locales/ui.csv into the client's language tables. It runs wherever esbuild runs: the dev server (build --watch,
// the table is a watched file, so editing the CSV rebuilds), the production build, and any script that bundles the client.
//
//   import loaders from 'locales:loaders'   { en: () => import('locales:en'), ru: () => import('locales:ru') }   (see src/i18n/loaders.js)
//   import('locales:ru')                    default export: the { id: text } table of one language, a chunk of its own (loaded only when needed)
//
// The loaders cover the languages that are BOTH a column of the table and an entry of src/i18n/languages.js. The tables are generated in memory
// from the CSV: nothing is written to the source tree, there is no generated file to commit or to edit by hand.

import { readTableFile, buildTables, TABLE_PATH, CLIENT_ROOT } from './table.mjs';
import { LANGUAGES } from '../../src/i18n/languages.js';

export function i18nPlugin({ tablePath = TABLE_PATH, languages = LANGUAGES } = {}) {
    return {
        name: 'i18n-tables',
        setup(build) {
            build.onResolve({ filter: /^locales:/ }, (args) => ({ path: args.path.slice('locales:'.length), namespace: 'i18n-tables' }));
            build.onLoad({ filter: /.*/, namespace: 'i18n-tables' }, (args) => {
                const table = readTableFile(tablePath);
                const watchFiles = [tablePath];
                if (table.problems.length > 0) return { errors: table.problems.map((text) => ({ text: `${tablePath}: ${text}` })), watchFiles };
                const enabled = languages.map((l) => l.code).filter((code) => table.languages.includes(code));
                let contents;
                if (args.path === 'loaders') {
                    contents = `export default {\n${enabled.map((code) => `    ${JSON.stringify(code)}: () => import('locales:${code}')`).join(',\n')}\n};\n`;
                } else if (table.languages.includes(args.path)) {
                    contents = `export default ${JSON.stringify(buildTables(table, [args.path])[args.path])};\n`;
                } else {
                    return { errors: [{ text: `${tablePath} has no "${args.path}" column` }], watchFiles };
                }
                return { contents, loader: 'js', resolveDir: CLIENT_ROOT, watchFiles };
            });
        },
    };
}
