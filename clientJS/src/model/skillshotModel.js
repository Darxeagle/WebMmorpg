import * as read from './read.js';
import { DEFAULT_SHOT_COLOR } from './projectileModel.js';

// Visual-only: a real, physically-travelled, DODGEABLE skillshot. Direction is fixed at launch (toward wherever the aim
// point was AT THAT INSTANT) and never recomputed, so a target that dodges is a genuine miss on both sides. Homing
// skill casts use ProjectileModel instead. Port of skillshot_model.gd.
export class SkillshotModel {
    constructor() {
        this.id = 0;
        this.casterId = 0;
        this.origin = { x: 0, y: 0 };
        /** Server-clock ms. */
        this.launchTime = 0;
        /** units/sec */
        this.speed = 0;
        this.radius = 4;
        this.color = DEFAULT_SHOT_COLOR;
        this.hasOutline = false;
        this.outlineColor = '#ffffff';
        /** Unit direction; {0,0} for a degenerate origin == aimPoint shot, which then never travels (matches the server). */
        this.direction = { x: 0, y: 0 };
    }

    static fromLaunch(p) {
        const m = new SkillshotModel();
        m.id = read.intId(p.skillshotId ?? 0);
        m.casterId = read.intId(p.casterId ?? 0);
        m.origin = read.vec(p.origin);
        m.launchTime = read.num(p, 'launchTime');
        m.speed = read.num(p, 'speed');
        if (p.radius != null) m.radius = read.num(p, 'radius');
        m.color = read.color(p.color, DEFAULT_SHOT_COLOR);
        if (p.outlineColor != null) {
            m.hasOutline = true;
            m.outlineColor = read.color(p.outlineColor, '#ffffff');
        }
        const aim = read.vec(p.aimPoint);
        const dx = aim.x - m.origin.x;
        const dy = aim.y - m.origin.y;
        const len = Math.hypot(dx, dy);
        m.direction = len > 0 ? { x: dx / len, y: dy / len } : { x: 0, y: 0 };
        return m;
    }

    /**
     * Position after however long has elapsed since launch. No max-distance clamp: the server's SkillshotEnd packet
     * removes the model at the right moment (the server owns the lifecycle, the client only interpolates).
     */
    positionAt(serverNow, out = { x: 0, y: 0 }) {
        const traveled = (this.speed * Math.max(0, serverNow - this.launchTime)) / 1000;
        out.x = this.origin.x + this.direction.x * traveled;
        out.y = this.origin.y + this.direction.y * traveled;
        return out;
    }
}
