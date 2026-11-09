// Which monster Auto-attack should fight next. Pure: it reads the world model and the options, nothing else. Port of
// target_picker.gd.
//
// Only a Monster that is alive qualifies - never a player (flagged or PK included), never a Civilian / Merchant /
// Guard, never loot or a resource node. Distances use the INTERPOLATED position (ActorModel.positionAt), not
// the last packet's, because a walking monster is not where its last packet said.
//
// Order: the current target while it stays valid (no flip-flopping between two monsters at the same distance), then the
// player's own selection, then whoever attacked recently (in the order given), then the nearest.
// Ids are numbers, "no id" is null. Times are SERVER-clock ms (the JS actor model interpolates on the server clock).

export function isValidHostile(npc) {
    return npc != null && npc.isMonster() && npc.hp > 0;
}

/**
 * The id to attack, or null when nothing qualifies. `world` is a WorldModel, `origin` the player's `{x, y}`, `nowMs`
 * the server time. `opts`:
 *   radius         how far from `origin` a NEW target may be (default: unlimited)
 *   current        the target being fought now, or null
 *   currentRadius  how far from `origin` that one may stray before it stops counting (default: `radius`)
 *   selected       the player's own selection
 *   attackers      ids that attacked us recently, most recent first
 *   blacklist      Map id -> server ms until which it is off limits
 */
export function pick(world, origin, nowMs, opts = {}) {
    const radius = opts.radius ?? Infinity;
    const currentRadius = opts.currentRadius ?? radius;
    const blacklist = opts.blacklist ?? new Map();

    const current = opts.current ?? null;
    if (qualifies(world, current, origin, currentRadius, nowMs, blacklist)) return current;

    const selected = opts.selected ?? null;
    if (qualifies(world, selected, origin, radius, nowMs, blacklist)) return selected;

    for (const attacker of opts.attackers ?? []) {
        if (qualifies(world, attacker, origin, radius, nowMs, blacklist)) return attacker;
    }

    let best = null;
    let bestD = Infinity;
    const pos = { x: 0, y: 0 };
    for (const [id, npc] of world.npcs) {
        if (!qualifies(world, id, origin, radius, nowMs, blacklist)) continue;
        npc.positionAt(nowMs, pos);
        const d = (pos.x - origin.x) ** 2 + (pos.y - origin.y) ** 2;
        if (d < bestD) {
            bestD = d;
            best = id;
        }
    }
    return best;
}

/** Whether `id` is a valid, unblocked monster within `radius` of `origin`. */
export function qualifies(world, id, origin, radius, nowMs, blacklist = new Map()) {
    if (id == null) return false;
    const npc = world.npcs.get(id);
    if (!isValidHostile(npc)) return false;
    if ((blacklist.get(id) ?? -Infinity) > nowMs) return false;
    const p = npc.positionAt(nowMs);
    return Math.hypot(p.x - origin.x, p.y - origin.y) <= radius;
}
