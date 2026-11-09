// Round 1 editing ops: select, shape.set / move / rotate / duplicate / delete / reorder, note. They work on shapes
// chosen by a TARGET ("@alias", a shape id, a selector, or an array of those; see selectors.js). Baked obstacles are
// derived data and are refused (OPS-014). Every edit mutates the live shape object IN PLACE (never rebuilt from a
// whitelist), so unknown fields (tags, polygon-vertex extras, road.path ...) always survive.
//
// Relative edits (move dx/dy, rotate deg, duplicate) are NOT idempotent when they target shapes the batch itself
// does not recreate: re-applying such a batch moves them again. Inside a batch, target @alias of a creating op (it is
// recreated fresh on every re-run) or use the absolute forms (move { to }, shape.set).

import { OPS_CODES } from '../codes.js';
import { checkPoint } from '../points.js';
import { translateShape, rotateShape, meanReference } from '../transform.js';
import { emitCopy } from '../clone.js';
import { applyOrder, ORDER_FORMS } from '../order.js';
import { isProtectedField, jsonClone } from '../util.js';
import { isHexColor } from '../../kernel/color.js';
import { drawnOnlyFlags, MAX_HEIGHT_CM, DEPTH_RANGE } from '../../kernel/look.js';
import { OBSTACLE_FLAGS } from '../../doc/shapes.js';
import { DECOR_SCALE_MIN, DECOR_SCALE_MAX, isDecorScale, decorColor } from '../../decor/registry.js';
import * as P from '../params.js';
import { MATERIALS_GONE } from '../../cli/schema.js';
import { LOOK_CODES } from '../codes.look.js';
import { lookFlagsOf } from '../lookFlags.js';

/** The shape kinds that are ground paint (a road is a colour zone with a width): they have a colour and no material. */
const GROUND_KINDS = ['colorZone', 'road'];

/** The parchment-look fields of an obstacle that shape.set understands instead of storing them as they come. */
const LOOK_FIELDS = ['heightCm', 'depthCm', 'drawnOnly'];

const TARGET_DOC = 'Which shapes: "@alias", a shape id, a selector object ({"kind":"zone","name":"Camp A"}), or an array of those.';

const ids = (shapes) => shapes.map((s) => s.id);

/** The fields of a decor object that shape.set understands instead of storing them as they come (everything else is inert data). */
const DECOR_FIELDS = new Set(['type', 'scale', 'flip', 'passable', 'shootThrough']);

/**
 * shape.set on one decor object: `type` must be a registry id, `scale` a number within 0.6 .. 1.6 (stored rounded to 2 decimals, and not at all at 1), `flip`
 * true (false / null remove it), `passable` / `shootThrough` an explicit boolean that is stored only when it differs from the default of the (new) type
 * (null removes the override). The same "write the key only when it means something" rule the map file has.
 */
function setDecorFields(ctx, s, fields) {
  const raw = s.raw;
  if (typeof raw.color === 'string') raw.color = decorColor(raw.color); // (fields.color was stored as it came by the generic loop)
  if (fields.type !== undefined) {
    if (fields.type === null) ctx.fail(OPS_CODES.E_PARAM, 'fields.type: a decor object must keep its type', { where: { kind: 'decor', id: s.id } });
    ctx.resolveDecorType(fields.type, 'fields.type');
    raw.type = fields.type;
  }
  if (fields.scale !== undefined) {
    if (fields.scale === null) delete raw.scale;
    else {
      if (!isDecorScale(fields.scale)) {
        ctx.fail(OPS_CODES.E_PARAM, `fields.scale: expected a number from ${DECOR_SCALE_MIN} to ${DECOR_SCALE_MAX} (or null), got ${JSON.stringify(fields.scale)}`, { where: { kind: 'decor', id: s.id } });
      }
      const scale = Math.round(fields.scale * 100) / 100;
      if (scale === 1) delete raw.scale;
      else raw.scale = scale;
    }
  }
  if (fields.flip !== undefined) {
    if (fields.flip === true) raw.flip = true;
    else delete raw.flip;
  }
  const flags = ['passable', 'shootThrough'].filter((f) => fields[f] !== undefined);
  if (flags.length > 0) {
    const type = ctx.resolveDecorType(raw.type, 'fields.type'); // the defaults to compare with: those of the type the object has now
    for (const flag of flags) {
      if (fields[flag] === null || fields[flag] === type[flag]) delete raw[flag];
      else raw[flag] = fields[flag];
    }
  }
}

