// The player-visible lines of the journal (the discovery log and the achievements) that code builds, in one place. Russian: the owner's
// choice for the onboarding windows (DECISIONS.md Q1). Pure: the window, its cards and the toasts all read these.
// Port of clientGodot/src/logic/discovery_text.gd.
import * as read from '../model/read.js';

export const EMPTY_DISCOVERIES = 'Пока нет записей об открытиях';
export const EMPTY_ACHIEVEMENTS = 'Пока нет достижений';

/**
 * The state line of a discovery card: "Открыто · +25 XP" / "Не открыто · +25 XP" (the reward is shown either way: it says what the
 * undiscovered one is worth).
 */
export function discoveryState(entry) {
    const reward = `+${Math.trunc(read.num(entry, 'xp'))} XP`;
    return `${read.flag(entry, 'discovered') ? 'Открыто' : 'Не открыто'} · ${reward}`;
}

export function achievementState(entry) {
    return read.flag(entry, 'unlocked') ? 'Получено' : 'Не получено';
}

/** "Титул: Следопыт", or "" when the achievement grants none. */
export function titleLine(entry) {
    const title = read.text(entry, 'title');
    return title === '' ? '' : `Титул: ${title}`;
}

/**
 * DiscoveryUnlocked -> the ceremony line. The packet's xp is what the server ACTUALLY paid (0 at the level cap): the XP part shows only
 * when it is positive, so the line then names the place only. (A log card's xp is the nominal value, see discoveryState.)
 */
export function discoveryToast(entry) {
    const text = `Открыто: ${read.text(entry, 'name')}`;
    const xp = Math.trunc(read.num(entry, 'xp'));
    return xp > 0 ? `${text} (+${xp} XP)` : text;
}

/** AchievementUnlocked -> the ceremony line; the title it grants, if any, follows in brackets. */
export function achievementToast(entry) {
    const text = `Достижение: ${read.text(entry, 'name')}`;
    const title = read.text(entry, 'title');
    return title === '' ? text : `${text} (титул: ${title})`;
}
