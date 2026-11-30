import { num } from './fmt.js';
import * as read from '../model/read.js';
import { t, tn, tid } from '../i18n/index.js';

/**
 * Objective kind -> { id, any } map for stating a quest's concrete objective target. Track has no entry: its objective is a
 * signpost group, not one named NPC / item / resource node. Shared by the quest window, the quest log and the HUD tracker so
 * "Kill: Keltir" reads identically everywhere. `id` is the string id of the whole line ("Kill: {target}"), `any` the id of the line the
 * objective reads when the server names no target ("Sell: any item"); '' means the kind always names its target (no "any" text, the label
 * stays null). Such a quest still HAS an objective (a counter and a progress bar). Port of quest_objective_text.gd.
 */
export const OBJECTIVE_KINDS = Object.freeze({
    Kill: { id: tid('quest.objective.kill'), any: '' },
    Gather: { id: tid('quest.objective.gather'), any: '' },
    Collect: { id: tid('quest.objective.collect'), any: '' },
    Talk: { id: tid('quest.objective.talk'), any: '' },
    Equip: { id: tid('quest.objective.equip'), any: tid('quest.objective.equip_any') },
    UseSkill: { id: tid('quest.objective.use_skill'), any: tid('quest.objective.use_skill_any') },
    Sell: { id: tid('quest.objective.sell'), any: tid('quest.objective.sell_any') },
    Buy: { id: tid('quest.objective.buy'), any: tid('quest.objective.buy_any') },
    Craft: { id: tid('quest.objective.craft'), any: tid('quest.objective.craft_any') },
    EnterZone: { id: tid('quest.objective.enter_zone'), any: '' },
});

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
        return entry !== null && entry.any !== '' ? t(entry.any) : null;
    }
    return t(entry !== null ? entry.id : tid('quest.objective.unknown_kind'), { target: q.objectiveTargetName });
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
 * "Reward: 50 exp, 20 gold, Wolf Pelt x3, Skill: Heroic Strike", or "" when the quest has no reward set (0 = unused). The skill part
 * reads `rewardSkillName` (the name of the skill the turn-in teaches; absent or null on a quest that teaches none).
 */
export function rewardLine(q) {
    const parts = [];
    if (Number(q.rewardExp ?? 0) > 0) parts.push(t('quest.reward.exp', { amount: num(q.rewardExp) }));
    if (Number(q.rewardGold ?? 0) > 0) parts.push(t('quest.reward.gold', { amount: num(q.rewardGold) }));
    if (q.rewardItemName != null && String(q.rewardItemName) !== '') {
        parts.push(t('quest.reward.item', { name: q.rewardItemName, count: num(q.rewardItemCount ?? 1) }));
    }
    const skillName = read.text(q, 'rewardSkillName');
    if (skillName !== '') parts.push(t('quest.reward.skill', { name: skillName }));
    return parts.length > 0 ? t('quest.reward', { parts: parts.join(', ') }) : '';
}

/**
 * "Report to Weaver Edda" for an accepted quest in the NPC dialogue whose finisher (`turnInNpcName`) is somebody other than the
 * NPC whose window is open; "" when the field is absent, empty or names this very NPC.
 */
export function reportHint(q, hereNpcName) {
    const turnIn = read.text(q, 'turnInNpcName');
    return turnIn === '' || turnIn === hereNpcName ? '' : t('quest.report_to', { name: turnIn });
}

/** "Hand in to Weaver Edda" for an OFFERED quest whose finisher is somebody other than the NPC whose window is open; "" otherwise. */
export function handInHint(q, hereNpcName) {
    const turnIn = read.text(q, 'turnInNpcName');
    return turnIn === '' || turnIn === hereNpcName ? '' : t('quest.hand_in_to', { name: turnIn });
}

/** True for a repeatable quest (a bounty): `repeatable` is additive, so an absent or null flag reads false. */
export function isRepeatable(q) {
    return read.flag(q, 'repeatable');
}

/** The small tag every quest view shows on a repeatable quest, "" otherwise. */
export function repeatableTag(q) {
    return isRepeatable(q) ? t('quest.repeatable') : '';
}

/**
 * The state word of a Completed quest in the log: a handed-in repeatable stays in the log as Completed until the board offers it
 * again on a later UTC day, so it reads "Done today"; any other completed quest keeps the generic "completed".
 */
export function completedStatus(q) {
    return isRepeatable(q) ? t('quest.done_today') : t('quest.status.completed');
}

/** "Completed 3 times" for a completed repeatable quest handed in more than once (`timesCompleted` is additive: absent reads 0), else "". */
export function timesCompletedLine(q) {
    if (!isRepeatable(q) || read.text(q, 'state') !== 'Completed') return '';
    const n = Math.trunc(read.num(q, 'timesCompleted'));
    if (n <= 1) return '';
    return tn('quest.times_completed', n);
}

/**
 * The quest log's hand-in line: "Turn in to Weaver Edda" once the quest is ready, "Report to Weaver Edda" while it is not,
 * "Ready to turn in" for a ready quest whose finisher is unknown (older server), "" otherwise. A completed repeatable quest
 * carries its times-completed line here instead (the one spot a Completed card has for a muted line).
 */
export function logTurnInHint(q) {
    if (read.text(q, 'state') === 'Completed') return timesCompletedLine(q);
    const turnIn = read.text(q, 'turnInNpcName');
    if (read.flag(q, 'readyToTurnIn')) return turnIn !== '' ? t('quest.turn_in_to', { name: turnIn }) : t('quest.ready_to_turn_in');
    return turnIn !== '' ? t('quest.report_to', { name: turnIn }) : '';
}

/** Progress ratio 0..1 for a quest object, or -1 when it has no `target` (a not-yet-accepted offer) or no objective at all. */
export function progressRatio(q) {
    if (q.target == null || !hasObjective(q)) return -1;
    const target = Number(q.target);
    if (target <= 0) return 0;
    return Math.min(1, Math.max(0, Number(q.progress ?? 0) / target));
}
