// Helpers shared by the packet handler modules.

/**
 * Registers game routes on `router`: the handler gets `(payload, envelope)` with `payload` never undefined, and is
 * skipped while no character is in play (the real server creates the actor at SelectCharacter, so nearby spawns can
 * land before the session began, and stragglers can follow a return to the lobby; every game handler assumes
 * `state.selfPlayer` exists). The session layer's own packet gate stays the first line of defence; this one makes the
 * handlers safe on their own.
 */
export function gameRoutes(router, state) {
    return (type, fn) => {
        router.on(type, (payload, envelope) => {
            if (!state.isInGame()) return;
            fn(payload ?? {}, envelope);
        });
    };
}

/**
 * Drops the selection AND tells the server (the handler-side twin of the Godot TargetingController.clear_target): a
 * running swing is stopped when there was a target, a gather channel is stopped defensively, both rings go. The sends
 * are best-effort cleanup (no-ops while the socket is mid-reconnect).
 */
export function clearTarget(state, commands) {
    const t = state.targeting;
    if (t.hasTarget()) commands?.attackStop?.();
    commands?.gatherStop?.();
    t.clearTarget();
    t.clearInteract();
}
