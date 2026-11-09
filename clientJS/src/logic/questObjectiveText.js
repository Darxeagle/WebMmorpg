import { num } from './fmt.js';
import * as read from '../model/read.js';

/**
 * Objective kind -> { verb, any } map for stating a quest's concrete objective target. Track has no entry: its objective is a
 * signpost group, not one named NPC / item / resource node. Shared by the quest window, the quest log and the HUD tracker so
 * "Kill: Keltir" reads identically everywhere. `any` is what the objective reads when the server names no target ("Sell: any
 * item"); '' means the kind always names its target (no "any" text, the label stays null). Such a quest still HAS an objective
 * (a counter and a progress bar). Port of quest_objective_text.gd.
 */
export const OBJECTIVE_KINDS = Object.freeze({
    Kill: { verb: 'Kill', any: '' },
    Gather: { verb: 'Gather', any: '' },
    Collect: { verb: 'Collect', any: '' },
    Talk: { verb: 'Talk to', any: '' },
    Equip: { verb: 'Equip', any: 'any item' },
    UseSkill: { verb: 'Use', any: 'any skill' },
    Sell: { verb: 'Sell', any: 'any item' },
    Buy: { verb: 'Buy', any: 'any item' },
    Craft: { verb: 'Craft', any: 'any item' },
    EnterZone: { verb: 'Reach', any: '' },
});

/**
 * A repeatable quest (a bounty from a board NPC, `repeatable` on the QuestLog / NpcDialogue entries) wears this tag in the log, the
 * dialogue window and the tracker; once handed in it reads REPEATABLE_DONE_TODAY in the log (and is not in the tracker).
 */
export const REPEATABLE_TAG = 'Повторяемое';
export const REPEATABLE_DONE_TODAY = 'Выполнено сегодня';

/**
 * A quest may have NO objective (objectiveKind "None": "go and hand this to X"; progress / target are 0 / 0 and unreliable,
 * readyToTurnIn is true from the accept): this is the one test, and every view hides its objective line, progress bar and
 * "0/0" for such a quest. An absent kind (older server), Track (a signpost group, no name) and every kind in OBJECTIVE_KINDS
 * still count as an objective (a null target name on a newer kind means "any").
 */
export function hasObjective(q) {
    const kind = read.text(q, 'objectiveKind');
    if (kind === 'None') return false;
    if (kind === '' || kind === 'Track' || Object.hasOwn(OBJECTIVE_KINDS, kind)) return true;
    return read.text(q, 'objectiveTargetName') !== '';
}

/**
 * "Kill: Keltir" for a quest carrying a resolved objectiveTargetName, else null (Track, or the server could not resolve
 * a name); a newer kind with no name reads "Sell: any item". Callers decide what to do with null; this never invents a placeholder.
 */
export function objectiveTargetLabel(q) {
    if (!hasObjective(q)) return null;
    const kind = read.text(q, 'objectiveKind');
    const entry = Object.hasOwn(OBJECTIVE_KINDS, kind) ? OBJECTIVE_KINDS[kind] : null;
    if (q.objectiveTargetName == null || String(q.objectiveTargetName) === '') {
        return entry !== null && entry.any !== '' ? `${entry.verb}: ${entry.any}` : null;
    }
    return `${entry !== null ? entry.verb : 'Target'}: ${q.objectiveTargetName}`;
}

/**
 * "Kill: Keltir (0/3)", or a bare "(0/3)" when there is no resolved target. HUD tracker line. A quest with no objective reads
 * "Turn in to Weaver Edda" (never "(0/0)"), or "" when even the finisher is unknown.
 */
export function trackerText(q) {
    if (!hasObjective(q)) return logTurnInHint(q);
    const label = objectiveTargetLabel(q);
    const prefix = label !== null ? label + ' ' : '';
    return `${prefix}(${num(q.progress ?? 0)}/${num(q.target ?? 0)})`;
}