/** shape.set on an obstacle: heightCm / depthCm as given (null removes), drawnOnly true = passable + shootThrough, false or null = neither. Validated before (lookFlagsOf). */
function setLookFields(s, fields) {
  const raw = s.raw;
  for (const key of ['heightCm', 'depthCm']) {
    if (fields[key] === undefined) continue;
    if (fields[key] === null) delete raw[key];
    else raw[key] = fields[key];
  }
  if (fields.drawnOnly === true) {
    Object.assign(raw, drawnOnlyFlags());
  } else if (fields.drawnOnly === false || fields.drawnOnly === null) {
    delete raw.passable;
    delete raw.shootThrough;
  }
}

export const editOps = [
  {
    name: 'select',
    kind: 'select',
    summary: 'Name a set of existing shapes so later ops can refer to them as "@name" (changes nothing).',
    description: 'Selector keys (all combine with AND): kind, ids, name, nameMatch (regex), tag (feature tag), group, color, has {field: value}, bbox {minX,minY,maxX,maxY,mode}, near {x,y,r}, within <ShapeSpec>, not <selector>, limit. The result is in painter order.',
    params: { selector: P.target(TARGET_DOC, { required: true }) },
    example: { op: 'select', as: 'camps', selector: { kind: 'zone' } },
    run(ctx, p) {
      const shapes = ctx.select(p.selector, 'selector');
      if (shapes.length === 0) ctx.warn(OPS_CODES.W_EMPTY_SELECTION, 'the selector matched no shape', { hint: 'check kind / name / tag; later ops that use this alias will fail' });
      return { targets: ids(shapes), summary: `selected ${shapes.length} shape(s)` };
    },
  },

  {
    name: 'shape.set',
    kind: 'edit',
    summary: 'Set fields on shapes: name, color, kind, a decor object\'s type / scale / flip, the obstacle and decor flags, the look fields heightCm / depthCm / drawnOnly, or any other field (null removes a field).',
    description:
      'Decor objects (kind "decor"): fields.type is an id of the decor registry (query <map> decor; OPS-187), fields.scale a number 0.6 .. 1.6 (1 or null = the type\'s own size), fields.flip true (false / null = not mirrored), fields.color the intended colour, fields.passable / fields.shootThrough true or false to override the type (stored only when they differ from the type\'s default; null = follow the type again). Select a family with {"kind":"decor","has":{"type":"bush"}} or a tag. ' +
      'Ground colour: fields.color on colour zones and roads (a ground zone is a polygon and a colour; fields.material is refused on them: materials are gone, see query <map> palette for the named colours). Select a whole family with nameMatch or has, e.g. target {"kind":["colorZone","road"],"nameMatch":"^Meadow \\\\d+$"} and recolour it in one go. ' +
      'fields.feather (px, 0..255) and fields.edge (0..1.2) tune the watercolour edge of colour zones and roads (null = not set again: the client picks them from the colour; query <map> palette lists the recommended values); this is also how to tune the zones that settlement ground, plaza, streets, lakes, rivers and camp paint made. ' +
      'fields.height (cm, -2000..2000, default 0; > 0 raised rock / cliff that casts a shadow, < 0 descent / pit / sea shaded inside) and fields.order (integer -1000..1000, default 0: the paint-order tie-breaker of zones of one height; zones are painted by height, then order, then list position) give colour zones and roads relief (null = back to 0). On colour zones `height` is the relief, not geometry; the op parameter of the same number on the creating ops is zoneOrder. ' +
      'Protected (refused): id, groupId and every geometry field (points, x, y, centerX/Y, width, height (except on colour zones and roads: there it is the relief), rotationDeg, cellSize, walls, holes, road): use shape.move / shape.rotate, or re-create the shape. Renaming a zone/point that existed before the batch needs confirmRename: true. The obstacle flags invisible, passable and shootThrough (rect, polygon, grid; a decor object takes passable and shootThrough) take true, false or null (removes): invisible hides an obstacle from the client files while it keeps blocking; passable removes it from the navmesh (you can walk through it); shootThrough removes it from line of sight (shots and sight pass). ' +
      'Parchment look (rects, polygons, grids): fields.heightCm is the drawn height in whole centimetres 1..' + MAX_HEIGHT_CM + ' (not on a Hole), fields.depthCm the floor level of a Hole ' + DEPTH_RANGE.min + '..' + DEPTH_RANGE.max + ' (kind Hole only; negative = a pit), fields.drawnOnly true stores passable and shootThrough (a picture that blocks nothing), false or null removes both; null removes heightCm / depthCm. A wrong value or shape is OPS-190, drawnOnly against an explicit flag OPS-191. `height` stays the protected geometry key of rects: the drawn height is heightCm.',
    params: {
      target: P.target(TARGET_DOC, { required: true }),
      fields: { type: 'object', additionalProperties: true, required: true, description: 'Fields to set, e.g. { "color": "#333333", "name": "Dry meadow" }. null deletes the field (not name/kind of zones and points).' },
      confirmRename: P.confirmRename(),
    },
    check: (p, path, errors) => {
      if (Object.keys(p.fields).length === 0) errors.push({ path: `${path}.fields`, message: 'give at least one field to set' });
      for (const flag of OBSTACLE_FLAGS) {
        const v = p.fields[flag];
        if (v !== undefined && v !== null && typeof v !== 'boolean') errors.push({ path: `${path}.fields.${flag}`, message: `expected true, false or null (removes the flag), got ${JSON.stringify(v)}` });
      }
      for (const key of ['heightCm', 'depthCm']) {
        const v = p.fields[key];
        if (v !== undefined && v !== null && !Number.isInteger(v)) errors.push({ path: `${path}.fields.${key}`, message: `expected a whole number of centimetres or null (removes it), got ${JSON.stringify(v)}` });
      }
      for (const key of ['feather', 'edge', 'height', 'order']) {
        const v = p.fields[key];
        const problem = v === undefined || v === null ? null : P.groundEdgeProblem(key, v);
        if (problem) errors.push({ path: `${path}.fields.${key}`, message: `${problem} (or null: removes it)` });
      }
      const only = p.fields.drawnOnly;
      if (only !== undefined && only !== null && typeof only !== 'boolean') errors.push({ path: `${path}.fields.drawnOnly`, message: `expected true, false or null (removes passable and shootThrough), got ${JSON.stringify(only)}` });
    },
    example: { op: 'shape.set', as: 'styled', target: { kind: 'zone', limit: 1 }, fields: { color: '#8a6a45' } },
    run(ctx, p) {
      const shapes = ctx.select(p.target, 'target', { editable: true, allowEmpty: false });
      const allGround = shapes.every((s) => GROUND_KINDS.includes(s.kind)); // `height` is the relief of a colour zone / road, the size of a rect / grid
      for (const key of Object.keys(p.fields)) {
        if (isProtectedField(key, allGround ? 'colorZone' : undefined)) ctx.fail(OPS_CODES.E_PROTECTED, `fields.${key}: "${key}" is identity/geometry and cannot be set`, { hint: key === 'height' ? "the drawn height of an obstacle in the parchment look is heightCm (a rect's own height is geometry: re-create the rect)" : 'position: shape.move / shape.rotate; geometry: re-create the shape with its creating op' });
      }
      if ('material' in p.fields && shapes.some((s) => GROUND_KINDS.includes(s.kind))) ctx.fail(OPS_CODES.E_PARAM, `fields.material: ${MATERIALS_GONE}`);
      const tuned = ['feather', 'edge', 'height', 'order'].filter((f) => p.fields[f] !== undefined);
      if (tuned.length > 0) {
        const wrong = shapes.find((s) => !GROUND_KINDS.includes(s.kind));
        if (wrong) ctx.fail(OPS_CODES.E_PARAM, `fields.${tuned[0]}: feather, edge, height and order tune the watercolour edge and the relief of ground colour zones and roads, not of a ${wrong.kind}`, { hint: 'target colour zones and roads only, e.g. {"kind":["colorZone","road"],"nameMatch":"..."}', where: { kind: wrong.kind, id: wrong.id, name: wrong.name } });
      }
      const flagged = OBSTACLE_FLAGS.filter((f) => p.fields[f] !== undefined);
      if (flagged.length > 0) {
        // passable and shootThrough also override the type of a decor object; invisible is for obstacles only
        const takes = (s) => s.kind === 'rect' || s.kind === 'polygon' || s.kind === 'grid' || (s.kind === 'decor' && !flagged.includes('invisible'));
        const wrong = shapes.find((s) => !takes(s));
        if (wrong) ctx.fail(OPS_CODES.E_PARAM, `fields.${flagged[0]}: the obstacle flags (${OBSTACLE_FLAGS.join(', ')}) belong to rects, polygons and grids, not to a ${wrong.kind}${wrong.kind === 'decor' ? '; a decor object takes passable and shootThrough only' : ''}`, { hint: 'target obstacles only, e.g. {"kind":"polygon","tag":"..."}', where: { kind: wrong.kind, id: wrong.id, name: wrong.name } });
      }
      const looked = LOOK_FIELDS.filter((f) => p.fields[f] !== undefined);
      if (looked.length > 0) {
        const wrong = shapes.find((s) => !(s.kind === 'rect' || s.kind === 'polygon' || s.kind === 'grid'));
        if (wrong) ctx.fail(looked[0] === 'drawnOnly' ? OPS_CODES.E_PARAM : LOOK_CODES.E_RANGE, `fields.${looked[0]}: the look fields (${LOOK_FIELDS.join(', ')}) belong to rects, polygons and grids, not to a ${wrong.kind}`, { hint: 'target obstacles only, e.g. {"kind":"polygon","tag":"..."}', where: { kind: wrong.kind, id: wrong.id, name: wrong.name } });
        // validated per shape against the kind it will have (a kind set in the same call counts)
        for (const s of shapes) {
          const kind = typeof p.fields.kind === 'string' ? p.fields.kind : s.raw.kind;
          lookFlagsOf(ctx, { heightCm: p.fields.heightCm ?? undefined, depthCm: p.fields.depthCm ?? undefined, drawnOnly: p.fields.drawnOnly === true, passable: p.fields.passable, shootThrough: p.fields.shootThrough, invisible: p.fields.invisible }, { kind, rel: 'fields.' });
        }
      }
      for (const s of shapes) {
        for (const [key, value] of Object.entries(p.fields)) {
          if (LOOK_FIELDS.includes(key) && s.kind !== 'decor') continue; // below
          if (s.kind === 'decor' && DECOR_FIELDS.has(key)) continue; // below
          if (value === null) {
            if ((s.kind === 'zone' || s.kind === 'point') && (key === 'name' || key === 'kind')) ctx.fail(OPS_CODES.E_PARAM, `fields.${key}: a ${s.kind} must keep its ${key}`, { where: { kind: s.kind, id: s.id, name: s.name } });
            delete s.raw[key];
            continue;
          }
          if ((key === 'name' || key === 'kind') && typeof value !== 'string') ctx.fail(OPS_CODES.E_PARAM, `fields.${key}: expected a string`);
          if (key === 'color' && !isHexColor(value)) ctx.fail(OPS_CODES.E_PARAM, `fields.color: expected a hex colour like "#6f8a45", got ${JSON.stringify(value)}`);
          s.raw[key] = jsonClone(value);
        }
        if (s.kind === 'decor') setDecorFields(ctx, s, p.fields);
        else setLookFields(s, p.fields);
      }
      return { targets: ids(shapes), summary: `set ${Object.keys(p.fields).join(', ')} on ${shapes.length} shape(s)` };
    },
  },

  {
    name: 'shape.move',
    kind: 'edit',
    summary: 'Move shapes by (dx, dy), or so that their reference point lands on "to". All kinds; roads move points AND road.path.',
    description: 'Reference point: a point\'s own position, a rect/grid centre, the centroid of any other outline; several targets use the mean of their reference points and move rigidly. Distances are rounded to whole numbers.',
    params: {
      target: P.target(TARGET_DOC, { required: true }),
      dx: { type: 'number', description: 'Shift along x (world units, +x = right).' },
      dy: { type: 'number', description: 'Shift along y (+y = down on screen).' },
      to: P.point('Absolute form: the shapes are moved so their reference point lands here.'),
    },
    check: (p, path, errors) => {
      if (p.to !== undefined && (p.dx !== undefined || p.dy !== undefined)) errors.push({ path, message: 'give either "to" or "dx"/"dy", not both' });
      else if (p.to === undefined && p.dx === undefined && p.dy === undefined) errors.push({ path, message: 'give "dx"/"dy" or "to"' });
    },
    example: { op: 'shape.move', as: 'moved', target: { kind: 'rect', limit: 1 }, dx: 50, dy: -20 },
    run(ctx, p) {
      const shapes = ctx.select(p.target, 'target', { editable: true, allowEmpty: false });
      let dx;
      let dy;
      if (p.to !== undefined) {
        const to = ctx.point(p.to, 'to');
        const ref = meanReference(shapes);
        dx = Math.round(to.x - ref.x);
        dy = Math.round(to.y - ref.y);
      } else {
        dx = Math.round(p.dx ?? 0);
        dy = Math.round(p.dy ?? 0);
      }
      for (const s of shapes) translateShape(s.raw, s.kind, dx, dy);
      return { targets: ids(shapes), summary: `moved ${shapes.length} shape(s) by (${dx}, ${dy})` };
    },
  },

  {
    name: 'shape.rotate',
    kind: 'edit',
    summary: 'Rotate shapes by deg degrees (clockwise on screen) around a pivot. Polygons turn their vertices; rects/grids orbit and turn rotationDeg.',
    description: 'Pivot "centroid" (default) = the mean reference point of the targets (the shape\'s own centre for one target), or any point / @alias. rect/grid rotationDeg is a whole number: a fractional result is rounded (warning OPS-103). Roads rotate points AND road.path.',
    params: {
      target: P.target(TARGET_DOC, { required: true }),
      deg: { type: 'number', required: true, description: 'Angle in degrees, clockwise on screen (y down).' },
      pivot: { type: 'any', description: '"centroid" (default), [x, y], {x, y} or "@alias".' },
    },
    check: (p, path, errors) => {
      if (p.pivot !== undefined && p.pivot !== 'centroid') checkPoint(p.pivot, `${path}.pivot`, errors);
    },
    example: { op: 'shape.rotate', as: 'turned', target: { kind: 'rect', limit: 1 }, deg: 30 },
    run(ctx, p) {
      const shapes = ctx.select(p.target, 'target', { editable: true, allowEmpty: false });
      const pivot = p.pivot === undefined || p.pivot === 'centroid' ? meanReference(shapes) : ctx.point(p.pivot, 'pivot');
      let rounded = 0;
      for (const s of shapes) if (rotateShape(s.raw, s.kind, p.deg, pivot).roundedRotation) rounded += 1;
      if (rounded > 0) ctx.warn(OPS_CODES.W_ROT_ROUNDED, `${rounded} rect/grid rotation(s) were rounded to whole degrees`, { hint: 'use whole-degree angles for rects and grids' });
      return { targets: ids(shapes), summary: `rotated ${shapes.length} shape(s) by ${p.deg} degrees` };
    },
  },

  {
    name: 'shape.duplicate',
    kind: 'create',
    summary: 'Copy shapes count times, each copy shifted by offset (and turned by rotateStepDeg) more than the previous one.',
    description: 'Copies get fresh ids and form the feature "as". Every copy of a named shape is named with nameTemplate ({name}, {n}; n counts from 2) and made unique, for zones, points and obstacles alike. Copies of Spawn / Home points are refused (use spawn.set / home.set). For copies around a point use shape.array.',
    params: {
      target: P.target(TARGET_DOC, { required: true }),
      count: { type: 'integer', default: 1, min: 1, max: 200, description: 'Number of copies of each target.' },
      offset: { type: 'object', properties: { dx: { type: 'number' }, dy: { type: 'number' } }, description: 'Shift per copy: copy k is moved by k * offset ({ dx, dy }, default 0).' },
      rotateStepDeg: { type: 'number', default: 0, description: 'Copy k is also turned by k * this angle around its own centre.' },
      nameTemplate: { type: 'string', default: '{name} {n}', description: 'Name of copies of named shapes; must contain {n}.' },
      confirmRename: P.confirmRename(),
      order: P.order,
    },
    check: (p, path, errors) => {
      if (!p.nameTemplate.includes('{n}')) errors.push({ path: `${path}.nameTemplate`, message: 'must contain {n} so copies get distinct names' });
    },
    example: { op: 'shape.duplicate', as: 'copies', target: { kind: 'rect', limit: 1 }, count: 2, offset: { dx: 90, dy: 0 } },
    run(ctx, p) {
      const shapes = ctx.select(p.target, 'target', { editable: true, allowEmpty: false });
      if (shapes.length * p.count > ctx.createBudget) ctx.fail(OPS_CODES.E_BATCH_TOO_BIG, `${shapes.length} target(s) x ${p.count} copies is more than this batch may create`, { hint: 'duplicate fewer shapes or fewer times, or split the work into several batches' });
      const dx = Math.round(p.offset?.dx ?? 0);
      const dy = Math.round(p.offset?.dy ?? 0);
      for (let k = 1; k <= p.count; k++) {
        for (const s of shapes) emitCopy(ctx, s, { nameTemplate: p.nameTemplate, n: k + 1, dx: dx * k, dy: dy * k, rotateDeg: p.rotateStepDeg * k });
      }
    },
  },

  {
    name: 'shape.delete',
    kind: 'edit',
    summary: 'Delete shapes (and drop them from their feature group). The single Spawn can never be deleted.',
    description: 'Deleting a zone/point whose name existed before the batch needs force: true (published names are contract names). Deleting a whole feature: target "@name" or {"tag":"name"}.',
    params: {
      target: P.target(TARGET_DOC, { required: true }),
      force: { type: 'boolean', default: false, description: 'Allow deleting zones/points whose names existed before this batch.' },
    },
    example: { op: 'shape.delete', target: { kind: 'rect', limit: 1 } },
    run(ctx, p) {
      const shapes = ctx.select(p.target, 'target', { editable: true, allowEmpty: false });
      for (const s of shapes) ctx.model.removeById(s.id);
      return { targets: [], summary: `deleted ${shapes.length} shape(s)` };
    },
  },

  {
    name: 'shape.reorder',
    kind: 'edit',
    summary: 'Change drawing order inside the own array of a shape: "front" (drawn last = on top), "back", an index, or above/below another shape.',
    description: 'Colour zones and roads share one array and are painted in array order (the painter algorithm), so this is how you put a path over a meadow. to: "front" | "back" | integer index | { "above": <target> } | { "below": <target> } (same array only). Creating ops take the same value as "order", so a trailing shape.reorder is not needed for new shapes.',
    params: {
      target: P.target(TARGET_DOC, { required: true }),
      to: { type: 'any', required: true, format: 'order', description: `${ORDER_FORMS}.` },
    },
    example: { op: 'shape.reorder', target: { kind: 'colorZone', limit: 1 }, to: 'front' },
    run(ctx, p) {
      const shapes = ctx.select(p.target, 'target', { editable: true, allowEmpty: false });
      applyOrder(ctx, shapes, p.to, 'to');
      return { targets: ids(shapes), summary: `reordered ${shapes.length} shape(s)` };
    },
  },

  {
    name: 'note',
    kind: 'meta',
    summary: 'A comment that changes nothing; it is returned in the apply result and written to the journal.',
    params: { text: { type: 'string', required: true, minLength: 1, maxLength: 500, description: 'The note.' } },
    example: { op: 'note', text: 'Camp A sits west of the spawn road so players meet it first.' },
    run(ctx, p) {
      return { targets: [], summary: p.text, note: p.text };
    },
  },
];
