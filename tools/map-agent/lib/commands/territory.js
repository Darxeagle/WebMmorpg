import { AgentError } from '../kernel/errors.js';
import { diag } from '../kernel/diagnostics.js';
import { Territory } from '../territory/Territory.js';
import { shapesOutside } from '../territory/coverage.js';
import { MAP_PARAM } from '../cli/params.js';

const LISTED = 50;

/** @type {import('./_registry.js').Command} */
export default {
  name: 'territory',
  summary: 'Show the map territory, or re-pin it ("territory <map> set <spec>") and report shapes now outside.',
  params: {
    map: MAP_PARAM,
    action: { type: 'string', positional: 1, enum: ['show', 'set'], default: 'show', description: '"show" (default) or "set".' },
    spec: { type: 'string', positional: 2, description: 'With "set": rect:WxH[@cx,cy] | blob:WxH:seed=N[@cx,cy] | polygon:<file>.' },
  },
  mutates: (args) => args.action === 'set',
  async run(ctx, args) {
    const doc = ctx.doc; // fails with DOC-001 for an unknown map before anything is written

    if (args.action === 'show') {
      const territory = ctx.territory;
      return { result: { ...territory.describe(), polygons: territory.polygons } };
    }

    if (!args.spec) {
      throw new AgentError('CLI-002', 'territory set needs a spec: territory <map> set <spec>', { where: { kind: 'param', name: 'spec' }, hint: 'examples: rect:4000x4000   blob:4000x4000:seed=7   polygon:outline.json' });
    }
    let previous = null;
    try {
      previous = ctx.territory.describe();
    } catch (err) {
      if (!(err instanceof AgentError)) throw err; // a missing/corrupt territory.json is exactly what "set" repairs
    }
    const territory = Territory.fromSpec(args.spec, { cwd: ctx.cwd });
    territory.save(ctx.paths.territory);
    ctx.adopt({ territory });
    doc.journalEvent('territory', `territory ${territory.spec}`, { spec: territory.spec, fingerprint: territory.fingerprint });

    const coverage = shapesOutside(territory, doc.model);
    const diagnostics = [];
    if (coverage.outside.length + coverage.partial.length > 0) {
      diagnostics.push(diag('TERR-101', `${coverage.outside.length} shape(s) lie completely outside and ${coverage.partial.length} partly outside the new territory`, {
        where: { kind: 'territory' },
        hint: 'move, clip or delete them (apply ops), or pin a larger territory; compile still works but those parts are unreachable',
      }));
    }
    return {
      result: {
        territory: territory.describe(),
        previous,
        changed: !previous || previous.fingerprint !== territory.fingerprint,
        shapesOutside: {
          checked: coverage.checked,
          outside: coverage.outside.length,
          partial: coverage.partial.length,
          listed: [...coverage.outside, ...coverage.partial].slice(0, LISTED),
        },
        compileStale: Boolean(doc.meta.compiled) && doc.meta.compiled.fingerprint !== territory.fingerprint,
      },
      diagnostics,
      artifacts: [{ kind: 'territory', path: ctx.paths.territory }],
    };
  },
};
