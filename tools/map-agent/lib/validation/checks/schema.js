// schema.*: the data shape (pure JSON checks, no geometry beyond reading numbers; sub-millisecond per shape).
// The checks work on the MapModel the working copy holds (MapModel already normalised the arrays), so a map that
// cannot even be loaded never reaches them (DOC-004 comes first).

import { gridDimensions } from '../../bridge/editorBridge.js';
import { checkMapId } from '../../doc/paths.js';
import { isHexColor } from '../../kernel/color.js';
import { OBSTACLE_FLAGS } from '../../doc/shapes.js';
import { DECOR_SCALE_MIN, DECOR_SCALE_MAX, isDecorScale } from '../../decor/registry.js';
import { makeFinding, q } from '../report.js';
import { subjectOf, centreOfPoints } from './util.js';

/** Beyond +-this a coordinate is `schema.number_invalid` (the polygon clipper cannot work with it); the look checks leave such rings out of their unions. */
export const COORD_LIMIT = 1e6;
const KNOWN_PADDING = 10;

/** Every id-bearing shape of the model as { kind, raw, index } (groups included). */
function* idShapes(model) {
  const lists = [
    ['rect', model.obstacleRects],
    ['polygon', model.obstaclePolygons],
    ['grid', model.grids],
    ['zone', model.zones],
    ['point', model.points],
    ['decor', model.decor],
    ['colorZone', model.colorZones],
    ['bakedObstacle', model.bakedObstacles],
    ['group', model.groups],
  ];
  for (const [kind, list] of lists) {
    for (let i = 0; i < (list ?? []).length; i++) {
      const raw = list[i];
      yield { kind: kind === 'colorZone' && raw?.road ? 'road' : kind, raw, index: i };
    }
  }
}

function anchor(kind, raw) {
  if (kind === 'point' || kind === 'decor') return Number.isFinite(raw.x) && Number.isFinite(raw.y) ? { x: raw.x, y: raw.y } : null;
  if (Number.isFinite(raw.centerX) && Number.isFinite(raw.centerY)) return { x: raw.centerX, y: raw.centerY };
  return centreOfPoints(raw.points);
}

const RECT_FIELDS = ['centerX', 'centerY', 'width', 'height', 'rotationDeg'];

/** Names of numeric fields that are not finite numbers, and ones beyond the sanity limit. */
function numberProblems(kind, raw) {
  const bad = [];
  const huge = [];
  const test = (label, v) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) bad.push(label);
    else if (Math.abs(v) > COORD_LIMIT) huge.push(label);
  };
  if (kind === 'rect' || kind === 'grid') {
    for (const f of RECT_FIELDS) test(f, raw[f]);
    if (kind === 'grid') test('cellSize', raw.cellSize);
  }
  if (kind === 'point' || kind === 'decor') {
    test('x', raw.x);
    test('y', raw.y);
  }
  if (kind === 'decor' && raw.scale !== undefined) test('scale', raw.scale);
  const rings = [];
  if (Array.isArray(raw.points) && kind !== 'point') rings.push(['points', raw.points]);
  if (Array.isArray(raw.holes)) raw.holes.forEach((h, i) => rings.push([`holes[${i}]`, h]));
  if (raw.road && Array.isArray(raw.road.path)) {
    rings.push(['road.path', raw.road.path]);
    test('road.width', raw.road.width);
  }
  for (const [name, ring] of rings) {
    ring.forEach((p, i) => {
      test(`${name}[${i}].x`, p?.x);
      test(`${name}[${i}].y`, p?.y);
    });
  }
  return { bad, huge };
}

