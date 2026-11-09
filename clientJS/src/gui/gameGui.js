// The in-game interface of the real game, assembled (D21): everything the player sees besides the world is drawn INSIDE the one Pixi canvas, because
// any DOM element above the animated canvas makes it vanish in Telegram's Android WebView. world/gameWorld.js `startWorld` calls this once the
// renderer exists (a dynamic import: it lives in the world chunk) and disposes it with the world.
//
//   const gg = createGameGui({ renderer, host, viewport, icons, session, state, controllers, hudProxy, win, doc, query, perf, fpsExtras });
//   gg.update(dtMs)          once per frame BEFORE renderer.render: layout flush, per-frame widgets
//   gg.stick.events          Emitter 'change' {active, dx, dy} - feeds the existing `inputs.stick` contract of world/worldInput.js
//   gg.isTyping()            true while a gui text field holds the keyboard (worldInput's `typing`)
//   gg.blocked()             true while a window / dialog is open (worldInput's `blocked`: WASD then walks nobody)
//   gg.releaseFocus()        a tap in the world lets go of the text field (and with it the on-screen keyboard)
//   gg.gui / gg.hud / gg.windows / gg.chat / gg.stick / gg.keyboard / gg.badge / gg.perfOverlay     the pieces (tests, tools)
//   gg.dispose()             tears everything down (and detaches the app's HUD proxy)
//
// Wiring: the HUD (gui/hud/index.js) owns the layout; its `slots` get the chat and the stick; the windows (gui/windows) mount on the same gui; the
// HUD layout rides the chat bar above the on-screen keyboard (gui.events 'keyboard' -> relayout; chat.onCompose -> hud.mounts.setComposing). `hudProxy` (app/hudProxy.js) is the object app.js talks to; it is
// attached to the real HUD here (without one, e.g. in a demo, the HUD is simply switched on).

import { createGui } from './core/gui.js';
import { ctx } from './core/context.js';
import { createHudGui } from './hud/index.js';
import { Chat } from './hud/chat.js';
import { Stick } from './hud/stick.js';
import { createKeyboard } from './keyboard/keyboard.js';
import { mountWindowsGui } from './windows/index.js';
import { createDebugBadge } from './hud/debugBadge.js';
import { createPerfOverlay } from './hud/perfOverlay.js';

export function createGameGui({
    renderer, host = null, viewport = null, icons = null, session, state, controllers = null, hudProxy = null,
    win = globalThis.window, doc = win && win.document, query = null, perf = null, fpsExtras = null,
}) {
    const q = query || (session && session.config && session.config.query) || {};
    const gui = createGui({ renderer, viewport, host, win, doc });
    ctx.icons = icons; // the item icon pictures (ItemIcon widgets read them from here)
    const keyboard = createKeyboard(gui);
    const hud = createHudGui({
        gui, state, session, commands: session.commands, controllers, renderer, win, doc, clock: session.clock, query: q, fpsExtras,
    });

    // ---- chat and stick fill the HUD's slots ------------------------------------------------------------------------------------------
    const chat = new Chat({ state, commands: session.commands, isActive: () => hud.isActive(), doc, slotted: true });
    hud.slots.chat.add(chat);
    const stick = new Stick({ controls: state.controls, anchor: 'top-left', to: 'parent', dx: 0, dy: 0 });
    hud.slots.stick.add(stick);

    // ---- windows ----------------------------------------------------------------------------------------------------------------------
    const windows = mountWindowsGui({ gui, state, session, commands: session.commands, controllers, hudEvents: hud.events });

    // The on-screen keyboard covers the lower part of the screen: lift the chat's slot so the input row stays visible above it.
    function liftChat() {
        // The HUD layout places the chat bar itself (above the keyboard while composing, in either orientation): just lay it out again.
        hud.mounts.relayout();
    }
    // Typing into the chat bar (the keyboard or a physical Enter) dissolves the rest of the HUD and opens the history sheet.
    chat.onCompose = (on) => hud.mounts.setComposing(on);
    const offs = [
        gui.events.on('keyboard', () => { gui.flush(); liftChat(); }),
        gui.events.on('resize', () => { if (gui.keyboard && gui.keyboard.isOpen) { gui.flush(); liftChat(); } }),
        // The tap that closed a window must not steer with the stick under it (Godot's deaf frame).
        gui.events.on('modal', (open) => { if (!open) stick.ignorePressesThisFrame(); }),
    ];

    // ---- debug aids drawn in the gui (a DOM element above the animated canvas would hide it) ----------------------------------------
    const badge = createDebugBadge({ layer: gui.layers.overlay });
    const perfOverlay = createPerfOverlay({ layer: gui.layers.overlay, perf });
    perfOverlay.setVisible(true);

    if (hudProxy) hudProxy.attach(hud);
    else hud.setActive(true);

    let disposed = false;
    return {
        gui, hud, windows, chat, stick, keyboard, badge, perfOverlay,
        update(dtMs) { gui.update(dtMs); },
        isTyping: () => gui.focus.isTyping(),
        blocked: () => gui.modal.isOpen,
        releaseFocus: () => gui.focus.clear(),
        dispose() {
            if (disposed) return;
            disposed = true;
            if (hudProxy) hudProxy.detach(hud);
            for (const off of offs) off();
            windows.dispose();
            perfOverlay.dispose();
            badge.dispose();
            hud.dispose();
            gui.dispose();
        },
    };
}
