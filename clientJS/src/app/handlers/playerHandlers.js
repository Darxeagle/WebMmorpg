import * as read from '../../model/read.js';
import { rejectionText, usedText } from '../../logic/itemUseText.js';
import { gameRoutes } from './shared.js';

/**
 * Packets about the local player's own account of things: inventory, gold, mana, experience, the skill / buff
 * catalogs, the learned skills, the journal (discovery log, achievements), the server-side Auto-battle's status, and the loss of the connection's claim on the character
 * (SessionReplaced). Port of clientGodot/src/app/handlers/player_handlers.gd.
 *
 * Hook events on `state`: 'auto_battle_status'(payload), 'session_replaced'(reason).
 */
export function registerPlayerHandlers(router, state, ctx) {
    const on = gameRoutes(router, state);

    on('Inventory', (p) => state.inventory.setAll(p.items, p.stats));

    // Owner-only: { objectId, templateId, name, cooldownMs, cooldownGroup, healed }, the use went through. Starts the group's cooldown
    // (display only: inventory.itemCooldowns) and flashes "<name>: +<healed> HP" when the item healed (`healed` is the HP actually
    // gained; absent = 0); the refreshed Inventory follows. The ActorHealed that comes with it only moves the HP bar.
    on('ItemUsed', (p) => {
        const itemName = read.text(p, 'name');
        state.inventory.noteUsed(itemName, read.text(p, 'cooldownGroup'), read.num(p, 'cooldownMs'), ctx.clock.now());
        const healed = Math.trunc(read.num(p, 'healed'));
        if (healed > 0) state.hotbar.flash(usedText(itemName, healed));
    });

    // Owner-only: { objectId, reason: "cooldown" | "dead" | "notUsable" | "fullHp" }, nothing was consumed. The flash line says why.
    on('ItemUseRejected', (p) => state.hotbar.flash(rejectionText(read.text(p, 'reason'))));

    on('GoldUpdate', (p) => state.selfPlayer.setGold(Math.trunc(read.num(p, 'gold'))));

    // Sent once per connection right after the rest of the post-Spawned initial burst; the payload is the raw ARRAY of
    // every SkillCastTemplate.
    on('SkillCatalog', (p) => state.hotbar.setCatalog(p));

    // Owner-only: { skills: [templateId] }, the whole list of player skills the character knows, right after SkillCatalog in the spawn
    // burst and again after every change (a level-up unlock, a quest grant). Replaces the model's copy. Never received = an older server.
    on('LearnedSkills', (p) => state.hotbar.setLearned(p.skills));

    // Owner-only: { skillId, name, source: "level" | "quest", level }, a one-shot notice for the toast (a fresh LearnedSkills follows).
    on('SkillLearned', (p) => state.hotbar.noteLearned(p));

    // Owner-only: { total, discovered, entries: [{ id, name, xp, discovered }] }, in the spawn burst and after every change. Replaces the list.
    on('DiscoveryLog', (p) => state.discovery.setDiscoveryLog(p));

    // Owner-only one-shot: { id, name, xp }, a discovery was just made (a fresh DiscoveryLog follows). The toast line says it.
    on('DiscoveryUnlocked', (p) => state.discovery.noteDiscovery(p));

    // Owner-only: { entries: [{ id, name, description, unlocked, title }] }, in the spawn burst and after every change. Replaces the list.
    on('AchievementLog', (p) => state.discovery.setAchievementLog(p));

    // Owner-only one-shot: { id, name, title }, an achievement was just earned (a fresh AchievementLog follows).
    on('AchievementUnlocked', (p) => state.discovery.noteAchievement(p));

    // Sent once per connection alongside SkillCatalog: every known buff's { buffId, name, tooltipLines }. Just a lookup
    // table update, no re-render needed.
    on('BuffCatalog', (p) => state.buffCatalog.setCatalog(p));

    // Owner-only: only ever arrives for the local player's own mana.
    on('ManaUpdate', (p) => state.selfPlayer.setMana(read.num(p, 'mp'), read.num(p, 'maxMp')));

    // Owner-only: the private exp / expToNext half (level also rides along on every PlayerSpawn as public info). maxLevel is the level
    // cap (additive: absent = -1 = keep what we know; 0 = no cap).
    on('ExpUpdate', (p) => {
        state.selfPlayer.setExperience(Math.trunc(read.num(p, 'level', 1)), read.num(p, 'exp'), read.num(p, 'expToNext', 100),
            Math.trunc(read.num(p, 'maxLevel', -1)));
    });

    // Owner-only flourish trigger: the actual level / exp values already arrived via ExpUpdate.
    on('LevelUp', (p) => state.selfPlayer.emit('level_up', Math.trunc(read.num(p, 'level', state.selfPlayer.level))));

    // Owner-only: what the server-side Auto-battle is doing, sent on every toggle, on every change and once after
    // Spawned. The Auto-battle link decides what it means (an answer, a stop, a character that was left fighting).
    on('AutoBattleStatus', (p) => state.emit('auto_battle_status', p));

    // Sent to the connection that lost the character to a newer login, right before the server closes it. Not gated on
    // a character being in play (it is about the connection). The app must NOT reconnect; going back to the login
    // screen is the app's call.
    router.on('SessionReplaced', (payload) => state.emit('session_replaced', read.text(payload ?? {}, 'reason')));
}
