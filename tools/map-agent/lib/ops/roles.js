// Role words: the fixed vocabulary of the inert `role` field that composite ops stamp on the shapes they make
// (a wall piece is role "wall", a doorway marker "entrance", the paved square "plaza" ...).
//
// A role is just a string field on the shape (invisible to the server and the clients: the compiled files keep only name + kind),
// so selectors already reach it: { "tag": "ashen", "has": { "role": "entrance" } }. The reference sugar makes it short:
//
//   "@ashen.entrance"   the members of the alias / feature `ashen` whose role is "entrance"
//   "@ashen.gates"      the plural works too (every trailing "s" is dropped): role "gate"
//   as a point: the mean of their reference points; as a bounding box: their bounds; as a shape: their outlines
//
// The list is FIXED here (refs.js and registry.js read it; a test checks every op's declared `roles` against it). A new word is a
// change to this file only, made by the lead of the round, never by the op that wants it.

export const ROLE_WORDS = Object.freeze([
  // structures
  'wall', 'gate', 'door', 'tower', 'fence', 'post', 'building', 'room', 'corridor', 'floor', 'interior', 'entrance', 'ground', 'plaza', 'street', 'ruin',
  // water
  'shore', 'water', 'deep', 'bank', 'crossing', 'ford', 'bridge', 'island', 'obstacle',
  // generators (scatter, paint, camps)
  'scatter', 'patch', 'camp', 'rim', 'halo',
  // vegetation (the `word` of each row of the editor core table VEGETATION_KINDS)
  'forest', 'bushes',
  // the parchment look (hole.add): what a Hole is for
  'recess', 'window', 'yard',
]);

const ROLE_SET = new Set(ROLE_WORDS);

/**
 * The role a reference property word stands for: "entrance" -> "entrance", "gates" -> "gate"; null when it is no role word.
 * @param {string} word
 * @returns {string|null}
 */
export function roleOfWord(word) {
  if (ROLE_SET.has(word)) return word;
  if (word.length > 2 && word.endsWith('s') && ROLE_SET.has(word.slice(0, -1))) return word.slice(0, -1);
  return null;
}
