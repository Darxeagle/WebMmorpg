// The check registry: every check module's `checks` list merged with its catalogue row (codes.js). A check without a
// catalogue row (or a row without an implementation) is a programming error and fails at import time, so the code
// table, the documentation and the implementation cannot drift apart.

import { CHECKS } from '../codes.js';
import { checks as schema } from './schema.js';
import { checks as geom } from './geom.js';
import { checks as terr } from './terr.js';
import { checks as name } from './name.js';
import { checks as compile } from './compile.js';
import { checks as reach } from './reach.js';
import { checks as zone } from './zone.js';
import { checks as cz } from './cz.js';
import { checks as decor } from './decor.js';
import { checks as obst } from './obst.js';
import { checks as vegetation } from './vegetation.js';
import { checks as look } from './look.js';
import { checks as lint } from './lint.js';
import { checks as contract } from './contract.js';
import { checks as road } from './road.js';

/**
 * @typedef {object} CheckDef
 * @property {string} id
 * @property {string} code
 * @property {'error'|'warn'|'info'} level
 * @property {'objective'|'heuristic'} kind
 * @property {'P0'|'P1'|'P2'} tier
 * @property {boolean} cheap
 * @property {boolean} lint
 * @property {boolean} config
 * @property {boolean} territory
 * @property {string} summary
 * @property {(ctx: import('../context.js').MapContext, opts: object) => import('../report.js').Finding[]} run
 */

const impls = [...schema, ...geom, ...terr, ...name, ...compile, ...reach, ...zone, ...cz, ...decor, ...obst, ...vegetation, ...look, ...lint, ...contract, ...road];

/** @type {CheckDef[]} in execution order (catalogue namespaces in file order, cheap checks first inside each) */
export const ALL_CHECKS = impls.map((impl) => {
  const meta = CHECKS[impl.id];
  if (!meta) throw new Error(`validation check "${impl.id}" has no row in codes.js`);
  return { id: impl.id, code: meta.code, level: meta.level, kind: meta.kind, tier: meta.tier, cheap: meta.cheap, lint: meta.lint === true, config: meta.config === true, territory: meta.territory === true, summary: meta.summary, run: impl.run };
});

for (const id of Object.keys(CHECKS)) {
  if (!ALL_CHECKS.some((c) => c.id === id)) throw new Error(`validation check "${id}" is in codes.js but has no implementation`);
}
const seen = new Set();
for (const c of ALL_CHECKS) {
  if (seen.has(c.id)) throw new Error(`validation check "${c.id}" is implemented twice`);
  seen.add(c.id);
}

/** Check ids matching a selector: an exact id, or a prefix pattern such as "reach.*". @param {string} selector */
export function matchesSelector(id, selector) {
  return selector.endsWith('*') ? id.startsWith(selector.slice(0, -1)) : id === selector;
}
