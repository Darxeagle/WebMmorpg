// GOLDEN fixture: an Ashen-like relief batch (fixtures/ashen-relief.json) on a 4000 x 4000 blob territory: a cliff ring with gates at the roads, a crescent,
// a ridge, three edge belts, a tor, 110 scattered boulders at the 75 unit gap and 70 painted canopy blobs. It pins what the generators promise as a whole:
// it applies without a warning, nothing it makes breaks a clearance, a validation finds no gap / passage / geometry finding, applying it twice is a
// no-op, two fresh builds are byte-identical, and the bytes are the ones recorded here.
//
// The recorded numbers (piece counts, the hash) are the point of a golden test: when a generator or a shared geometry helper changes on purpose, re-run
// the batch, look at its preview (map-agent preview), and update them in this file. An unintended change shows up here first.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { engine, text } from '../helpers.js';
import { sha256Hex } from '../../../lib/kernel/hash.js';
import { ringGap } from '../../../lib/geom/segment.js';
import { auditClearance, findings, GAP_FINDINGS, featureIds, BLOB } from './scatterHelpers.js';

const BATCH = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'ashen-relief.json'), 'utf8'));
const build = (model) => engine(BATCH.ops, { territory: BLOB, seed: BATCH.seed, ...(model ? { model } : {}) });

/** What the batch makes, by feature: [tag, the shapes it created]. */
const EXPECTED = { ring: 5, crescent: 1, spur: 2, 'belt-nw': 2, 'belt-ne': 1, 'belt-s': 1, tors: 1, boulders: 110, canopy: 70 };
/** sha256 (first 16 hex digits) of the canonical map text of one fresh build. */
const GOLDEN_HASH = 'f0192f6a97bdb7c6';       // re-recorded 2026-10-27: roads now carry zoneOrder 1 by default (the batch's roads are the only change)

describe('golden: ashen relief', () => {
  const first = build();

  it('applies without a single warning and makes exactly the pieces recorded', () => {
    expect(first.ok, JSON.stringify(first.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
    expect(first.diagnostics.filter((d) => d.level === 'warn')).toEqual([]);
    for (const [tag, count] of Object.entries(EXPECTED)) {
      const rec = first.ops.find((o) => o.as === tag);
      const made = Object.values(rec.created).reduce((n, v) => n + v, 0);
      expect(made, tag).toBe(count);
    }
  });

  it('keeps the 75 unit gap and the 90 unit edge margin: every boulder against every other obstacle (the relief included), measured on the stored polygons', () => {
    const audit = auditClearance(first.model, BLOB, 'boulders');
    expect(audit.count).toBe(110);
    expect(audit.minGap).toBeGreaterThanOrEqual(75 - 1e-6);
    expect(audit.minEdge).toBeGreaterThanOrEqual(90 - 1e-6);
  });

  it('the gates are open: no piece of the ring touches a road, and the belts are flush with the edge (no overhang warning)', () => {
    const ring = first.model.obstaclePolygons.filter((p) => featureIds(first.model, 'ring').has(p.id));
    const roads = first.model.colorZones.filter((z) => z.road);
    expect(ring).toHaveLength(5);
    expect(roads).toHaveLength(2);
    for (const piece of ring) for (const road of roads) expect(ringGap(piece.points, road.points), `${piece.id} / ${road.name}`).toBeGreaterThan(20);
    expect(first.diagnostics.map((d) => d.code)).not.toContain('OPS-101');
  });

  it('a full validation finds no obst.sealed_gap, reach.* or geom.* finding', () => {
    expect(findings(first.model, BLOB).filter(GAP_FINDINGS)).toEqual([]);
  });

  it('applying it again changes nothing (OPS-112); a second fresh build is byte-identical', () => {
    const again = build(first.model);
    expect(text(again.model)).toBe(text(first.model));
    expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    expect(again.diagnostics.map((d) => d.code)).toContain('OPS-112');
    expect(text(build().model)).toBe(text(first.model));
  });

  it('is the recorded map (the golden hash)', () => {
    expect(sha256Hex(text(first.model)).slice(0, 16)).toBe(GOLDEN_HASH);
  });
});
