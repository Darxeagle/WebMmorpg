// Generates the batch of the points of interest round Dion (dion_world), with the new tools: forest.grow, rocks.mass, tree.add, lake.add, house.add ...
const fs = require('fs');
const path = require('path');
const out = path.join(__dirname, 'poi.json');
const design = JSON.parse(fs.readFileSync(path.join(__dirname, 'design.json'), 'utf8'));
const ops = [];
const add = (o) => ops.push(o);
const R = (v) => Math.round(v);

// ---- the roads of the design (to keep forests off them and to hang the new tracks on) ----
const roads = design.ops.filter((o) => o.op === 'road.add' && !String(o.as).includes('core') && !String(o.as).includes('body')).map((o) => ({ name: o.as, width: o.width, path: o.path }));
const nearestOnRoads = (p) => {
  let best = null;
  for (const r of roads) {
    for (let i = 0; i < r.path.length - 1; i++) {
      const [a, b] = [r.path[i], r.path[i + 1]];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
      const q = [a[0] + t * dx, a[1] + t * dy];
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (!best || d < best.d) best = { d, q: [R(q[0]), R(q[1])] };
    }
  }
  return best;
};
const roadRects = [];
for (const r of roads) {
  for (let i = 0; i < r.path.length - 1; i++) {
    const [a, b] = [r.path[i], r.path[i + 1]];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    roadRects.push({ type: 'rect', cx: R((a[0] + b[0]) / 2), cy: R((a[1] + b[1]) / 2), w: R(len + 160), h: r.width + 220, rot: Math.round((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI * 10) / 10 });
  }
}

// ---- places ----
const P = {
  ruins: [-2750, -2700], outpost: [1000, -3800], lake: [3750, -3100], farm: [3200, -250], mine: [-3500, 100],
  swamp: [-3000, 2900], grove: [300, 3300], bandit: [3200, 3200], pasture: [1800, 1900],
};
const ref = (px, py) => [R(-4400 + (px - 100) * 8), R(-4400 + (py - 45) * 8)];
const refs = (list) => list.map(([px, py]) => ref(px, py));
const chaikin = (pts, rounds = 2) => {
  let p = pts;
  for (let r = 0; r < rounds; r++) {
    const q = [];
    for (let i = 0; i < p.length; i++) {
      const a = p[i], b = p[(i + 1) % p.length];
      q.push([R(0.75 * a[0] + 0.25 * b[0]), R(0.75 * a[1] + 0.25 * b[1])], [R(0.25 * a[0] + 0.75 * b[0]), R(0.25 * a[1] + 0.75 * b[1])]);
    }
    p = q;
  }
  return p;
};
const scaled = (pts, k) => {
  const cx = pts.reduce((n, p) => n + p[0], 0) / pts.length;
  const cy = pts.reduce((n, p) => n + p[1], 0) / pts.length;
  return pts.map(([x, y]) => [R(cx + (x - cx) * k), R(cy + (y - cy) * k)]);
};
P.pasture = ref(830, 790);
const hash2 = (x, y) => {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
};
const vnoise = (x, y) => {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
};
const inPoly = (p, ring) => {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    if ((ring[i][1] > p[1]) !== (ring[j][1] > p[1]) && p[0] < ((ring[j][0] - ring[i][0]) * (p[1] - ring[i][1])) / (ring[j][1] - ring[i][1]) + ring[i][0]) c = !c;
  }
  return c;
};
const pointsShape = (pts) => ({ type: 'points', points: pts });
const circle = (c, r) => ({ type: 'circle', at: c, r, step: 40 });
const grounds = [];
const ground = (as, name, shape, color, extra = {}) => grounds.push({ op: 'colorZone.add', as, name, shape, color, feather: 140, edge: 0.25, ...extra });

// ---- tracks (a body and a lighter core, like the roads of the design) ----
const tracks = [];
const trackNames = [];
const track = (as, name, pts) => {
  trackNames.push(`@${as}`);
  const add = (o) => tracks.push(o);
  add({ op: 'road.add', as, name, path: pts, smooth: true, width: 110, color: '#848a5a', edge: 1, feather: 56 });
  add({ op: 'road.add', as: `${as}-core`, parent: `@${as}`, name: `${name} core`, path: pts, smooth: true, width: 58, color: '#b9a880', edge: 0, feather: 40 });
};
const spur = (to, mid) => {
  const n = nearestOnRoads(to);
  return [n.q, ...(mid ?? []), to];
};