/**
 * "Reward: 50 exp, 20 gold, Wolf Pelt x3, Навык: Heroic Strike", or "" when the quest has no reward set (0 = unused). The skill part
 * reads `rewardSkillName` (the name of the skill the turn-in teaches; absent or null on a quest that teaches none).
 */
export function rewardLine(q) {
    const parts = [];
    if (Number(q.rewardExp ?? 0) > 0) parts.push(`${num(q.rewardExp)} exp`);
    if (Number(q.rewardGold ?? 0) > 0) parts.push(`${num(q.rewardGold)} gold`);
    if (q.rewardItemName != null && String(q.rewardItemName) !== '') {
        parts.push(`${q.rewardItemName} x${num(q.rewardItemCount ?? 1)}`);
    }
    const skillName = read.text(q, 'rewardSkillName');
    if (skillName !== '') parts.push(`Навык: ${skillName}`);
    return parts.length > 0 ? `Reward: ${parts.join(', ')}` : '';
}

/**
 * "Report to Weaver Edda" for an accepted quest in the NPC dialogue whose finisher (`turnInNpcName`) is somebody other than the
 * NPC whose window is open; "" when the field is absent, empty or names this very NPC.
 */
export function reportHint(q, hereNpcName) {
    const turnIn = read.text(q, 'turnInNpcName');
    return turnIn === '' || turnIn === hereNpcName ? '' : `Report to ${turnIn}`;
}

/** "Hand in to Weaver Edda" for an OFFERED quest whose finisher is somebody other than the NPC whose window is open; "" otherwise. */
export function handInHint(q, hereNpcName) {
    const turnIn = read.text(q, 'turnInNpcName');
    return turnIn === '' || turnIn === hereNpcName ? '' : `Hand in to ${turnIn}`;
}

/** True for a repeatable quest (a bounty): `repeatable` is additive, so an absent or null flag reads false. */
export function isRepeatable(q) {
    return read.flag(q, 'repeatable');
}

/** The small tag every quest view shows on a repeatable quest, "" otherwise. */
export function repeatableTag(q) {
    return isRepeatable(q) ? REPEATABLE_TAG : '';
}

/**
 * The state word of a Completed quest in the log: a handed-in repeatable stays in the log as Completed until the board offers it
 * again on a later UTC day, so it reads "Выполнено сегодня"; any other completed quest keeps the generic "completed".
 */
export function completedStatus(q) {
    return isRepeatable(q) ? REPEATABLE_DONE_TODAY : 'completed';
}

/** "Выполнено 3 раза" for a completed repeatable quest handed in more than once (`timesCompleted` is additive: absent reads 0), else "". */
export function timesCompletedLine(q) {
    if (!isRepeatable(q) || read.text(q, 'state') !== 'Completed') return '';
    const n = Math.trunc(read.num(q, 'timesCompleted'));
    if (n <= 1) return '';
    const mod100 = n % 100;
    const mod10 = n % 10;
    const word = mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? 'раза' : 'раз';
    return `Выполнено ${n} ${word}`;
}

/**
 * The quest log's hand-in line: "Turn in to Weaver Edda" once the quest is ready, "Report to Weaver Edda" while it is not,
 * "Ready to turn in" for a ready quest whose finisher is unknown (older server), "" otherwise. A completed repeatable quest
 * carries its times-completed line here instead (the one spot a Completed card has for a muted line).
 */
export function logTurnInHint(q) {
    if (read.text(q, 'state') === 'Completed') return timesCompletedLine(q);
    const turnIn = read.text(q, 'turnInNpcName');
    if (read.flag(q, 'readyToTurnIn')) return turnIn !== '' ? `Turn in to ${turnIn}` : 'Ready to turn in';
    return turnIn !== '' ? `Report to ${turnIn}` : '';
}

/** Progress ratio 0..1 for a quest object, or -1 when it has no `target` (a not-yet-accepted offer) or no objective at all. */
export function progressRatio(q) {
    if (q.target == null || !hasObjective(q)) return -1;
    const target = Number(q.target);
    if (target <= 0) return 0;
    return Math.min(1, Math.max(0, Number(q.progress ?? 0) / target));
}
