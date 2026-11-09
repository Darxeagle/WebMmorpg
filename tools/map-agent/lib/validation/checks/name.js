// name.*: the naming contract with the server and the game-data sheet. Zones and points are looked up BY EXACT NAME
// (first match in file order wins, silently); "Spawn" is where players arrive; "<Npc> Home" is where a stationary NPC
// stands. WHAT counts as a violation is decided once, by kernel/contract.js namingProblems (the ops guards read the
// same facts); this module only phrases and grades them.

import { SPAWN_NAME, SPAWN_KIND, HOME_KIND, namingProblems } from '../../kernel/contract.js';
import { makeFinding, q } from '../report.js';
import { subjectOf } from './util.js';

/** The naming facts of this map for the run's decorative kinds, computed once per context. */
const problemsOf = (ctx, opts) => ctx.memo(`naming:${[...opts.decorativeKinds].sort().join('|')}`, () => namingProblems(ctx.model, { decorativeKinds: opts.decorativeKinds }));
const ofRule = (ctx, opts, rule, kind) => problemsOf(ctx, opts).filter((f) => f.rule === rule && (kind === undefined || f.kind === kind));

const rawOf = (ctx, f) => (f.kind === 'zone' ? ctx.model.zones : ctx.model.points)[f.index];
const locationOf = (kind, raw) => (kind === 'point' ? { x: raw.x, y: raw.y } : raw.points?.length ? { x: raw.points[0].x, y: raw.points[0].y } : null);