// 1. ANCIENT RUINS (inside the loop of the great road, north-west)
{
  const [x, y] = P.ruins;
  ground('poi-ruins', 'Ancient Ruins ground', circle(P.ruins, 820), '#a39a73', { feather: 160 });
  add({ op: 'rocks.mass', as: 'ruins-base', parent: '@poi-ruins', name: 'Ruins base', seed: 91, heightCm: 110, layers: 3, cell: 110, rough: 0, smooth: 0, shape: { type: 'rect', cx: x, cy: y, w: 700, h: 700 } });
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 + 0.2;
    const r = 600 + (i % 3) * 25;
    add({ op: 'rocks.mass', roads: ['@track-ruins'], as: `ruins-pillar-${i}`, parent: '@poi-ruins', name: `Ruins pillar ${i + 1}`, seed: 100 + i, heightCm: 60, layers: 2, cell: 26, bridge: 0, smooth: 1, shape: { type: 'circle', at: [R(x + Math.cos(a) * r), R(y + Math.sin(a) * r)], r: 34 + (i % 2) * 10, step: 16 } });
  }
  track('track-ruins', 'Ruins Track', spur([x + 300, y + 640], [[x + 700, y + 1000]]));
}

// 2. HILL OUTPOST (north): a hill (relief), a palisade, a tower, two huts
{
  const [x, y] = P.outpost;
  ground('poi-outpost', 'Hill Outpost hill', { type: 'ellipse', cx: x, cy: y, rx: 820, ry: 600, n: 48 }, '#90965f', { feather: 200, height: 160, edge: 0.3 });
  add({ op: 'wall.add', as: 'outpost-palisade', parent: '@poi-outpost', name: 'Outpost palisade', path: [[x - 330, y + 250], [x - 330, y - 250], [x + 330, y - 250], [x + 330, y + 250], [x + 120, y + 250]], thickness: 26, color: '#6c502e', heightCm: 260, join: 'miter' });
  add({ op: 'polygon.add', as: 'outpost-tower', parent: '@poi-outpost', name: 'Outpost tower', kind: 'Wall', color: '#6f5b3b', heightCm: 700, shape: { type: 'circle', at: [x - 330, y - 250], r: 70, step: 20 } });
  add({ op: 'house.add', as: 'outpost-hut-1', parent: '@poi-outpost', name: 'Outpost barracks', type: 'longhouse', at: [x - 90, y - 90], w: 250, h: 130, color: '#7c5f40', heightCm: 380, seed: 21 });
  add({ op: 'house.add', as: 'outpost-hut-2', parent: '@poi-outpost', name: 'Outpost hut', type: 'house', at: [x + 190, y + 40], w: 130, h: 120, color: '#7c5f40', heightCm: 340, seed: 22 });
  track('track-outpost', 'Outpost Track', [[845, -3500], [880, -3330], [960, -3150], [1080, -2960]]);
}

// 3. LAKE (north-east) with a pier and a fisher's hut: the outline of the reference
const lakePts = chaikin(refs([[1010, 120], [1075, 98], [1140, 110], [1162, 170], [1152, 240], [1136, 300], [1122, 334], [1088, 342], [1052, 322], [1016, 282], [990, 226], [985, 170]]), 2);
{
  add({ op: 'lake.add', as: 'poi-lake', name: 'Lake', shape: pointsShape(lakePts) });
  const pier = ref(1110, 345);
  add({ op: 'barrier.add', as: 'lake-barrier', parent: '@poi-lake', name: 'Lake barrier', shape: pointsShape(scaled(lakePts, 0.93)), cut: [{ type: 'rect', cx: pier[0], cy: pier[1] - 130, w: 70, h: 460, rot: 0 }] });
  add({ op: 'polygon.add', as: 'lake-pier', parent: '@poi-lake', name: 'Pier', kind: 'Fence', color: '#6c502e', heightCm: 60, drawnOnly: true, shape: { type: 'rect', cx: pier[0], cy: pier[1] - 130, w: 70, h: 460, rot: 0 } });
  const hut = ref(1138, 366);
  add({ op: 'house.add', as: 'lake-hut', parent: '@poi-lake', name: "Fisher's hut", type: 'house', at: hut, w: 140, h: 120, color: '#7c5f40', heightCm: 330, seed: 31 });
  track('track-lake', 'Lake Track', [[hut[0] - 60, hut[1] + 150], [3480, -1500], [3380, -1180], [3304, -887]]);       // ends at the top gate of the farm yard
}

