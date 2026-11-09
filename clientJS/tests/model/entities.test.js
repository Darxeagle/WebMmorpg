import { describe, it, expect } from 'vitest';
import { GroundItemModel } from '../../src/model/groundItemModel.js';
import { ResourceNodeModel } from '../../src/model/resourceNodeModel.js';
import { ProjectileModel } from '../../src/model/projectileModel.js';
import { SkillshotModel } from '../../src/model/skillshotModel.js';
import { WorldModel } from '../../src/model/worldModel.js';
import { BuffModel } from '../../src/model/buffModel.js';
import { MapModel } from '../../src/model/mapModel.js';
import * as read from '../../src/model/read.js';

describe('resource node / ground item', () => {
    it('resource node defaults and toggle', () => {
        const n = ResourceNodeModel.fromSpawn({ objectId: 5, templateId: 2, name: 'Oak', available: true, pos: { x: 1, y: 2 } });
        expect([n.available, n.size]).toEqual([true, 72]);
        let changed = 0;
        n.on('changed', () => changed++);
        n.setAvailable(false);
        expect([n.available, changed]).toEqual([false, 1]);
    });

    it('ground item from spawn', () => {
        const item = GroundItemModel.fromSpawn({ objectId: 9, templateId: 14, name: 'Wood Log', stackable: true, count: 3, pos: { x: 4, y: 5 } });
        expect([item.id, item.count, item.stackable, item.pos]).toEqual([9, 3, true, { x: 4, y: 5 }]);
    });
});

describe('projectile', () => {
    it('flies toward the target and never overshoots', () => {
        const pr = ProjectileModel.fromLaunch({ projectileId: 1, attackerId: 2, targetId: 3, origin: { x: 0, y: 0 }, launchTime: 1000, speed: 100 });
        expect(pr.positionAt({ x: 100, y: 0 }, 1000)).toEqual({ x: 0, y: 0 });
        expect(pr.positionAt({ x: 100, y: 0 }, 1500)).toEqual({ x: 50, y: 0 });
        expect(pr.positionAt({ x: 100, y: 0 }, 99999)).toEqual({ x: 100, y: 0 });
        expect(pr.angleTo({ x: 0, y: 100 })).toBeCloseTo(Math.PI / 2, 6);
    });

    it('zero distance sits on the target', () => {
        const pr = ProjectileModel.fromLaunch({ origin: { x: 5, y: 5 }, launchTime: 0, speed: 100 });
        expect(pr.positionAt({ x: 5, y: 5 }, 500)).toEqual({ x: 5, y: 5 });
    });

    it('a launch before the server time never goes backwards', () => {
        const pr = ProjectileModel.fromLaunch({ origin: { x: 0, y: 0 }, launchTime: 1000, speed: 100 });
        expect(pr.positionAt({ x: 100, y: 0 }, 0)).toEqual({ x: 0, y: 0 });
    });

    it('style defaults and overrides', () => {
        const plain = ProjectileModel.fromLaunch({ origin: { x: 0, y: 0 } });
        expect([plain.radius, plain.color, plain.hasOutline]).toEqual([4, '#ffe066', false]);
        const styled = ProjectileModel.fromLaunch({ origin: { x: 0, y: 0 }, radius: 9, color: '#F00', outlineColor: '#00ff00' });
        expect([styled.radius, styled.color, styled.hasOutline, styled.outlineColor]).toEqual([9, '#ff0000', true, '#00ff00']);
    });

    it('a null colour falls back to the default', () => {
        const m = ProjectileModel.fromLaunch({ origin: { x: 0, y: 0 }, color: null, outlineColor: null });
        expect([m.color, m.hasOutline]).toEqual(['#ffe066', false]);
    });
});

describe('skillshot', () => {
    it('flies in a fixed direction', () => {
        const s = SkillshotModel.fromLaunch({ skillshotId: 1, casterId: 2, origin: { x: 0, y: 0 }, aimPoint: { x: 10, y: 0 }, launchTime: 0, speed: 100 });
        expect(s.positionAt(0)).toEqual({ x: 0, y: 0 });
        expect(s.positionAt(1000)).toEqual({ x: 100, y: 0 });
        expect(s.positionAt(2000)).toEqual({ x: 200, y: 0 });
    });

    it('a degenerate aim never travels', () => {
        const s = SkillshotModel.fromLaunch({ origin: { x: 3, y: 3 }, aimPoint: { x: 3, y: 3 }, launchTime: 0, speed: 100 });
        expect(s.positionAt(5000)).toEqual({ x: 3, y: 3 });
    });
});

describe('BuffModel', () => {
    it('apply / refresh / expire', () => {
        const b = new BuffModel();
        b.apply('frost', 1, 0, 1000, 'Root');
        b.apply('rage', 2, 0, 5000);
        b.apply('frost', 3, 100, 2000, 'Root');
        const list = b.list();
        expect(list.length).toBe(2);
        expect(list[0].buffId).toBe('frost');
        expect(list[0].stacks).toBe(3);
        expect([list[1].statusEffect, list[1].power]).toEqual(['', 1]);
        b.expire('frost');
        expect(b.list().length).toBe(1);
        b.expire('nope');
        b.clear();
        expect(b.isEmpty()).toBe(true);
    });

    it('reports active status effects', () => {
        const b = new BuffModel();
        expect(b.hasStatus('Root')).toBe(false);
        b.apply('frost', 1, 0, 5000, 'Root');
        b.apply('rage', 1, 0, 5000);
        expect(b.hasStatus('Root')).toBe(true);
        expect(b.hasStatus('Fear')).toBe(false);
        expect(b.hasStatus('')).toBe(false);
        b.expire('frost');
        expect(b.hasStatus('Root')).toBe(false);
    });

    it("emits 'changed' only for a real change", () => {
        const b = new BuffModel();
        let n = 0;
        b.on('changed', () => n++);
        b.apply('a', 1, 0, 1);
        b.expire('missing');
        b.expire('a');
        expect(n).toBe(2);
    });
});