export const checks = [
  {
    id: 'name.spawn_missing',
    run(ctx) {
      if (ctx.spawn) return [];
      return [
        makeFinding('name.spawn_missing', `no point named exactly ${q(SPAWN_NAME)}: new characters and respawns would land at the hard-coded (400,300)`, {
          subject: { kind: 'point', name: SPAWN_NAME },
          suggest: { text: `add a point named "${SPAWN_NAME}" (kind "${SPAWN_KIND}") on walkable ground` },
        }),
      ];
    },
  },
  {
    id: 'name.spawn_multiple',
    run(ctx, opts) {
      return ofRule(ctx, opts, 'spawn_multiple')
        .filter((f) => f.index !== f.first)
        .map((f) => {
          const p = ctx.model.points[f.index];
          const first = ctx.model.points[f.first];
          return makeFinding('name.spawn_multiple', `a second point named ${q(SPAWN_NAME)} at ${p.x},${p.y}: the server uses the first one (at ${first.x},${first.y}) and ignores this`, {
            subject: subjectOf('point', p, f.index),
            location: { x: p.x, y: p.y },
            data: { firstAt: { x: first.x, y: first.y }, count: f.count },
            suggest: { text: 'delete or rename the extra spawn point' },
          });
        });
    },
  },
  {
    id: 'name.spawn_variant',
    run(ctx, opts) {
      return ofRule(ctx, opts, 'spawn_variant').map((f) => {
        const p = ctx.model.points[f.index];
        const where = { subject: subjectOf('point', p, f.index), location: { x: p.x, y: p.y } };
        if (f.caseVariant) return makeFinding('name.spawn_variant', `point ${q(f.name)} looks like the spawn point but the contract name is exactly ${q(SPAWN_NAME)} (case and spaces matter)`, { ...where, suggest: { text: `rename it to "${SPAWN_NAME}"` } });
        if (f.kindMismatch) return makeFinding('name.spawn_variant', `the spawn point ${q(SPAWN_NAME)} has kind ${q(p.kind ?? '')}, the convention is ${q(SPAWN_KIND)}`, { ...where, suggest: { text: `set its kind to "${SPAWN_KIND}"` } });
        return makeFinding('name.spawn_variant', `point ${q(f.name)} has kind ${q(SPAWN_KIND)} but is not named ${q(SPAWN_NAME)}: the server only looks the spawn up by name`, where);
      });
    },
  },
  {
    id: 'name.empty',
    run(ctx, opts) {
      return ofRule(ctx, opts, 'empty').map((f) => {
        const raw = rawOf(ctx, f);
        return makeFinding('name.empty', `${f.kind} #${f.index} has an empty name: nothing in the game data can refer to it`, { subject: subjectOf(f.kind, raw, f.index), location: locationOf(f.kind, raw), suggest: { text: 'give it a unique name' } });
      });
    },
  },
  {
    id: 'name.whitespace',
    run(ctx, opts) {
      return ofRule(ctx, opts, 'whitespace').map((f) => {
        const raw = rawOf(ctx, f);
        return makeFinding('name.whitespace', `${f.kind} name ${q(raw.name)} has leading, trailing or doubled spaces: names are matched exactly`, { subject: subjectOf(f.kind, raw, f.index), location: locationOf(f.kind, raw), suggest: { text: `rename to ${q(raw.name.trim().replace(/\s{2,}/g, ' '))}` } });
      });
    },
  },
  {
    id: 'name.duplicate_zone',
    run(ctx, opts) {
      return ofRule(ctx, opts, 'duplicate', 'zone')
        .filter((f) => f.index !== f.first)
        .map((f) => {
          const z = ctx.model.zones[f.index];
          const referenced = opts.configRefs?.zones.has(f.name) ?? false;
          return makeFinding('name.duplicate_zone', `zone ${q(f.name)} exists ${f.count} times: the server uses the first (#${f.first}) and ignores #${f.index}${referenced ? '; the game data references this name' : ''}`, {
            severity: referenced ? 'error' : 'warn',
            subject: subjectOf('zone', z, f.index),
            location: z.points?.length ? { x: z.points[0].x, y: z.points[0].y } : null,
            data: { count: f.count, first: f.first, referenced },
            suggest: { text: 'zone names must be unique: rename or delete the duplicates' },
          });
        });
    },
  },
  {
    id: 'name.duplicate_point',
    run(ctx, opts) {
      // two points named Spawn are name.spawn_multiple's business
      return ofRule(ctx, opts, 'duplicate', 'point')
        .filter((f) => f.index !== f.first && f.name !== SPAWN_NAME)
        .map((f) => {
          const p = ctx.model.points[f.index];
          const referenced = opts.configRefs?.points.has(f.name) ?? false;
          return makeFinding('name.duplicate_point', `point ${q(f.name)} exists ${f.count} times: the server uses the first (#${f.first}) and ignores #${f.index}${referenced ? '; the game data references this name' : ''}`, {
            severity: referenced ? 'error' : 'warn',
            subject: subjectOf('point', p, f.index),
            location: { x: p.x, y: p.y },
            data: { count: f.count, first: f.first, referenced },
            suggest: { text: 'point names must be unique (only decorative kinds such as Tower may repeat)' },
          });
        });
    },
  },
  {
    id: 'name.home_pattern',
    run(ctx, opts) {
      return ofRule(ctx, opts, 'home_pattern')
        .filter((f) => f.reason !== 'untrimmed') // outer spaces in the NPC part are name.whitespace's business
        .map((f) => {
          const p = ctx.model.points[f.index];
          const where = { subject: subjectOf('point', p, f.index), location: { x: p.x, y: p.y } };
          if (f.reason === 'bad-name') return makeFinding('name.home_pattern', `point ${q(f.name)} has kind ${q(HOME_KIND)} but is not named "<Npc> Home": the server finds an NPC's home by that name`, where);
          return makeFinding('name.home_pattern', `point ${q(f.name)} is named like an NPC home but has kind ${q(p.kind ?? '')} instead of ${q(HOME_KIND)}`, where);
        });
    },
  },
  {
    id: 'name.zone_point_clash',
    run(ctx, opts) {
      return ofRule(ctx, opts, 'zone_point_clash').map((f) => {
        const p = ctx.model.points[f.index];
        return makeFinding('name.zone_point_clash', `${q(p.name)} is used for both a zone and a point (looked up separately, but confusing)`, { subject: subjectOf('point', p, f.index), location: { x: p.x, y: p.y } });
      });
    },
  },
];