// the farm yard frame: local (u, v) about the centre of the yard (3200, -470), turned by 14 degrees
const yardAt = (u, v) => { const a = (14 * Math.PI) / 180; return [R(3200 + u * Math.cos(a) - v * Math.sin(a)), R(-470 + u * Math.sin(a) + v * Math.cos(a))]; };

// 4. FARMSTEAD (east): fields in stripes, a farmhouse, a barn, a windmill, a yard fence
{
  const [x, y] = P.farm;
  ground('poi-farm', 'Farmstead meadow', { type: 'ellipse', cx: 3600, cy: -700, rx: 1000, ry: 1100, n: 48 }, '#94a05c', { feather: 200 });
  const bases = ['#cdbb68', '#86a050', '#d6c177', '#b3a049'];
  const furrow = ['#7a6836', '#587a36'];
  let n = 0;
  const turns = [-5, 4, -3, 6, 2, -6];       // every field is turned a little differently
  for (let c = 0; c < 2; c++) {
    for (let r = 0; r < 3; r++) {
      const fx = 3890 + c * 350 + (r % 2) * 10;
      const fy = -1280 + r * 470;
      const th = turns[c * 3 + r];
      const cs = Math.cos((th * Math.PI) / 180), sn = Math.sin((th * Math.PI) / 180);
      const at = (u, v) => [R(fx + u * cs - v * sn), R(fy + u * sn + v * cs)];
      const base = at(0, 0);
      add({ op: 'colorZone.add', as: `farm-field-${n++}`, parent: '@poi-farm', name: `Field ${c}${r}`, shape: { type: 'rect', cx: base[0], cy: base[1], w: 270, h: 340, rot: th }, color: bases[(c * 3 + r) % 4], feather: 6, edge: 0.4 });
      for (let k = 0; k < 8; k++) {
        const p = at(0, -150 + k * 43);
        add({ op: 'colorZone.add', as: `farm-field-${n++}`, parent: '@poi-farm', name: `Field ${c}${r} furrow ${k + 1}`, shape: { type: 'rect', cx: p[0], cy: p[1], w: 260, h: 20, rot: th }, color: furrow[(c + r) % 2], feather: 4, edge: 0 });
      }
    }
  }
  add({ op: 'house.add', as: 'farm-house', parent: '@poi-farm', name: 'Farmhouse', type: 'house', at: yardAt(175, -210), rot: 104, w: 270, h: 170, color: '#8a6a48', heightCm: 430, seed: 41 });
  add({ op: 'house.add', as: 'farm-barn', parent: '@poi-farm', name: 'Barn', type: 'barn', at: yardAt(175, 190), rot: 104, w: 290, h: 180, color: '#8a6240', heightCm: 560, seed: 42 });
  const turn = (list) => list.map(([qx, qy]) => { const a = (14 * Math.PI) / 180, cx = x, cy = y - 220, dx = qx - cx, dy = qy - cy; return [R(cx + dx * Math.cos(a) - dy * Math.sin(a)), R(cy + dx * Math.sin(a) + dy * Math.cos(a))]; });
  add({ op: 'fence.add', as: 'farm-yard-fence-w', parent: '@poi-farm', name: 'Farm yard fence west', path: turn([[x - 330, y + 210], [x - 330, y - 650], [x - 70, y - 650]]), rail: 20, color: '#6c502e', heightCm: 110 });
  add({ op: 'fence.add', as: 'farm-yard-fence-e', parent: '@poi-farm', name: 'Farm yard fence east', path: turn([[x + 70, y - 650], [x + 330, y - 650], [x + 330, y + 210], [x - 60, y + 210]]), rail: 20, color: '#6c502e', heightCm: 110 });
  add({ op: 'house.add', as: 'farm-shed', parent: '@poi-farm', name: 'Field shed', type: 'house', at: [4150, -1640], w: 190, h: 140, rot: 11, color: '#8a6a48', heightCm: 380, seed: 43 });
  track('track-farm', 'Farm Track', [yardAt(0, -430), yardAt(-45, -200), yardAt(-120, 90), yardAt(-195, 430), [2960, 150], [3000, 350], [3037, 611]]);
  track('track-farm-field', 'Farm Field Track', [[3000, 240], [3223, 205], [3420, 150], [3680, 130], [3950, -150]]);
}

