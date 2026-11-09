// A small "Ashen-like" world for the camp tests: a blob territory, a walled hamlet stand-in, a river that ends before the territory edge (so the map stays
// connected), two tors, a Spawn near the south edge. Plain ops of the core library only (no other area's generators).

export const WASH = { op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color: '#6f8a45' };

export const WORLD = [
  WASH,
  { op: 'polygon.add', as: 'hamlet-walls', kind: 'Wall', color: '#7b7468', shape: { type: 'boolean', op: 'difference', a: [{ type: 'rect', cx: 0, cy: 900, w: 700, h: 560 }], b: [{ type: 'rect', cx: 0, cy: 900, w: 640, h: 500 }, { type: 'rect', cx: 0, cy: 1180, w: 120, h: 80 }] } },
  { op: 'polygon.add', as: 'river', kind: 'Water', color: '#35597a', shape: { type: 'strip', path: [[-1700, -300], [-800, -200], [200, -600], [1100, -300]], width: 160, smooth: true } },
  { op: 'polygon.add', as: 'tor-a', kind: 'Cliff', color: '#5b5750', shape: { type: 'blob', cx: -1100, cy: 700, rx: 220, ry: 160, roughness: 0.3, seed: 3 } },
  { op: 'polygon.add', as: 'tor-b', kind: 'Cliff', color: '#5b5750', shape: { type: 'blob', cx: 1200, cy: 1000, rx: 200, ry: 170, roughness: 0.3, seed: 4 } },
  { op: 'spawn.set', as: 'spawn', at: [0, 1500] },
];

export const NAMES = ['Ashen Camp North', 'Ashen Camp East', 'Ashen Camp West'];

export const AVOID = [
  { ref: '@hamlet-walls', margin: 400 },
  { ref: '@river', margin: 150 },
  { select: { kind: 'point' }, margin: 500 },
];

/** The camp op of the Ashen brief: three named camps, 300-450 across, 600 apart centre to centre, 400 from the hamlet walls. */
export const CAMPS = {
  op: 'camp.place',
  as: 'camps',
  size: [300, 450],
  spacing: 600,
  edgeMargin: 200,
  camps: ['Ashen Camp North', { name: 'Ashen Camp East', dir: 'E' }, { name: 'Ashen Camp West', dir: 'W' }],
  avoid: AVOID,
};

export const PAINT = {
  halo: { palette: ['#6f8a45', '#5a4d33'], width: 100 },
  clearing: { palette: ['#5a4d33', '#7a5b36'], ragged: { amp: 6, scale: 50 } },
};
