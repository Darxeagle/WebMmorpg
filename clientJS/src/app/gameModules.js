// Everything the in-game side needs, behind ONE dynamic import (app.js `loadGame`): its own chunk, without Pixi. The in-game interface (HUD,
// windows, stick, chat, keyboard) is NOT here: it is drawn inside the Pixi canvas and built by the world (gui/gameGui.js) when the world starts.
import * as telegramEnv from '../net/telegramEnv.js';
import { GameState } from '../model/gameState.js';
import { registerAllHandlers } from './handlers/index.js';
import { createControllers } from './controllers/index.js';
import { createHudProxy } from './hudProxy.js';
import { defaultControlScheme } from './appFlow.js';
import { BotBannerController } from './controllers/botBannerController.js';
import { createBotAccess } from '../telegram/botAccess.js';
import botBannerData from '../data/botBanner.json';

export { GameState, registerAllHandlers, createHudProxy, createControllers };

/**
 * Assembles the whole in-game side over one Session: GameState (control scheme from storage or the platform default), the
 * packet handlers on the session's router, the gameplay controllers (with the bot banner's controller, over `session.botReach`) and the HUD proxy
 * (hudProxy.js: the real HUD is built inside the canvas when the world starts and attached to it; a hotbar press and the armed-skill light are wired there). The caller listens to
 * `hud.events` ('logout', 'switch_character', 'link_account') itself.
 *
 * @param {object} o
 * @param {object} o.session  net/session.js Session (router, clock, commands, config)
 * @param {Window} o.win @param {Document} o.doc
 * @param {{getItem: Function, setItem: Function}|null} [o.storage]  the GameState preference store
 * @returns {{state: GameState, hud: object, controllers: object}}
 */
export function createGame({ session, win, doc, storage = null }) {
    const state = new GameState({ storage });
    const nav = (win && win.navigator) || {};
    state.controls.loadFromStorage(defaultControlScheme({
        userAgent: nav.userAgent || '',
        tgPlatform: telegramEnv.platform(telegramEnv.readTg(win)),
        maxTouchPoints: nav.maxTouchPoints || 0,
        phoneParam: session.config && session.config.query && session.config.query.phone !== undefined ? String(session.config.query.phone) : null,
    }));
    registerAllHandlers(session.router, state, { clock: session.clock, commands: session.commands });
    const hud = createHudProxy();
    // The gameplay controllers live as long as the game object; they forget their state on `reset_done`.
    const botBanner = new BotBannerController({ state, bot: session.botReach, commands: session.commands, access: createBotAccess({ win }), data: botBannerData, storage });
    const controllers = createControllers({ state, commands: session.commands, clock: session.clock, session, botBanner });
    return { state, hud, controllers };
}