// 5. OLD MINE (west): two rocky ridges (a curved cliff above and below), the entrance between them
{
  const [x, y] = P.mine;
  ground('poi-mine', 'Old Mine ground', circle(P.mine, 1000), '#9c8d5e', { feather: 220 });
  add({ op: 'rocks.mass', roads: ['@track-mine'], as: 'mine-ridge-top', parent: '@poi-mine', name: 'Mine ridge north', seed: 51, heightCm: 60, shape: { type: 'strip', path: refs([[135, 552], [185, 524], [255, 520], [330, 548]]), width: 260 } });
  add({ op: 'rocks.mass', roads: ['@track-mine'], as: 'mine-ridge-bottom', parent: '@poi-mine', name: 'Mine ridge south', seed: 52, heightCm: 60, shape: { type: 'strip', path: refs([[132, 650], [180, 683], [255, 692]]), width: 230 } });
  const side = { heightCm: 60, roads: ['@track-mine'] };
  add({ op: 'rocks.mass', ...side, as: 'mine-ridge-west', parent: '@poi-mine', name: 'Mine ridge west', seed: 53, shape: { type: 'strip', path: [[-3998, -197], [-4090, 52], [-4160, 300], [-4247, 456]], width: 230 } });
  add({ op: 'rocks.mass', ...side, as: 'mine-ridge-east', parent: '@poi-mine', name: 'Mine ridge east', seed: 54, shape: { type: 'strip', path: [[-2600, -197], [-2700, 80], [-2790, 330], [-3000, 700], [-3100, 890]], width: 240 } });
  const gate = ref(205, 598);
  add({ op: 'colorZone.add', as: 'mine-adit', parent: '@poi-mine', name: 'Mine entrance', shape: circle(gate, 75), color: '#2d2418', feather: 30, edge: 0 });
  track('track-mine', 'Mine Track', spur([gate[0] + 600, gate[1]], [[-3000, -300]]));
}