describe('WorldModel', () => {
    it('events for add / remove / clear', () => {
        const w = new WorldModel();
        const seen = [];
        w.on('entity_added', (kind, m) => seen.push(['add', kind, m.id]));
        w.on('entity_removed', (kind, id) => seen.push(['rem', kind, id]));
        w.on('entities_cleared', () => seen.push(['clear']));
        w.addGroundItem(GroundItemModel.fromSpawn({ objectId: 8 }));
        w.removeGroundItem(8);
        w.removeGroundItem(8); // already gone: silent
        w.getOrCreatePlayer(3, 'Ann');
        w.getOrCreatePlayer(3);
        w.clear();
        expect(seen).toEqual([['add', 'item', 8], ['rem', 'item', 8], ['add', 'player', 3], ['clear']]);
        expect(w.otherPlayers.size).toBe(0);
    });

    it('getOrCreatePlayer renames only with a non-empty name', () => {
        const w = new WorldModel();
        w.getOrCreatePlayer(3, 'Ann');
        expect(w.getOrCreatePlayer(3).name).toBe('Ann');
        expect(w.getOrCreatePlayer(3, 'Anna').name).toBe('Anna');
    });

    it('clearProjectiles removes each with an event and keeps skillshots', () => {
        const w = new WorldModel();
        w.addProjectile(ProjectileModel.fromLaunch({ projectileId: 1, origin: { x: 0, y: 0 } }));
        w.addProjectile(ProjectileModel.fromLaunch({ projectileId: 2, origin: { x: 0, y: 0 } }));
        w.addSkillshot(SkillshotModel.fromLaunch({ skillshotId: 5, origin: { x: 0, y: 0 }, aimPoint: { x: 1, y: 0 } }));
        const removed = [];
        w.on('entity_removed', (kind, id) => removed.push([kind, id]));
        w.clearProjectiles();
        expect(removed).toEqual([['projectile', 1], ['projectile', 2]]);
        expect(w.skillshots.has(5)).toBe(true);
    });

    it('removing an actor drops its buff row; buffsFor creates on demand', () => {
        const w = new WorldModel();
        w.buffsFor(-3).apply('x', 1, 0, 1);
        expect(w.buffsFor(-3)).toBe(w.actorBuffs.get(-3));
        w.removeNpc(-3);
        expect(w.actorBuffs.has(-3)).toBe(false);
    });

    it('map and effect events', () => {
        const w = new WorldModel();
        const got = [];
        w.on('map_changed', (m) => got.push(m.mapId));
        w.on('ground_indicator_added', (d) => got.push(d));
        w.on('effect_burst_added', (d) => got.push(d));
        w.setMap(new MapModel({ mapId: 'a' }));
        w.addGroundIndicator(1, 2, 3, 4);
        w.addEffectBurst(1, 2, 3, '#ff0000', 5, 6);
        expect(got).toEqual(['a', { x: 1, y: 2, radius: 3, expiresAt: 4 },
            { x: 1, y: 2, radius: 3, color: '#ff0000', expiresAt: 5, durationMs: 6 }]);
    });
});

describe('MapModel', () => {
    it('keeps its own copies of the center and the bounds', () => {
        const center = { x: 250, y: -100 };
        const bounds = { x: -100, y: -200, w: 800, h: 600 };
        const m = new MapModel({ mapId: 'walled_town', name: 'Walled Town', center, bounds });
        expect(m.mapId).toBe('walled_town');
        expect(m.name).toBe('Walled Town');
        expect(m.center).toEqual(center);
        expect(m.center).not.toBe(center);
        expect(m.bounds).toEqual(bounds);
        expect(m.bounds).not.toBe(bounds);
    });

    it('defaults to the origin and no bounds', () => {
        const m = new MapModel({ mapId: 'x' });
        expect(m.center).toEqual({ x: 0, y: 0 });
        expect(m.bounds).toBeNull();
    });
});

describe('read helpers', () => {
    it('vectors', () => {
        expect(read.vec({ x: 3, y: 4, z: 0 })).toEqual({ x: 3, y: 4 });
        expect(read.vec(null)).toEqual({ x: 0, y: 0 });
        expect(read.optVec(null)).toBeNull();
        expect(read.optVec({ x: 1, y: 2 })).toEqual({ x: 1, y: 2 });
    });

    it('typed getters treat null as absent', () => {
        expect(read.num({ a: null }, 'a', 7)).toBe(7);
        expect(read.num({}, 'a', 7)).toBe(7);
        expect(read.num({ a: '5' }, 'a')).toBe(5);
        expect(read.text({ a: null }, 'a', 'dflt')).toBe('dflt');
        expect(read.flag({ a: true }, 'a')).toBe(true);
        expect(read.flag({ a: null }, 'a', true)).toBe(true);
        expect(read.list({ a: 'x' }, 'a')).toEqual([]);
        expect(read.intId(-4.0)).toBe(-4);
    });

    it('colours', () => {
        expect(read.color('#ff0000')).toBe('#ff0000');
        expect(read.color('#ABC')).toBe('#aabbcc');
        expect(read.color('#11223344')).toBe('#11223344');
        expect(read.color(null, '#0000ff')).toBe('#0000ff');
        expect(read.color('not a color', '#0000ff')).toBe('#0000ff');
    });
});
