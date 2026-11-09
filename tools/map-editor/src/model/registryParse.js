// The part of reading a PUBLIC registry file that every registry shares: groups -> items, each with a lower-case id and a label, no id twice, the first
// few problems collected into ONE error. The decor registry (model/decorRegistry.js) is a thin user of it and adds only what is its own (the fields of an item).
//
// Pure: no I/O and no Node API, this file also runs in the browser. It copies nothing itself: the item hook decides which fields are kept, so no unknown key a
// file might carry can leak through here.

export const ID_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
export const LABEL_MAX = 80;
/** How many problems one error lists. */
export const MAX_PROBLEMS = 8;

export const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * A registry file that is missing, unreadable or not valid: the one error shape of every public registry (DecorRegistryError extends it, only adding its name). `reason`: 'missing' | 'unreadable' | 'invalid'; a registry may add reasons of its own.
 */
export class RegistryFileError extends Error {
  /** @param {string} message @param {{ reason: string, file?: string }} info */
  constructor(message, { reason, file }) {
    super(message);
    this.reason = reason;
    this.file = file;
  }
}

/**
 * Validates `{ version, groups: [ { id, label, <itemsKey>: [ { id, label, ... } ] } ] }` and returns the groups with the items the hook accepted.
 * Every problem found (up to MAX_PROBLEMS) is listed in the one error `spec.fail` throws; a group or item with a problem is left out of the result.
 *
 * @param {unknown} json the parsed file
 * @param {object} spec
 * @param {number} spec.version the only version accepted
 * @param {string} spec.layout the file layout in one line, quoted in the "unsupported version" message
 * @param {string} spec.itemsKey the array of a group: e.g. 'types'
 * @param {string} spec.itemShape the keys of an item in braces, e.g. '{ id, label, color }' (message text)
 * @param {{ group: string, item: string }} spec.examples ids shown in the "expected a lower-case id" messages
 * @param {(item: object, bad: (text: string) => void) => object} spec.parseItem validates the fields beyond id and label, calling `bad("field: what is wrong")` per
 *   problem, and returns the fields to keep (ignored when it called `bad`)
 * @param {(message: string) => never} spec.fail throws the registry's own error
 * @returns {{ id: string, label: string }[]} each group also carries its items under `spec.itemsKey`
 */
export function parseGroupedRegistry(json, spec) {
  const { version, layout, itemsKey, itemShape, examples, parseItem, fail } = spec;
  const groupShape = `{ id, label, ${itemsKey} }`;
  if (!isPlain(json)) fail(`expected a JSON object { "version": ${version}, "groups": [...] }`);
  if (json.version !== version) fail(`version ${JSON.stringify(json.version)} is not supported; the registry must be version ${version}: ${layout}`);
  if (!Array.isArray(json.groups)) fail(`"groups" must be an array of ${groupShape}`);

  const problems = [];
  const note = (text) => {
    if (problems.length < MAX_PROBLEMS) problems.push(text);
  };
  const groupIds = new Set();
  const itemIds = new Set();
  const groups = [];
  json.groups.forEach((g, gi) => {
    const where = `groups[${gi}]`;
    if (!isPlain(g)) return note(`${where}: expected an object ${groupShape}`);
    if (typeof g.id !== 'string' || !ID_PATTERN.test(g.id)) note(`${where}.id: expected a lower-case id like "${examples.group}" (a-z, 0-9, _), got ${JSON.stringify(g.id)}`);
    else if (groupIds.has(g.id)) note(`${where}.id: "${g.id}" is used twice`);
    if (typeof g.label !== 'string' || g.label.trim() === '' || g.label.length > LABEL_MAX) note(`${where}.label: expected a name of 1 to ${LABEL_MAX} characters`);
    if (!Array.isArray(g[itemsKey])) {
      note(`${where}.${itemsKey}: expected an array`);
      return;
    }
    if (typeof g.id === 'string') groupIds.add(g.id);
    const items = [];
    g[itemsKey].forEach((item, ii) => {
      const at = `${where}.${itemsKey}[${ii}]`;
      if (!isPlain(item)) return note(`${at}: expected an object ${itemShape}`);
      let ok = true;
      const bad = (text) => {
        note(`${at}.${text}`);
        ok = false;
      };
      if (typeof item.id !== 'string' || !ID_PATTERN.test(item.id)) bad(`id: expected a lower-case id like "${examples.item}" (a-z, 0-9, _), got ${JSON.stringify(item.id)}`);
      else if (itemIds.has(item.id)) bad(`id: "${item.id}" is used twice`);
      if (typeof item.label !== 'string' || item.label.trim() === '' || item.label.length > LABEL_MAX) bad(`label: expected a name of 1 to ${LABEL_MAX} characters`);
      const fields = parseItem(item, bad);
      if (!ok) return;
      itemIds.add(item.id);
      items.push({ id: item.id, label: item.label.trim(), ...fields });
    });
    groups.push({ id: g.id, label: typeof g.label === 'string' ? g.label.trim() : '', [itemsKey]: items });
  });
  if (problems.length > 0) fail(`${problems.join('; ')}${problems.length >= MAX_PROBLEMS ? '; ...' : ''}`);
  return groups;
}