// 6. SWAMP (south-west): ONE water mass of an unusual outline (noise), about half of it islands (noise), a labyrinth of plank bridges between them, a watchtower
const swampC = ref(290, 930);
const swampPts = (() => {
  const pts = [];
  for (let i = 0; i < 44; i++) {
    const a = (i / 44) * Math.PI * 2;
    const r = 1000 * (0.4 + 1.1 * vnoise(Math.cos(a) * 2.1 + 11, Math.sin(a) * 2.1 + 23)) * (0.8 + 0.5 * vnoise(Math.cos(a) * 0.9 + 40, Math.sin(a) * 0.9 + 5));
    pts.push([R(swampC[0] + Math.cos(a) * r * 1.1), R(swampC[1] + Math.sin(a) * r)]);
  }
  return chaikin(pts, 1);
})();
{
  ground('poi-swamp', 'Swamp mud', pointsShape(scaled(swampPts, 1.12)), '#58803f', { feather: 200, edge: 0.3 });
  // the old swamp polygon (no islands, no bridges for now) is kept as a marker zone, the lake is the IRREGULAR zone inside it
  add({ op: 'zone.add', as: 'swamp-area', parent: '@poi-swamp', name: 'Swamp area (old polygon)', kind: 'Marker', shape: pointsShape(swampPts) });
  const lakeParams = { scale: 800, edge: 1, centre: 2, threshold: 0.7 };
  const lakeShape = { type: 'irregular', of: pointsShape(swampPts), ...lakeParams, seed: 7 };
  add({ op: 'lake.add', as: 'swamp', name: 'Swamp', shape: lakeShape, shore: { width: 60, color: '#8a9a5a' }, water: { color: '#3f7a5c', deep: { steps: 3, step: 55, darken: 0.1 } } });
  // the local maxima of the lake's noise field (the same field as the zone: the same seed, scale and shape), joined by plank bridges (a planar network, a spanning tree and loops)
  const maxima = JSON.parse(require('child_process').execFileSync('node', [path.join(__dirname, 'maxima.mjs')], { input: JSON.stringify({ points: swampPts, params: lakeParams, seed: 7, threshold: lakeParams.threshold, radius: 230, inverse: true }), maxBuffer: 1e8 }).toString());
  const peaks = maxima.map(([x, y]) => [x, y]);
  const cross = (p, q, r, t) => { const d = (a2, b2, c2) => (b2[0] - a2[0]) * (c2[1] - a2[1]) - (b2[1] - a2[1]) * (c2[0] - a2[0]); return d(p, q, r) * d(p, q, t) < 0 && d(r, t, p) * d(r, t, q) < 0; };
  const edges = [];
  for (let i = 0; i < peaks.length; i++) for (let j = i + 1; j < peaks.length; j++) { const len = Math.hypot(peaks[i][0] - peaks[j][0], peaks[i][1] - peaks[j][1]); if (len < 900) edges.push({ i, j, len }); }
  edges.sort((p, q) => p.len - q.len);
  const parent = peaks.map((_, i) => i);
  const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const used = [];
  const free = (e) => !used.some((u) => u.i !== e.i && u.i !== e.j && u.j !== e.i && u.j !== e.j && cross(peaks[e.i], peaks[e.j], peaks[u.i], peaks[u.j]));
  for (const e of edges) if (find(e.i) !== find(e.j) && free(e)) { parent[find(e.i)] = find(e.j); used.push(e); }
  let seedB = 99;
  const rndB = () => ((seedB = (seedB * 48271) % 2147483647) / 2147483647);
  for (const e of edges) if (!used.includes(e) && e.len < 650 && rndB() < 0.5 && free(e)) used.push(e);
  const deck = '#8a6a48';
  const BW = 54;       // the width of a bridge
  const hand = { wobble: 2.5, vertexWobble: 3, outlineVary: 0.4 };
  const strips = [];
  const ends = new Set();
  used.forEach((e, n) => {
    const [pa, pb] = [peaks[e.i], peaks[e.j]];
    const ang = Math.atan2(pb[1] - pa[1], pb[0] - pa[0]);
    const rot = Math.round((ang * 180) / Math.PI * 10) / 10;
    const mid = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2];
    const ux = Math.cos(ang), uy = Math.sin(ang);       // along the bridge
    const strip = { type: 'rect', cx: R(mid[0]), cy: R(mid[1]), w: R(e.len), h: BW, rot };
    strips.push(strip);
    ends.add(e.i); ends.add(e.j);
    add({ op: 'colorZone.add', as: `swamp-bridge-${n}`, parent: '@poi-swamp', name: `Swamp plank bridge ${n + 1}`, shape: strip, color: deck, height: 60, feather: 0, extra: { outline: 1.6, ...hand } });
    // the planks: thin boards across the bridge every 34 units
    const count = Math.max(2, Math.floor(e.len / 62));
    for (let k = 0; k < count; k++) {
      const t = (k + 0.5) / count - 0.5;
      add({ op: 'colorZone.add', as: `swamp-bridge-${n}-plank-${k}`, parent: `@swamp-bridge-${n}`, name: `Plank ${n + 1}.${k + 1}`, shape: { type: 'rect', cx: R(mid[0] + ux * e.len * t), cy: R(mid[1] + uy * e.len * t), w: BW - 8, h: 7, rot: rot + 90 }, color: '#6d5233', height: 62, feather: 0, extra: { wobble: 1, vertexWobble: 1.5 } });
    }
    // the rails along both sides and a beam across each end
    for (const side of [-1, 1]) {
      const off = side * (BW / 2 - 2);
      add({ op: 'colorZone.add', as: `swamp-bridge-${n}-rail-${side}`, parent: `@swamp-bridge-${n}`, name: `Rail ${n + 1}${side > 0 ? 'b' : 'a'}`, shape: { type: 'rect', cx: R(mid[0] - uy * off), cy: R(mid[1] + ux * off), w: R(e.len), h: 6, rot }, color: '#4f3a24', height: 66, feather: 0, extra: { wobble: 1.5, vertexWobble: 1.5 } });
      void side;
    }
    for (const end of [-1, 1]) add({ op: 'colorZone.add', as: `swamp-bridge-${n}-beam-${end}`, parent: `@swamp-bridge-${n}`, name: `Beam ${n + 1}${end > 0 ? 'b' : 'a'}`, shape: { type: 'rect', cx: R(mid[0] + ux * (e.len / 2 - 5) * end), cy: R(mid[1] + uy * (e.len / 2 - 5) * end), w: BW + 8, h: 10, rot: rot + 90 }, color: '#3f2e1c', height: 70, feather: 0, extra: { wobble: 1 } });
  });
  ends.forEach((i) => {
    const sq = { type: 'rect', cx: peaks[i][0], cy: peaks[i][1], w: 76, h: 76, rot: 0 };
    strips.push(sq);
    add({ op: 'colorZone.add', as: `swamp-deck-${i}`, parent: '@poi-swamp', name: `Swamp deck ${i + 1}`, shape: sq, color: deck, height: 60, feather: 0, extra: { outline: 1.6, ...hand } });
  });
  add({ op: 'barrier.add', as: 'swamp-barrier', parent: '@swamp', name: 'Swamp barrier', shape: lakeShape, cut: strips });
  const road = nearestOnRoads(swampC);
  track('track-swamp', 'Swamp Track', [road.q, [R((road.q[0] + swampC[0]) / 2), R((road.q[1] + swampC[1]) / 2 + 80)], [R(swampC[0] + 700), R(swampC[1] - 500)]]);
}

