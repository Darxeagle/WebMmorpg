import * as read from './read.js';

export const DEFAULT_SHOT_COLOR = '#ffe066';

// Visual-only: the server resolves hits purely as scalar distance travelled vs the live distance to a (possibly
// moving) target and never computes a 2D position for the shot. This reconstructs a plausible flight path from just
// the launch point/time and speed, homing toward wherever the target is *right now* each frame (the target's position
// is re-supplied by the caller, not cached here). Port of projectile_model.gd.
export class ProjectileModel {
    constructor() {
        this.id = 0;
        this.attackerId = 0;
        this.targetId = 0;
        this.origin = { x: 0, y: 0 };
        /** Server-clock ms. */
        this.launchTime = 0;
        /** units/sec */
        this.speed = 0;
        this.radius = 4;
        /** CSS colour strings (see read.color). */
        this.color = DEFAULT_SHOT_COLOR;
        this.hasOutline = false;
        this.outlineColor = '#ffffff';
    }

    static fromLaunch(p) {
        const m = new ProjectileModel();
        m.id = read.intId(p.projectileId ?? 0);
        m.attackerId = read.intId(p.attackerId ?? 0);
        m.targetId = read.intId(p.targetId ?? 0);
        m.origin = read.vec(p.origin);
        m.launchTime = read.num(p, 'launchTime');
        m.speed = read.num(p, 'speed');
        if (p.radius != null) m.radius = read.num(p, 'radius');
        m.color = read.color(p.color, DEFAULT_SHOT_COLOR);
        if (p.outlineColor != null) {
            m.hasOutline = true;
            m.outlineColor = read.color(p.outlineColor, '#ffffff');
        }
        return m;
    }

    /**
     * Point along the straight line from `origin` to `end` (the target's current position) reached after however long
     * has elapsed since launch, clamped so it never overshoots `end`.
     */
    positionAt(end, serverNow, out = { x: 0, y: 0 }) {
        const traveled = (this.speed * Math.max(0, serverNow - this.launchTime)) / 1000;
        const dx = end.x - this.origin.x;
        const dy = end.y - this.origin.y;
        const dist = Math.hypot(dx, dy);
        const t = dist > 0 ? Math.min(1, traveled / dist) : 1;
        out.x = this.origin.x + dx * t;
        out.y = this.origin.y + dy * t;
        return out;
    }

    /** Angle (radians) from `origin` toward `end`; recomputed each call so it stays pointed at a moving target. */
    angleTo(end) {
        return Math.atan2(end.y - this.origin.y, end.x - this.origin.x);
    }
}
