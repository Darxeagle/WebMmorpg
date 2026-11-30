// The language loaders: { en: () => import(table), ru: () => import(table) }, generated from locales/ui.csv by the build (tools/i18n/esbuildPlugin.mjs).
// `locales:loaders` does not exist outside the esbuild bundle, so only the entry points (boot.js, the demos) import this file; unit tests install
// tables with setLocale() instead.
import loaders from 'locales:loaders';

export default loaders;