// 7. SACRED GROVE (south): a great tree, standing stones, a pale glade
{
  const [x, y] = P.grove;
  ground('poi-grove', 'Sacred Grove glade', circle(P.grove, 650), '#9fa46a', { feather: 200 });
  add({ op: 'tree.add', as: 'grove-tree', parent: '@poi-grove', name: 'Sacred tree', at: [x, y], r: 230, layers: 4, bubble: 26, heightCm: 420, seed: 61, primitives: true });
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.4;
    add({ op: 'rocks.mass', as: `grove-stone-${i}`, parent: '@poi-grove', name: `Standing stone ${i + 1}`, seed: 120 + i, heightCm: 90, layers: 3, cell: 34, bridge: 0, smooth: 1, shape: { type: 'circle', at: [R(x + Math.cos(a) * 470), R(y + Math.sin(a) * 470)], r: 62, step: 16 } });
  }
  track('track-grove', 'Grove Track', spur([x - 560, y], [[-100, 3270]]));
}

// 8. BANDIT CAMP (south-east): a dirt clearing, rocky ARCS round it (radial: the belt follows circles about the camp), tents, a fire
const pastureRef = [[695, 782], [702, 748], [790, 722], [880, 708], [965, 742], [985, 812], [962, 862], [920, 890], [840, 872], [770, 850]];
const pasturePts = refs(pastureRef);
{
  const [x, y] = P.bandit;
  ground('poi-bandit', 'Bandit Camp ground', circle(P.bandit, 760), '#a78f58', { feather: 200 });
  const arc = (a0, a1, r, n) => Array.from({ length: n }, (_, i) => { const a = ((a0 + ((a1 - a0) * i) / (n - 1)) * Math.PI) / 180; return [R(x + Math.cos(a) * r), R(y + Math.sin(a) * r)]; });
  const pale = { heightCm: 60 };
  const keep = [circle(P.bandit, 830), pointsShape(scaled(pasturePts, 1.12))];
  // west and south-west belt, the entrance to the camp from the north-west between the arcs
  add({ op: 'rocks.mass', roads: ['@track-bandit'], as: 'bandit-arc-1', parent: '@poi-bandit', name: 'Bandit rocks 1', seed: 71, ...pale, shape: { type: 'strip', path: arc(112, 186, 1010, 10), width: 330 }, passages: keep });
  add({ op: 'rocks.mass', roads: ['@track-bandit'], as: 'bandit-arc-2', parent: '@poi-bandit', name: 'Bandit rocks 2', seed: 72, ...pale, shape: { type: 'strip', path: arc(184, 232, 1000, 9), width: 250 }, passages: keep });
  add({ op: 'rocks.mass', roads: ['@track-bandit'], as: 'bandit-arc-5', parent: '@poi-bandit', name: 'Bandit rocks east', seed: 75, ...pale, shape: { type: 'strip', path: [[3730, 2411], [4000, 2600], [4180, 2950], [4262, 3342], [4200, 3800], [3920, 4210]], width: 260 }, passages: keep });
  for (const [i, dx, dy, rot] of [[0, -240, -230, 15], [1, 280, -190, -20], [2, 250, 260, 30], [3, -260, 250, -35]]) {
    add({ op: 'house.add', as: `bandit-tent-${i}`, parent: '@poi-bandit', name: `Bandit tent ${i + 1}`, type: 'house', w: 190, h: 150, at: [x + dx, y + dy], rot, color: '#6e5a3e', heightCm: 320, seed: 80 + i });
  }
  add({ op: 'rocks.mass', as: 'bandit-fire', parent: '@poi-bandit', name: 'Camp fire stones', seed: 140, heightCm: 30, layers: 1, cell: 22, bridge: 0, smooth: 1, shape: { type: 'circle', at: [x, y], r: 88, step: 16 }, passages: [circle([x, y], 46)] });
  track('track-bandit', 'Bandit Track', spur([x, y - 760], [[3500, 1500], [3380, 2350]]));
}

