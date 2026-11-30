// The player-visible lines of the journal (the discovery log and the achievements) that code builds, in one place. Pure: the window, its
// cards and the toasts all read these. Port of clientGodot/src/logic/discovery_text.gd.
import * as read from '../model/read.js';
import { t, tid } from '../i18n/index.js';

export const emptyDiscoveriesText = () => t('journal.empty_discoveries');
export const emptyAchievementsText = () => t('journal.empty_achievements');

/**
 * The state line of a discovery card: "Discovered · +25 XP" / "Not discovered · +25 XP" (the reward is shown either way: it says what the
 * undiscovered one is worth).
 */
export function discoveryState(entry) {
    return t(read.flag(entry, 'discovered') ? tid('journal.discovery.found') : tid('journal.discovery.not_found'), { xp: Math.trunc(read.num(entry, 'xp')) });
}

export function achievementState(entry) {
    return t(read.flag(entry, 'unlocked') ? tid('journal.achievement.unlocked') : tid('journal.achievement.locked'));
}

/** "Title: Pathfinder", or "" when the achievement grants none. */
export function titleLine(entry) {
    const title = read.text(entry, 'title');
    return title === '' ? '' : t('journal.achievement.title', { title });
}

/**
 * DiscoveryUnlocked -> the ceremony line. The packet's xp is what the server ACTUALLY paid (0 at the level cap): the XP part shows only
 * when it is positive, so the line then names the place only. (A log card's xp is the nominal value, see discoveryState.)
 */
export function discoveryToast(entry) {
    const name = read.text(entry, 'name');
    const xp = Math.trunc(read.num(entry, 'xp'));
    return xp > 0 ? t('journal.toast.discovery_xp', { name, xp }) : t('journal.toast.discovery', { name });
}

/** AchievementUnlocked -> the ceremony line; the title it grants, if any, follows in brackets. */
export function achievementToast(entry) {
    const name = read.text(entry, 'name');
    const title = read.text(entry, 'title');
    return title === '' ? t('journal.toast.achievement', { name }) : t('journal.toast.achievement_title', { name, title });
}
