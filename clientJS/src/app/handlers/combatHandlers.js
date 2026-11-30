import { ProjectileModel } from '../../model/projectileModel.js';
import { SkillshotModel } from '../../model/skillshotModel.js';
import * as read from '../../model/read.js';
import { gameRoutes, clearTarget } from './shared.js';
import { t } from '../../i18n/index.js';

/**
 * Combat / skill packets: hits, cast bars, channels, projectiles, skillshots, impact flashes, buffs, PvP flags.
 * Port of clientGodot/src/app/handlers/combat_handlers.gd (payload fields checked against the server's
 * GameEventBroadcaster.cs). `ctx.clock.now()` is the server clock in ms.
 *
 * Where the Godot handlers poked the Session's controllers, this module emits on `state` instead (see GameState):
 * 'combat_hit', 'own_cast_started', 'own_cast_interrupted'.
 */
export function registerCombatHandlers(router, state, ctx) {
    const on = gameRoutes(router, state);
    const world = state.world;
    const now = () => ctx.clock.now();

    // Turns `actor` to look at the world point `at` from where it stands now.
    const facePoint = (actor, at) => actor.faceToward(actor.positionAt(now()), at);

    // Turns `actor` toward the entity `targetId` (where it is now), or, when that is not in view, toward the ground
    // point `ground` ({x, y} of a ground-targeted cast; absent for a self cast, which changes nothing).
    const turnToward = (actor, targetId, ground) => {
        let at = null;
        const target = targetId != null ? state.resolveEntity(targetId) : null;
        if (target) at = target.positionAt(now());
        else if (ground && typeof ground === 'object') at = read.vec(ground);
        if (at) facePoint(actor, at);
    };

    // Deliberately doesn't touch the attacker's cast-bar fields: auto-attack (like every skill) clears / restarts its
    // own bar via CastStarted / CastInterrupted, independent of when the hit itself lands.
    on('CombatHit', (p) => {
        const targetId = read.intId(p.targetId ?? 0);
        const target = state.resolveMover(targetId);
        if (target) {
            target.setHp(read.num(p, 'targetHp', target.hp));
            target.noteHit(now());
        }
        if (read.flag(p, 'isDead') && state.targeting.targetId === targetId) clearTarget(state, ctx.commands);
        state.emit('combat_hit', read.intId(p.attackerId ?? 0), targetId);
    });

    // A heal landed on `objectId` (an item, passive regeneration, a level-up heal), sent to the owner and nearby. The HP bar follows it;
    // it flashes nothing (an item's "<name>: +N HP" line comes from ItemUsed, see playerHandlers.js).
    on('ActorHealed', (p) => {
        const actor = state.resolveEntity(read.intId(p.objectId ?? 0));
        if (!actor) return;
        actor.setHealth(read.num(p, 'hp', actor.hp), read.num(p, 'maxHp', actor.maxHp));
    });

    // Set on the CASTER, not the target: the cast bar always renders around whoever is casting (self included). Also
    // keeps what the cast is (skill id / class from the catalog, resolved once here) and turns the caster toward its
    // target (or the ground point of a ground skill), for static art as well as animated sets.
    on('CastStarted', (p) => {
        const casterId = read.intId(p.casterId ?? 0);
        // payload.skillId is really the catalog TemplateId.
        const skillId = Math.trunc(read.num(p, 'skillId'));
        const skill = state.hotbar.getSkill(skillId);
        const caster = state.resolveMover(casterId);
        if (caster) {
            const targetId = p.targetId == null ? null : read.intId(p.targetId);
            caster.setCast(read.num(p, 'castStart'), read.num(p, 'castEnd'));
            const shape = read.text(skill, 'castShape');
            caster.setCastInfo(read.text(skill, 'skillId'), read.text(skill, 'class'), shape === 'Charge' || shape === 'DashAndTouch');
            turnToward(caster, targetId, p.pos);
        }
        if (casterId === state.selfPlayer.id) {
            // Local cooldown-countdown anchor for our own hotbar slot.
            if (skill) state.hotbar.startCooldown(skillId, read.num(p, 'castStart'), read.num(skill, 'cooldownMs'));
            state.emit('own_cast_started', skillId, read.num(p, 'castStart'), read.num(p, 'castEnd'));
        }
    });

    on('CastInterrupted', (p) => {
        const casterId = read.intId(p.casterId ?? 0);
        // Cleared immediately, so a cancelled timer doesn't silently count down toward a castEnd that never resolves.
        const caster = state.resolveMover(casterId);
        if (caster) caster.clearCast();
        if (casterId !== state.selfPlayer.id) return;

        // Our own cast stopped (auto-attack included, it is a real cast now): the attack dedup anchor must go, or a
        // re-click on the same still-selected target would never resend AttackStart. Harmless even when the interrupt
        // was a different skill: re-sending AttackStart for a target we're already fighting is an idempotent no-op.
        state.targeting.clearAttackTarget();

        const reason = read.text(p, 'reason');
        const skillId = Math.trunc(read.num(p, 'skillId'));
        state.emit('own_cast_interrupted', skillId, reason);
        if (reason === 'cooldown') {
            // Auto-attacks (Class "Combat") publish this same "cooldown" interrupt purely so a stationary re-engage
            // isn't swallowed; they are re-queued and fire on their own, so flashing "on cooldown" would misread as a
            // failure.
            const skill = state.hotbar.getSkill(skillId);
            if (!skill || state.hotbar.isManualSkill(Math.trunc(read.num(skill, 'templateId')))) {
                state.hotbar.flash(t('hotbar.on_cooldown'));
            }
        } else if (reason === 'no_mana') {
            state.hotbar.flash(t('hotbar.no_mana'));
        }
    });

    // Despite the name this fires for any IGatherable channel, not only resource nodes. Set on the ACTOR so the channel
    // arc renders around whoever is channeling; there is no "cancelled" packet, the arc clears once it ends. The actor
    // also turns toward the node it works on.
    on('GatherStart', (p) => {
        const actor = state.resolveMover(read.intId(p.actorId ?? 0));
        if (!actor) return;
        const t = now();
        actor.setChannel(t, t + read.num(p, 'durationMs'));
        const node = p.objectId == null ? null : world.resourceNodes.get(read.intId(p.objectId));
        if (node) facePoint(actor, node.pos);
    });

    on('GroundTargetIndicator', (p) => {
        const pos = read.vec(p.pos);
        world.addGroundIndicator(pos.x, pos.y, read.num(p, 'radius'), read.num(p, 'expiresAt'));
    });

    on('SkillEffectShown', (p) => {
        const pos = read.vec(p.pos);
        world.addEffectBurst(pos.x, pos.y, read.num(p, 'radius'), read.color(p.color, '#ffffff'),
            read.num(p, 'expiresAt'), read.num(p, 'durationMs'));
    });

    on('ProjectileLaunch', (p) => world.addProjectile(ProjectileModel.fromLaunch(p)));
    on('ProjectileEnd', (p) => world.removeProjectile(read.intId(p.projectileId ?? 0)));
    on('SkillshotLaunch', (p) => world.addSkillshot(SkillshotModel.fromLaunch(p)));
    on('SkillshotEnd', (p) => world.removeSkillshot(read.intId(p.skillshotId ?? 0)));

    // Broadcast nearby (everyone watching sees status effects land on anyone). The local player's own bar tracks only
    // self; world.actorBuffs additionally keeps one per actor for the selected-target panel.
    on('BuffApplied', (p) => {
        const actorId = read.intId(p.actorId ?? 0);
        const buffId = read.text(p, 'buffId');
        const stacks = Math.trunc(read.num(p, 'stacks', 1));
        const appliedAt = read.num(p, 'appliedAt');
        const expiresAt = read.num(p, 'expiresAt');
        const status = read.text(p, 'statusEffect');
        const power = read.num(p, 'power', 1);
        if (actorId === state.selfPlayer.id) state.buffs.apply(buffId, stacks, appliedAt, expiresAt, status, power);
        world.buffsFor(actorId).apply(buffId, stacks, appliedAt, expiresAt, status, power);
    });

    on('BuffExpired', (p) => {
        const actorId = read.intId(p.actorId ?? 0);
        const buffId = read.text(p, 'buffId');
        if (actorId === state.selfPlayer.id) state.buffs.expire(buffId);
        const buffs = world.actorBuffs.get(actorId);
        if (buffs) buffs.expire(buffId);
    });

    // PvP flag / PK status, broadcast nearby: can arrive for any player in view. Nothing to do for an unknown actor (a
    // stale packet for someone who just left view).
    on('FlagStateChanged', (p) => {
        const actorId = read.intId(p.actorId ?? 0);
        const target = actorId === state.selfPlayer.id ? state.selfPlayer : world.otherPlayers.get(actorId);
        if (target) target.setFlags(read.flag(p, 'isFlagged'), read.flag(p, 'isPk'), read.num(p, 'flagExpiresAt'));
    });
}