// 9. PASTURE (east of the town): the fences run from the town wall to the forest: the west one with a gate, the east one with the entrance; no fence along the wall and none along the forest
{
  const lerp = (a, b, t) => [R(a[0] + (b[0] - a[0]) * t), R(a[1] + (b[1] - a[1]) * t)];
  const p = pasturePts;
  const wallPath = design.ops.find((o) => o.as === 'town-wall-b').path;
  const wallY = (x) => {
    for (let i = 0; i < wallPath.length - 1; i++) {
      const [a, b] = [wallPath[i], wallPath[i + 1]];
      if (x >= Math.min(a[0], b[0]) && x <= Math.max(a[0], b[0]) && a[0] !== b[0]) return R(a[1] + ((x - a[0]) / (b[0] - a[0])) * (b[1] - a[1]));
    }
    return null;
  };
  const upToWall = (q) => [q[0], wallY(q[0]) ?? q[1]];
  const down = (q, d) => [q[0], q[1] + d];
  ground('poi-pasture', 'Pasture', pointsShape(chaikin(scaled(p, 1.12), 2)), '#7c9857', { feather: 140 });
  const fences = [
    ['west-low', [down(p[9], 260), p[9], lerp(p[9], p[0], 0.4)]],                         // from the forest in the south to the gate
    ['west-high', [lerp(p[9], p[0], 0.62), p[0], p[1], upToWall(p[1])]],                  // from the gate to the town wall
    ['north-east', [upToWall(p[3]), p[3], p[4], lerp(p[4], p[5], 0.3)]],                  // from the wall, round the corner, to the entrance
    ['east-low', [lerp(p[4], p[5], 0.7), p[5], p[6], p[7]]],             // from the entrance down to the forest
  ];
  fences.forEach(([n, path]) => add({ op: 'fence.add', as: `pasture-fence-${n}`, parent: '@poi-pasture', name: `Pasture fence ${n}`, path, rail: 20, color: '#6c502e', heightCm: 110 }));
  const gate = lerp(lerp(p[9], p[0], 0.4), lerp(p[9], p[0], 0.62), 0.5);
  add({ op: 'colorZone.add', as: 'pasture-gate-west', parent: '@poi-pasture', name: 'Pasture west gate', shape: { type: 'rect', cx: gate[0], cy: gate[1], w: 150, h: 120, rot: 45 }, color: '#a8996a', feather: 28, edge: 0.4 });
  const entrance = lerp(p[4], p[5], 0.5);
  track('track-pasture', 'Pasture Track', [[2358, 616], [2790, 900], [2760, 1300], [R(entrance[0] + 30), entrance[1]]]);
}

