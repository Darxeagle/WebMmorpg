import { TargetingController } from './targetingController.js';
import { HotbarController, slotForKey } from './hotbarController.js';
import { WorldClickController, BUTTON_LEFT, BUTTON_RIGHT } from './worldClickController.js';
import { StickMoveController } from './stickMoveController.js';
import { AutoAttackController, TUNING as AUTO_ATTACK_TUNING } from './autoAttackController.js';
import { AutoBattleLink, ANSWER_TIMEOUT_MS } from './autoBattleLink.js';
import { ItemUseController } from './itemUseController.js';
import { HintDirector } from '../hintDirector.js';

export {
    TargetingController, HotbarController, WorldClickController, StickMoveController, AutoAttackController, AutoBattleLink,
    ItemUseController, HintDirector,
    slotForKey, BUTTON_LEFT, BUTTON_RIGHT, AUTO_ATTACK_TUNING, ANSWER_TIMEOUT_MS,
};

/** How often the auto modes look at the world (5 Hz): Auto-attack's upkeep, the Auto-battle link's answer timeout and the onboarding hint director. */
export const AUTOPILOT_TICK_MS = 200;

/**
 * Builds every gameplay controller over one GameState and wires them together the way the Godot `Session._setup_controls`
 * does. Port of that function; the controllers are pure (no DOM, no timers of their own): the caller drives them from its
 * frame loop with `update(dtMs, nowMs)`.
 *
 * @param {object} o
 * @param {import('../../model/gameState.js').GameState} o.state
 * @param {import('../../net/commands.js').GameCommands} o.commands  outgoing packets (`session.commands`)
 * @param {{now: () => number}} o.clock  the server clock (`session.clock`); every time here is server ms
 * @param {{on: Function}} [o.session]  optional: `connectionClosed` drops the held input
 * @param {import('./botBannerController.js').BotBannerController} [o.botBanner]  optional: the "let the bot write to you" strip's controller (built by createGame); driven by `update`
 * @returns {{
 *   targeting: TargetingController, hotbar: HotbarController, click: WorldClickController, stick: StickMoveController,
 *   autoAttack: AutoAttackController, autoBattle: AutoBattleLink, itemUse: ItemUseController, hints: HintDirector, botBanner: BotBannerController | null,
 *   update: (dtMs: number, nowMs?: number) => void, dropHeldInput: () => void, reset: () => void, dispose: () => void,
 * }}
 *
 * What the callers feed:
 *   - the world input: `click.handleClickOn(button, hit, ground, force)` for the mouse, `click.handleTapOn(hit, ground)`
 *     for a finger; `stick.setInput({active, dx, dy})` whenever the pad / WASD changes; `hotbar.updateAim(worldPos)` on
 *     pointer move while `hotbar.isAiming()`, `hotbar.cancelAim()` on Escape; `reset()` when the page is hidden or loses
 *     focus or a window opens (it drops the held stick without a packet);
 *   - the HUD: `hotbar.press(templateId, force)` for a slot or a number key; `state.controls` for the scheme and the
 *     auto-mode buttons (the controllers react to its 'changed'); `state.autopilot.text()` for the badge;
 *   - the frame loop: `update(dtMs, nowMs)` every frame.
 *
 * Wired here (all through GameState events, which the packet handlers emit): `own_cast_started` (the stick yields,
 * Auto-attack waits the cast out), `own_cast_interrupted` and `combat_hit` (Auto-attack), `auto_battle_status` (the
 * Auto-battle link), `map_change_requested` and `session_replaced` (the held input is dropped), `reset_done` (stick,
 * Auto-attack and link forget everything), and `controls` changes.
 */
export function createControllers({ state, commands, clock, session = null, botBanner = null }) {
    const targeting = new TargetingController(state, commands);
    const hotbar = new HotbarController(state, commands, clock);
    const click = new WorldClickController(state, commands, targeting, hotbar);
    const stick = new StickMoveController(state, commands, targeting);
    // THE ordering contract of the two auto modes: Auto-attack is built BEFORE the Auto-battle link, and the emitter calls
    // listeners in subscription order, so on `controls` 'changed' Auto-attack reacts first. Switching from an Auto-attack
    // fight to Auto-battle therefore sends its AttackStop before the link's SetAutoBattle(on); the reverse switch sends the
    // OFF at once. (Pinned by tests/controllers/controllers.test.js.)
    const autoAttack = new AutoAttackController(state, commands, targeting, clock);
    const autoBattle = new AutoBattleLink(state, commands, clock);
    const itemUse = new ItemUseController(state, commands, clock);
    // The onboarding hints: it only reads the models and writes state.hints (the HUD row draws it), so it has no ordering contract.
    const hints = new HintDirector({ state, clock });

    const offs = [
        stick.on('engaged', () => autoAttack.setManualInput(true, clock.now())),
        stick.on('released', () => autoAttack.setManualInput(false, clock.now())),
        // A skill cast by hand makes the stick yield (Godot: Session.on_own_cast_started calls the stick first).
        state.on('own_cast_started', (skillId) => stick.onOwnCastStarted(skillId)),
        // Nothing of the old map's held input carries over (Auto-attack's fight goes with the selection, which the handler
        // clears; Auto-battle's stop comes from the server as a status).
        state.on('map_change_requested', () => stick.reset()),
        // The character was taken by another login; the socket closes next.
        state.on('session_replaced', () => stick.reset()),
        // Leaving or switching the scheme: the stick is let go like a normal release (one StopMove if it was walking).
        state.controls.on('scheme_changed', () => stick.setInput({ active: false })),
    ];
    if (session && typeof session.on === 'function') {
        // The socket closed: a key or finger released meanwhile would never be seen.
        offs.push(session.on('connectionClosed', () => stick.reset()));
    }

    let acc = 0;
    return {
        targeting,
        hotbar,
        click,
        stick,
        autoAttack,
        autoBattle,
        /** The quick-use key: `itemUse.useFirstUsable()`. */
        itemUse,
        /** The onboarding hint director (ticks at 5 Hz from update); what it shows is `state.hints`. */
        hints,
        /** The "let the Telegram bot write to you" strip's controller (null when none was given); the HUD strip draws its `view()`. */
        botBanner,

        /**
         * The per-frame work: the stick every frame; Auto-attack's upkeep and the Auto-battle answer timeout at 5 Hz.
         * `nowMs` is the server clock (`clock.now()` when omitted).
         */
        update(dtMs, nowMs = clock.now()) {
            stick.update(nowMs);
            if (botBanner) botBanner.update(dtMs);
            acc += Math.max(0, dtMs);
            if (acc >= AUTOPILOT_TICK_MS) {
                // A long gap (a hidden tab, a stalled frame) is ONE tick, not a catch-up burst.
                acc = acc % AUTOPILOT_TICK_MS;
                autoAttack.tick(nowMs);
                autoBattle.tick(nowMs);
                hints.tick(nowMs);
            }
        },

        /** Forgets whatever holds the character walking (the stick) without sending a packet: hidden / blur / window open. */
        dropHeldInput() {
            stick.reset();
        },

        /** Same as dropHeldInput (the name the brief gives it): hidden page, lost focus, a window opened. */
        reset() {
            stick.reset();
        },

        dispose() {
            for (const off of offs) off();
            offs.length = 0;
            stick.dispose();
            autoAttack.dispose();
            autoBattle.dispose();
            hints.dispose();
            if (botBanner) botBanner.dispose();
        },
    };
}
