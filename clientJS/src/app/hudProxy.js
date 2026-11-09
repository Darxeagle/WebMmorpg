// The object app.js talks to as `game.hud` (D21). The real HUD is drawn inside the world's Pixi canvas (gui/hud/index.js) and only exists while the
// world runs; app.js needs a stable handle from the moment the game is assembled (createGame) until the player leaves. This proxy is that handle:
//
//   const hud = createHudProxy();
//   hud.events          Emitter, the gui HUD's events re-emitted: 'logout', 'switch_character', 'link_account', 'openWindow'(name)
//   hud.setActive(b)    show / hide the HUD (remembered; applied to the gui HUD when it attaches)
//   hud.showNotice(t)   the centred pill ('' clears it); remembered like setActive
//   hud.flash(text)     the short feedback line above the hotbar (dropped while no gui HUD is attached)
//   hud.showBanner() / hud.hideBanner()   the reconnect strip in the canvas; returns false while no gui is attached (the caller then uses its DOM one)
//   hud.hasGui()        whether the real HUD is attached (the world runs)
//   hud.attach(guiHud) / hud.detach(guiHud)   called by gui/gameGui.js when the world starts / ends
// A hotbar press needs no wiring here: the gui HUD is created with the controllers and calls controllers.hotbar.press itself.

import { Emitter } from '../core/emitter.js';

const FORWARDED = ['logout', 'switch_character', 'link_account', 'openWindow'];

export function createHudProxy() {
    const events = new Emitter();
    let gui = null;
    let offs = [];
    let active = false;
    let notice = '';

    const api = {
        events,
        isActive: () => active,
        hasGui: () => gui !== null,
        setActive(on) {
            active = Boolean(on);
            if (gui) gui.setActive(active);
        },
        showNotice(text) {
            notice = String(text || '');
            if (gui) gui.showNotice(notice);
        },
        flash(text) {
            if (gui) gui.flash(text);
        },
        showBanner(text) {
            if (!gui) return false;
            gui.banner.show(text);
            return true;
        },
        hideBanner() {
            if (!gui) return false;
            gui.banner.hide();
            return true;
        },
        attach(guiHud) {
            api.detach(gui);
            gui = guiHud;
            offs = FORWARDED.map((name) => guiHud.events.on(name, (...args) => events.emit(name, ...args)));
            guiHud.setActive(active);
            guiHud.showNotice(notice);
        },
        detach(guiHud) {
            if (!gui || (guiHud && guiHud !== gui)) return;
            for (const off of offs) off();
            offs = [];
            gui = null;
        },
    };
    return api;
}