export const checks = [
  {
    id: 'schema.shape',
    run(ctx) {
      const out = [];
      const m = ctx.model;
      if (typeof m.mapId !== 'string' || m.mapId === '') out.push(makeFinding('schema.shape', 'mapId must be a non-empty string', { subject: { kind: 'map' }, suggest: { text: 'set a lower-case map id such as "ashen_hamlet"' } }));
      if (typeof m.name !== 'string' || m.name.trim() === '') out.push(makeFinding('schema.shape', 'the map needs a non-empty name', { subject: { kind: 'map' }, suggest: { text: 'the display name shown in game, e.g. "Ashen Hamlet"' } }));
      if (typeof m.navMeshPadding !== 'number' || !Number.isFinite(m.navMeshPadding) || m.navMeshPadding < 0) {
        out.push(makeFinding('schema.shape', `navMeshPadding must be a number >= 0 (got ${JSON.stringify(m.navMeshPadding)})`, { subject: { kind: 'map' }, data: { navMeshPadding: m.navMeshPadding ?? null }, suggest: { text: 'use 10 (the actor radius the navmesh keeps around obstacles)' } }));
      }
      return out;
    },
  },
  {
    id: 'schema.mapid',
    run(ctx) {
      const out = [];
      const id = ctx.model.mapId;
      if (typeof id === 'string' && id !== '') {
        const res = checkMapId(id);
        if (!res.ok) out.push(makeFinding('schema.mapid', `mapId ${q(id)} is not a valid map id: ${res.reason}`, { subject: { kind: 'map', name: id } }));
        if (ctx.mapId && id !== ctx.mapId) {
          out.push(makeFinding('schema.mapid', `mapId ${q(id)} differs from the map folder name ${q(ctx.mapId)}: the server names a map by its file, the meta feature overrides it`, { subject: { kind: 'map', name: id }, suggest: { text: `set mapId to "${ctx.mapId}"` } }));
        }
      }
      return out;
    },
  },
  {
    id: 'schema.id_missing',
    run(ctx) {
      const out = [];
      for (const { kind, raw, index } of idShapes(ctx.model)) {
        if (typeof raw?.id !== 'string' || raw.id === '') {
          out.push(makeFinding('schema.id_missing', `${kind} #${index}${raw?.name ? ` ${q(raw.name)}` : ''} has no id`, { subject: { kind: kind === 'group' ? 'map' : kind, index, ...(raw?.name ? { name: raw.name } : {}) }, location: anchor(kind, raw ?? {}) }));
        }
      }
      return out;
    },
  },
  {
    id: 'schema.id_duplicate',
    run(ctx) {
      const out = [];
      const seen = new Map();
      for (const { kind, raw, index } of idShapes(ctx.model)) {
        if (typeof raw?.id !== 'string' || raw.id === '') continue;
        const first = seen.get(raw.id);
        if (first) {
          out.push(
            makeFinding('schema.id_duplicate', `id ${raw.id} is used by ${first.kind} #${first.index} and by ${kind} #${index}`, {
              subject: subjectOf(kind, raw, index),
              location: anchor(kind, raw),
              data: { firstKind: first.kind, firstIndex: first.index },
              suggest: { text: 'ids must be unique across all shape arrays (edits by id would hit the wrong shape)' },
            }),
          );
        } else seen.set(raw.id, { kind, index });
      }
      return out;
    },
  },
  {
    id: 'schema.number_invalid',
    run(ctx) {
      const out = [];
      if (typeof ctx.model.navMeshPadding === 'number' && !Number.isFinite(ctx.model.navMeshPadding)) {
        out.push(makeFinding('schema.number_invalid', 'navMeshPadding is not finite', { subject: { kind: 'map' } }));
      }
      for (const { kind, raw, index } of idShapes(ctx.model)) {
        if (kind === 'group' || !raw) continue;
        const { bad, huge } = numberProblems(kind, raw);
        if (bad.length > 0) {
          out.push(
            makeFinding('schema.number_invalid', `${kind}${raw.name ? ` ${q(raw.name)}` : ` #${index}`}: ${bad.slice(0, 4).join(', ')}${bad.length > 4 ? ` (+${bad.length - 4} more)` : ''} is not a finite number`, {
              subject: subjectOf(kind, raw, index),
              location: anchor(kind, raw),
              data: { fields: bad.slice(0, 12) },
            }),
          );
        }
        if (huge.length > 0) {
          out.push(
            makeFinding('schema.number_invalid', `${kind}${raw.name ? ` ${q(raw.name)}` : ` #${index}`}: ${huge.slice(0, 3).join(', ')} is beyond +-${COORD_LIMIT} units`, {
              severity: 'warn',
              subject: subjectOf(kind, raw, index),
              location: anchor(kind, raw),
              data: { fields: huge.slice(0, 12) },
            }),
          );
        }
      }
      return out;
    },
  },
  {
    id: 'schema.grid_walls',
    run(ctx) {
      const out = [];
      ctx.model.grids.forEach((g, index) => {
        const subject = subjectOf('grid', g, index);
        const location = anchor('grid', g);
        if (!(typeof g.cellSize === 'number' && g.cellSize >= 1)) {
          out.push(makeFinding('schema.grid_walls', `grid ${g.name ? q(g.name) : `#${index}`} needs cellSize >= 1 (got ${JSON.stringify(g.cellSize)})`, { subject, location }));
          return;
        }
        const { cols, rows } = gridDimensions(g);
        if (!Array.isArray(g.walls) || g.walls.length !== cols * rows) {
          out.push(
            makeFinding('schema.grid_walls', `grid ${g.name ? q(g.name) : `#${index}`}: walls has ${Array.isArray(g.walls) ? g.walls.length : 'no'} entries but ${cols}x${rows} = ${cols * rows} cells are needed (missing ones count as floor)`, {
              subject,
              location,
              data: { cols, rows, walls: Array.isArray(g.walls) ? g.walls.length : null },
            }),
          );
        }
        if (g.width % g.cellSize !== 0 || g.height % g.cellSize !== 0) {
          out.push(makeFinding('schema.grid_walls', `grid ${g.name ? q(g.name) : `#${index}`}: size ${g.width}x${g.height} is not a multiple of cellSize ${g.cellSize}`, { severity: 'warn', subject, location, data: { cols, rows } }));
        }
      });
      return out;
    },
  },
  {
    id: 'schema.obstacle_flag',
    run(ctx) {
      const out = [];
      for (const shape of ctx.shapes) {
        if (shape.kind === 'bakedObstacle') continue;
        const isObstacle = shape.kind === 'rect' || shape.kind === 'polygon' || shape.kind === 'grid';
        const isDecor = shape.kind === 'decor'; // a decor object takes passable and shootThrough (an explicit false is meaningful there), not invisible
        const label = `${shape.kind}${shape.name ? ` ${q(shape.name)}` : ` #${shape.orderIndex}`}`;
        for (const flag of OBSTACLE_FLAGS) {
          const v = shape.raw?.[flag];
          if (v === undefined) continue;
          const subject = subjectOf(shape.kind, shape.raw, shape.orderIndex);
          const location = shape.point ?? centreOfPoints(shape.polygon);
          if (typeof v !== 'boolean') {
            out.push(makeFinding('schema.obstacle_flag', `${label}: "${flag}" must be true or false (got ${q(JSON.stringify(v))}): anything else is ignored, so the ${isDecor ? 'object' : 'obstacle'} would not be ${flag === 'invisible' ? 'hidden' : 'flagged'}`, { subject, location, data: { flag, value: v ?? null }, suggest: { text: `write ${flag} as a JSON boolean, or remove it (shape.set with null)` } }));
          } else if (!isObstacle && v === true && !(isDecor && flag !== 'invisible')) {
            out.push(makeFinding('schema.obstacle_flag', `${label}: "${flag}" has no effect on a ${shape.kind} (the obstacle flags belong to rects, polygons and grids)`, { severity: 'warn', subject, location, data: { flag }, suggest: { text: 'remove the flag (shape.set with null)' } }));
          }
        }
      }
      return out;
    },
  },
  {
    // the data shape of a decor object (10_contract.md section 1): a type, a scale within 0.6 .. 1.6, a flip that is a boolean, a colour written #rrggbb;
    // its coordinates are schema.number_invalid, passable / shootThrough are schema.obstacle_flag, the type against the registry is decor.type_unknown
    id: 'schema.decor',
    run(ctx) {
      const out = [];
      ctx.model.decor.forEach((d, index) => {
        const label = `decor ${d.name ? q(d.name) : `#${index}`}`;
        const subject = subjectOf('decor', d, index);
        const location = anchor('decor', d);
        const bad = (message, data, text) => out.push(makeFinding('schema.decor', `${label}: ${message}`, { subject, location, data, suggest: { text } }));
        if (typeof d.type !== 'string' || d.type.trim() === '') bad(`has no type (got ${JSON.stringify(d.type ?? null)})`, { field: 'type' }, 'give it a decor type id such as "haystack" (query <map> decor lists them), or delete it');
        if (d.scale !== undefined && !isDecorScale(d.scale)) {
          bad(`scale must be a number from ${DECOR_SCALE_MIN} to ${DECOR_SCALE_MAX} (got ${JSON.stringify(d.scale)})`, { field: 'scale', value: d.scale ?? null }, 'fix it with shape.set { fields: { scale } } (1 or null removes it)');
        }
        if (d.flip !== undefined && typeof d.flip !== 'boolean') bad(`flip must be true or false (got ${JSON.stringify(d.flip)})`, { field: 'flip' }, 'fix it with shape.set { fields: { flip: true } } (null removes it)');
        if (d.color !== undefined && !(typeof d.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(d.color))) bad(`colour must be written #rrggbb (got ${JSON.stringify(d.color)})`, { field: 'color' }, 'write the intended colour as a six-digit hex colour such as "#b78c52"');
      });
      return out;
    },
  },
  {
    id: 'schema.color_format',
    run(ctx) {
      const out = [];
      for (const shape of ctx.shapes) {
        const c = shape.raw?.color;
        if (c === undefined || c === null || c === '') continue;
        if (!isHexColor(c)) {
          out.push(
            makeFinding('schema.color_format', `${shape.kind}${shape.name ? ` ${q(shape.name)}` : ` #${shape.orderIndex}`}: colour ${q(String(c))} is not a hex colour (#rgb, #rrggbb or #rrggbbaa)`, {
              subject: subjectOf(shape.kind, shape.raw, shape.orderIndex),
              location: shape.point ?? centreOfPoints(shape.polygon),
              suggest: { text: 'write colours as hex, e.g. "#5a463a"' },
            }),
          );
        }
      }
      return out;
    },
  },
  {
    id: 'schema.coord_not_integer',
    run(ctx) {
      const out = [];
      for (const { kind, raw, index } of idShapes(ctx.model)) {
        if (kind === 'group' || kind === 'bakedObstacle' || !raw) continue;
        const frac = [];
        const test = (label, v) => {
          if (typeof v === 'number' && Number.isFinite(v) && !Number.isInteger(v)) frac.push(label);
        };
        if (kind === 'rect' || kind === 'grid') for (const f of RECT_FIELDS) test(f, raw[f]);
        if (kind === 'point' || kind === 'decor') {
          test('x', raw.x);
          test('y', raw.y);
        }
        if (Array.isArray(raw.points) && kind !== 'point') raw.points.forEach((p, i) => (test(`points[${i}].x`, p?.x), test(`points[${i}].y`, p?.y)));
        if (frac.length > 0) {
          out.push(
            makeFinding('schema.coord_not_integer', `${kind}${raw.name ? ` ${q(raw.name)}` : ` #${index}`}: ${frac.length} coordinate(s) are not whole numbers (e.g. ${frac[0]})`, {
              subject: subjectOf(kind, raw, index),
              location: anchor(kind, raw),
              data: { count: frac.length },
              suggest: { text: 'authored geometry uses whole numbers; round the coordinates' },
            }),
          );
        }
      }
      return out;
    },
  },
  {
    id: 'schema.padding',
    run(ctx) {
      const p = ctx.model.navMeshPadding;
      if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p === KNOWN_PADDING) return [];
      return [makeFinding('schema.padding', `navMeshPadding is ${p}, the convention is ${KNOWN_PADDING} (it is the actor radius: every obstacle and the territory edge are inset by it)`, { subject: { kind: 'map' }, data: { navMeshPadding: p, conventional: KNOWN_PADDING } })];
    },
  },
  {
    id: 'schema.kind_empty',
    run(ctx) {
      const out = [];
      const test = (kind, list) => {
        list.forEach((raw, index) => {
          if (typeof raw.kind !== 'string' || raw.kind.trim() === '') {
            out.push(makeFinding('schema.kind_empty', `${kind} ${raw.name ? q(raw.name) : `#${index}`} has no kind`, { subject: subjectOf(kind, raw, index), location: anchor(kind, raw) }));
          }
        });
      };
      test('zone', ctx.model.zones);
      test('point', ctx.model.points);
      return out;
    },
  },
  {
    id: 'schema.unknown_field',
    run(ctx) {
      const keys = Object.keys(ctx.extras ?? {}).sort();
      if (keys.length === 0) return [];
      return [makeFinding('schema.unknown_field', `unknown top-level key(s) kept untouched: ${keys.join(', ')}`, { subject: { kind: 'map' }, data: { keys } })];
    },
  },
  {
    id: 'schema.group_dangling',
    run(ctx) {
      const out = [];
      const ids = new Set();
      for (const { raw } of idShapes(ctx.model)) if (typeof raw?.id === 'string') ids.add(raw.id);
      const groups = new Set(ctx.model.groups.map((g) => g.id));
      ctx.model.groups.forEach((g, index) => {
        const missing = (g.memberIds ?? []).filter((id) => !ids.has(id));
        if (missing.length > 0) out.push(makeFinding('schema.group_dangling', `group ${g.name ? q(g.name) : `#${index}`} lists ${missing.length} member id(s) that do not exist`, { subject: { kind: 'map', id: g.id, index }, data: { missing: missing.slice(0, 10) } }));
      });
      for (const shape of ctx.shapes) {
        const gid = shape.raw?.groupId;
        if (gid !== undefined && !groups.has(gid)) out.push(makeFinding('schema.group_dangling', `${shape.kind} ${shape.name ? q(shape.name) : `#${shape.orderIndex}`} points to a group that does not exist`, { subject: subjectOf(shape.kind, shape.raw, shape.orderIndex), data: { groupId: gid } }));
      }
      return out;
    },
  },
  {
    id: 'schema.limits',
    run(ctx, opts) {
      const out = [];
      const m = ctx.model;
      const lim = opts.limits;
      const obstacles = m.obstacleRects.length + m.obstaclePolygons.length + m.grids.length;
      if (obstacles > lim.obstacles) out.push(makeFinding('schema.limits', `${obstacles} obstacle shapes (more than ${lim.obstacles}): bake time and file size grow with them`, { subject: { kind: 'map' }, data: { obstacles, limit: lim.obstacles } }));
      // decor: an error above the limit (the map file and every tool pass over all of them), a warning when it gets close; the ones that stop walking are holes in the navmesh the server triangulates at startup
      const decor = m.decor.length;
      if (decor > lim.decor) out.push(makeFinding('schema.limits', `${decor} decor objects (more than ${lim.decor}): use fewer, larger props`, { severity: 'error', subject: { kind: 'map' }, data: { decor, limit: lim.decor } }));
      else if (decor > lim.decorWarn) out.push(makeFinding('schema.limits', `${decor} decor objects (the limit is ${lim.decor}, this is more than ${lim.decorWarn}): use fewer, larger props`, { subject: { kind: 'map' }, data: { decor, limit: lim.decor, warnAbove: lim.decorWarn } }));
      const blocking = ctx.blockers.filter((b) => b.kind === 'decor').length;
      if (blocking > lim.blockingDecor) out.push(makeFinding('schema.limits', `${blocking} decor objects stop walking (more than ${lim.blockingDecor}): each is a hole in the navmesh; make most of them walk-through`, { subject: { kind: 'map' }, data: { blockingDecor: blocking, limit: lim.blockingDecor } }));
      return out;
    },
  },
];
