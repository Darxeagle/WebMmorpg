// A stand-in for the client's source in the i18n fixture tests: it names the ids of tests/i18n/fixtures/ui-de.csv.
import { t, tn } from '../../../../src/i18n/index.js';

export const hello = (name) => t('demo.hello', { name });
export const things = (n) => tn('demo.items', n);
export const english = () => t('demo.only_en');
