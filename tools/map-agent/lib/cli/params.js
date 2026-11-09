// Parameter declarations shared by several commands.

/**
 * The standard first positional parameter of every command that works on one map. The command runner resolves it
 * into `ctx.map` / `ctx.dir` (and validates it as a map id, DOC-002). `list` is the only R0 command without it.
 * @type {import('./schema.js').Schema}
 */
export const MAP_PARAM = Object.freeze({
  type: 'string',
  required: true,
  positional: 0,
  description: 'Map id (lower-case a-z, 0-9, _ and -). Its working copy lives in <root>/<map>/.',
});
