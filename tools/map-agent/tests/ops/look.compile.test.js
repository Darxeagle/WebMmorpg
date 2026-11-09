// The look vocabulary through the whole chain: a batch with look.set, drawn masses with heightCm / color / drawnOnly and a hole.add -> apply -> compile -> the client file
// has `look` after `center`, `kind`, `color`, `height` and `depth` on the right objects in the fixed key order, and the SERVER file is byte-identical to the one of the same
// map without the drawn-only objects (a picture changes nothing the server knows).

import fs from 'node:fs';
import { describe, it, expect } from 'vitest';
import { setup, batchOf } from './helpers.js';

const KEEP = { type: 'rect', cx: 0, cy: 0, w: 400, h: 300 };
const COLLISION = [
  { op: 'look.set', look: 'parchment' },
  { op: 'colorZone.add', as: 'wash', name: 'Ground wash', shape: { type: 'territory' }, color: '#d8c9a0' },
  { op: 'wall.add', as: 'keep-collision', name: 'Keep Collision', outline: KEEP, thickness: 40, gaps: [{ dir: 'S', width: 90 }], invisible: true },
  { op: 'polygon.add', as: 'tower', name: 'Tower', kind: 'Wall', color: '#7b7468', heightCm: 900, shape: { type: 'rect', cx: 900, cy: 0, w: 80, h: 80 } },
  { op: 'polygon.add', as: 'rock', name: 'Rock', kind: 'Rock', color: '#8a8478', shape: { type: 'rect', cx: -900, cy: 0, w: 90, h: 90 } },
];
const DRAWN = [
  { op: 'polygon.add', as: 'keep', name: 'Keep', kind: 'Building', color: '#b4846a', heightCm: 700, drawnOnly: true, shape: KEEP },
  { op: 'hole.add', as: 'keep-yard', name: 'Keep Yard', role: 'yard', depthCm: -40, color: '#c9b98f', shape: { type: 'rect', cx: 0, cy: -20, w: 200, h: 120 } },
  { op: 'hole.add', as: 'keep-door', name: 'Keep Door', role: 'door', shape: { type: 'rect', cx: 0, cy: 140, w: 90, h: 60 } },
];

async function compiled(ops) {
  const t = await setup();
  const applied = await t.apply(batchOf(ops));
  expect(applied.exitCode, JSON.stringify(applied.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
  const compile = await t.cli('compile', 'demo');
  expect(compile.exitCode, JSON.stringify(compile.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
  const outputs = compile.envelope.result.outputs;
  return { t, client: JSON.parse(fs.readFileSync(outputs.client.path, 'utf8')), serverText: fs.readFileSync(outputs.server.path, 'utf8') };
}

describe('look batch -> compile', () => {
  it('the client file: look after center, the drawn keys in the fixed order, kind Hole with a depth', async () => {
    const { client } = await compiled([...COLLISION, ...DRAWN]);
    const keys = Object.keys(client);
    expect(keys.indexOf('look')).toBe(keys.indexOf('center') + 1);
    expect(client.look).toBe('parchment');
    const order = (o) => Object.keys(o).filter((k) => k !== 'group');
    const byName = (kind) => client.obstacles.filter((o) => o.kind === kind);

    const [keep] = byName('Building');
    expect(order(keep)).toEqual(['points', 'kind', 'color', 'height']);
    expect(keep).toMatchObject({ color: '#b4846a', height: 700 });

    const holes = byName('Hole');
    expect(holes).toHaveLength(2);
    const yard = holes.find((h) => h.depth === -40);
    expect(order(yard)).toEqual(['points', 'kind', 'color', 'depth']);
    expect(yard.color).toBe('#c9b98f');
    const door = holes.find((h) => h.depth === 0);
    expect(order(door)).toEqual(['points', 'kind', 'depth']); // colourless, depth 0 kept
    expect(holes.every((h) => !('height' in h))).toBe(true);

    expect(order(byName('Wall')[0])).toEqual(['points', 'kind', 'color', 'height']); // a visible wall with a height of its own
    expect(byName('Wall')[0].height).toBe(900);
    const rock = byName('Rock')[0];
    expect(order(rock)).toEqual(['points', 'kind']); // no height given: none written; the stray colour never reaches the file
    // the invisible collision ring is not in the client file
    expect(client.obstacles.some((o) => o.kind === 'Wall' && o.height === undefined)).toBe(false);
  });

  it('the server file is byte-identical to the one of the same map without the drawn-only objects', async () => {
    const full = await compiled([...COLLISION, ...DRAWN]);
    const bare = await compiled(COLLISION);
    expect(full.serverText).toBe(bare.serverText);
    expect(bare.client.obstacles.some((o) => o.kind === 'Hole')).toBe(false);
  });

  it('a map without look.set compiles without a look key; removing the look removes it again', async () => {
    const { client } = await compiled(COLLISION.slice(1));
    expect('look' in client).toBe(false);
    const t = await setup();
    await t.apply(batchOf(COLLISION));
    expect((await t.cli('compile', 'demo')).exitCode).toBe(0);
    expect((await t.apply(batchOf([{ op: 'look.set', look: '' }]))).exitCode).toBe(0);
    const c = await t.cli('compile', 'demo');
    expect('look' in JSON.parse(fs.readFileSync(c.envelope.result.outputs.client.path, 'utf8'))).toBe(false);
  });

  it('a hole does not become a baked obstacle', async () => {
    const { client } = await compiled([...COLLISION, ...DRAWN]);
    expect(client.bakedObstacles.some((b) => b.color === '#c9b98f')).toBe(false);
  });
});