// 9b. SCATTERED trees and small groves along the roads and in the meadows (groves and single trees; every tree blocks, the compile makes the obstacle)
{
  let seed = 12345;
  const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  const near = (p, list) => list.some(([c, r]) => Math.hypot(p[0] - c[0], p[1] - c[1]) < r);
  const places = [[P.ruins, 900], [P.outpost, 1000], [P.mine, 1100], [P.grove, 800], [P.bandit, 1200], [[3750, -3100], 1250], [[3600, -750], 1250], [[-3000, 2900], 1500], [[1800, 1900], 1000]].map(([c, r]) => [c, r]);
  const trackPaths = tracks.filter((o) => o.op === 'road.add' && !String(o.as).endsWith('-core')).map((o) => o.path);
  const okAt = (p) => {
    if (Math.abs(p[0]) > 4000 || Math.abs(p[1]) > 4000) return false;
    if (Math.abs(p[0]) < 2300 && p[1] > -2700 && p[1] < 1900) return false;       // the town
    if (near(p, places)) return false;
    if (trackPaths.some((path) => path.slice(1).some((q, i) => { const a = path[i]; const dx = q[0] - a[0], dy = q[1] - a[1]; const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]) < 260; }))) return false;       // not on a track either
    const d = nearestOnRoads(p).d;
    return d > 230;
  };
  const trees = [];
  for (let tries = 0; trees.length < 70 && tries < 4000; tries++) {
    const p = [R(-4000 + rnd() * 8000), R(-4000 + rnd() * 8000)];
    if (okAt(p) && !trees.some((t) => Math.hypot(t[0] - p[0], t[1] - p[1]) < 260)) trees.push(p);
  }
  trees.forEach((p, i) => {
    if (i % 5 === 0) add({ op: 'trees.mass', as: `grove-${i}`, name: `Grove ${i + 1}`, shape: { type: 'blob', cx: p[0], cy: p[1], rx: 190 + R(rnd() * 160), ry: 160 + R(rnd() * 120), rot: R(rnd() * 180), roughness: 0.25, seed: i }, primitives: true, seed: 200 + i, layers: 3, heightCm: 240 });
    else add({ op: 'tree.add', as: `tree-${i}`, name: `Tree ${i + 1}`, at: p, r: 70 + R(rnd() * 70), layers: 3, heightCm: 240, primitives: true, seed: 300 + i });
  });
}

// 10. FORESTS round all of it (impassable, trees as whole crowns); roads, places and the town are left open
const keepOpen = [
  ...roadRects,
  circle(P.ruins, 820), circle(P.outpost, 950), 
  { type: 'rect', cx: 3600, cy: -750, w: 1300, h: 2100, rot: 0 }, circle(P.mine, 1000),
  circle(P.grove, 1500), circle(P.bandit, 1150), pointsShape(scaled(pasturePts, 1.1)), pointsShape(scaled(lakePts, 1.3)), pointsShape(scaled(swampPts, 1.12)),
  { type: 'rect', cx: 0, cy: -370, w: 4500, h: 4500, rot: 0 },
];
const forests = [
  // inside the loop of the great road, west and north of the town
  ['Loop Wood', [[-3350, -1500], [-3300, -2500], [-2900, -3000], [-2300, -3250], [-1500, -3350], [-800, -3250], [-300, -2900], [-300, -2300], [-2250, -2300], [-2250, -1500]], 101],
  ['West Wood', [[-4150, -1200], [-3100, -1200], [-2800, -300], [-2800, 1800], [-3300, 1750], [-4150, 1900]], 102],
  ['South Wood', [[-2700, 2500], [1700, 2500], [1900, 4250], [-2700, 4250]], 103],
  ['Northeast Wood', [[600, -4250], [3050, -4250], [3000, -3700], [1900, -3100], [600, -3300]], 105],
  ['East Meadow Wood', [[1000, -2800], [3000, -3300], [3050, -1500], [2100, -1100], [1500, -1700]], 106],
  ['Southeast Fringe', [[1000, 2400], [1900, 2300], [2300, 3000], [1800, 4250], [1000, 4250]], 107],
];
const groveRing = [
  ...roadRects, circle(P.grove, 640), { type: 'rect', cx: 0, cy: 3270, w: 800, h: 220, rot: 0 },
];
add({ op: 'forest.grow', roads: trackNames, as: 'wood-grove', name: 'Sacred Grove Wood', seed: 120, primitives: true, shape: circle(P.grove, 1500), clearings: groveRing, layers: 3, bubble: 22, block: true, heightCm: 260, color: '#4d6a3f', ring: 120, treeRadius: 58 });
for (const [name, pts, seed] of forests) {
  add({ op: 'forest.grow', roads: trackNames, as: `wood-${seed}`, name, seed, primitives: true, shape: { type: 'points', points: pts }, clearings: keepOpen, layers: 3, bubble: 22, block: true, heightCm: 260, color: '#4d6a3f' });
}

ops.push({ op: 'road.trim', target: '@road-ne', margin: 150, minLength: 60, against: { kinds: ['Barrier'], skipRoles: ['tree-block'] } }, { op: 'road.trim', target: '@track-swamp', margin: 125, minLength: 60, against: { kinds: ['Barrier'], skipRoles: ['tree-block'] } });
ops.unshift(...tracks);
ops.unshift(...grounds);
fs.mkdirSync(require('path').dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ version: 1, map: 'dion_world', label: 'poi', seed: 11, prune: true, ops }));
console.log(ops.length, 'ops');
