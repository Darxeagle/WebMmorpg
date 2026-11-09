import { MAP_PARAM } from '../cli/params.js';

/** @type {import('./_registry.js').Command} */
export default {
  name: 'redo',
  summary: 'Re-apply a change that was undone (the redo branch is dropped by any new change).',
  params: {
    map: MAP_PARAM,
    steps: { type: 'integer', min: 1, max: 1000, default: 1, description: 'How many steps to go forward.' },
  },
  mutates: true,
  async run(ctx, args) {
    const doc = ctx.doc;
    const res = doc.redo(args.steps);
    return {
      result: { rev: res.rev, hash: res.hash, restored: res.label, canUndo: doc.canUndo, canRedo: doc.canRedo },
      artifacts: [{ kind: 'map', path: ctx.paths.map }],
    };
  },
};
