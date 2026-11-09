// The vegetation map objects (forests and bushes), as DATA: an ordinary obstacle POLYGON (MapModel.obstaclePolygons) whose `kind` is exactly one of the labels
// of VEGETATION_KINDS below. There is no vegetation array, no extra field and no per-object parameter; rects and grids are never vegetation.
//
// What the label changes (and nothing else): the polygon leaves the DRAWN walls (the baked obstacles, navmesh/bakeObstacles.js, and the client file's
// `obstacles`) and is drawn by the client as vegetation instead, from the client file key of its kind (`forests`, `bushes`; navmesh/compileVegetation.js).
// What it does NOT change: the polygon blocks like any obstacle (movement unless `passable`, shots and sight unless `shootThrough`), so relabelling an
// obstacle to "Forest" leaves the server file byte-identical. The kinds differ only in the flags they are MEANT to carry:
//
//   - Forest: none (a forest blocks walking and shots);
//   - Bushes: passable AND shootThrough (a thicket you walk and shoot through). The kind does not set them: the bushes op stores the flags on the polygon and the
//     one compile rule for obstacle flags then makes it block nothing. A Bushes polygon without them blocks like any obstacle (validation warns).
//
// THE one place the labels are spelled. The map-agent reaches it through lib/bridge/editorBridge.js; nobody writes the strings "Forest" or "Bushes" for this
// purpose anywhere else, so the editor and the toolkit cannot disagree about what a forest or a thicket is. A new kind is a new row here (and a client file key).

/** The exact `kind` label of a forest polygon (case-sensitive: "forest" or "Forest " is an ordinary obstacle with an odd label). */
export const FOREST_KIND = 'Forest';
/** The exact `kind` label of a bushes polygon (same rule: "bushes", "Bush" or "Bushes " are ordinary obstacles). */
export const BUSHES_KIND = 'Bushes';

/**
 * @typedef {object} VegetationKind
 * @property {string} kind the exact label of the obstacle polygon
 * @property {string} key the optional key of the client file that lists the merged pieces of this kind (`{ points, color }` each)
 * @property {string} word the lower-case word of the kind: the role word of its op, the stem of its validation checks
 * @property {{ passable: boolean, shootThrough: boolean }} flags the obstacle flags a polygon of this kind is meant to carry (a `true` is stored by the op)
 * @property {readonly string[]} aliases the lower-case spellings people write by mistake (matched after trimming and lower-casing the label, never the exact label)
 */

/**
 * The vegetation kinds, keyed by label, in the order their keys appear in the client file (after `decor`).
 * @type {Readonly<Record<string, Readonly<VegetationKind>>>}
 */
export const VEGETATION_KINDS = Object.freeze({
  [FOREST_KIND]: Object.freeze({
    kind: FOREST_KIND,
    key: 'forests',
    word: 'forest',
    flags: Object.freeze({ passable: false, shootThrough: false }),
    aliases: Object.freeze(['forest', 'forests']),
  }),
  [BUSHES_KIND]: Object.freeze({
    kind: BUSHES_KIND,
    key: 'bushes',
    word: 'bushes',
    flags: Object.freeze({ passable: true, shootThrough: true }),
    aliases: Object.freeze(['bush', 'bushes']),
  }),
});

/**
 * The vegetation kind of an obstacle SOURCE shape (an entry of MapModel.obstacleRects / obstaclePolygons / grids): its VEGETATION_KINDS row when it is a polygon (it
 * has `points`; a rect and a grid never do) labelled with the exact label of a kind, else null. A rect or grid that carries a label is NOT vegetation (validation
 * may name it; the compile ignores the label there).
 * @param {object} [obstacle]
 * @returns {Readonly<VegetationKind>|null}
 */
export function vegetationKind(obstacle) {
  const label = obstacle?.kind;
  if (typeof label !== 'string' || !Array.isArray(obstacle.points)) return null;
  return Object.hasOwn(VEGETATION_KINDS, label) ? VEGETATION_KINDS[label] : null;
}

/**
 * The polygons of one kind in a model: the entries of `model.obstaclePolygons` with the exact label of the row and a usable ring (an array of at least 3 points). THE one predicate
 * for "the polygons of this kind": validation, the query figures and the preview all count through it, so the numbers they show agree.
 * @param {{ obstaclePolygons?: object[] }} model
 * @param {{ kind: string }} row a VEGETATION_KINDS row
 * @returns {object[]}
 */
export function polygonsOfKind(model, row) {
  return (model?.obstaclePolygons ?? []).filter((p) => p?.kind === row.kind && Array.isArray(p.points) && p.points.length >= 3);
}

/** Whether an obstacle source shape is vegetation of any kind (see vegetationKind). */
export function isVegetation(obstacle) {
  return vegetationKind(obstacle) !== null;
}

/**
 * Whether a vegetation polygon carries exactly the `passable` / `shootThrough` its kind is meant to carry (a Bushes with both, a Forest with neither). False for anything that is
 * not vegetation. The toolkit uses it to tell "set by design" from "set by mistake" (the flags note of validate, the barriers layer of the preview).
 * @param {object} [obstacle]
 */
export function carriesKindFlags(obstacle) {
  const row = vegetationKind(obstacle);
  return row !== null && (obstacle.passable === true) === row.flags.passable && (obstacle.shootThrough === true) === row.flags.shootThrough;
}

/** Whether an obstacle source shape is a forest: a polygon labelled FOREST_KIND. */
export function isForest(obstacle) {
  return obstacle?.kind === FOREST_KIND && Array.isArray(obstacle.points);
}

/** Whether an obstacle source shape is a thicket of bushes: a polygon labelled BUSHES_KIND. */
export function isBushes(obstacle) {
  return obstacle?.kind === BUSHES_KIND && Array.isArray(obstacle.points);
}
