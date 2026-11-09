import { MAP_PARAM } from '../cli/params.js';

/** @type {import('./_registry.js').Command} */
export default {
  name: 'undo',
  summary: 'Restore the map to the state before the last change (up to 200 distinct states are kept).',
  params: {
    map: MAP_PARAM,
    steps: { type: 'integer', min: 1, max: 1000, default: 1, description: 'How many steps to go back.' },
  },
  mutates: true,
  async run(ctx, args) {
    const doc = ctx.doc;
    const res = doc.undo(args.steps);
    return {
      result: { rev: res.rev, hash: res.hash, restored: res.label, undone: res.left, canUndo: doc.canUndo, canRedo: doc.canRedo },
      artifacts: [{ kind: 'map', path: ctx.paths.map }],
    };
  },
};
