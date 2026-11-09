// Post-op guards of the areas: checks that run after EVERY op on the structural diff of that op, next to the core guards of guards.js (naming contract,
// territory policy, budgets), without anyone editing engine.js. An area registers its guard when its module is imported:
//
//   registerOpGuard('gaps', (ctx, { diff, def, op }) => { ... ctx.warn(code, message, { where, hint }) ... });
//
// `diff` is the ModelDiff of the op just run (created / changed / deleted shapes, doc/diff.js), `def` its definition, `op` the prepared op ({ index,
// op, as, params }). A guard reads the world through ctx.shapeViews() / ctx.visibleModel() (never ctx.model: later features of the batch are hidden), reports
// with ctx.warn (the batch goes on) or ctx.fail (the batch is rolled back), and must be fast: it runs after every single op. Guards run in registration order.

/** @type {{ name: string, fn: (ctx: import('./context.js').OpContext, info: { diff: import('../doc/diff.js').ModelDiff, def: any, op: any }) => void }[]} */
const GUARDS = [];

/**
 * @param {string} name unique name (for messages and tests)
 * @param {(ctx: import('./context.js').OpContext, info: { diff: import('../doc/diff.js').ModelDiff, def: any, op: any }) => void} fn
 */
export function registerOpGuard(name, fn) {
  if (typeof name !== 'string' || name === '') throw new Error('registerOpGuard: a guard needs a name');
  if (typeof fn !== 'function') throw new Error(`registerOpGuard "${name}": the guard must be a function`);
  if (GUARDS.some((g) => g.name === name)) throw new Error(`op guard "${name}" defined twice`);
  GUARDS.push({ name, fn });
}

/** Runs every registered guard for the op that just ran (the engine calls this; nothing else should). */
export function runOpGuards(ctx, info) {
  for (const g of GUARDS) g.fn(ctx, info);
}

/** Names of the registered guards, in the order they run. */
export const opGuardNames = () => GUARDS.map((g) => g.name);
