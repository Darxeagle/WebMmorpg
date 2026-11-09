import { MAP_PARAM } from '../cli/params.js';

/** @type {import('./_registry.js').Command} */
export default {
  name: 'history',
  summary: 'Show the journal (what changed, when) and the undo/redo timeline of a map.',
  params: {
    map: MAP_PARAM,
    limit: { type: 'integer', min: 1, max: 1000, default: 30, description: 'How many of the latest journal entries to show.' },
  },
  mutates: false,
  async run(ctx, args) {
    const history = ctx.doc.history({ limit: args.limit });
    return {
      result: history,
      summary: {
        rev: history.rev,
        total: history.total,
        cursor: history.cursor,
        canUndo: history.canUndo,
        canRedo: history.canRedo,
        latest: history.entries.slice(-5).map((e) => ({ rev: e.rev, kind: e.kind, label: e.label })),
      },
    };
  },
};
