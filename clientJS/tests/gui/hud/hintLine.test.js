import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHintLine, MAX_WIDTH } from '../../../src/gui/hud/hintLine.js';
import { createHudGui } from '../../../src/gui/hud/index.js';
import { makeHudEnv } from './hudEnv.js';

let env;
beforeEach(() => { env = makeHudEnv({ w: 800, h: 800 }); });
afterEach(() => env.dispose());

function makeHud(o = {}) {
    env.state.beginSession(1);
    const hud = createHudGui({ gui: env.gui, state: env.state, renderer: env.renderer, clock: env.clock, ...o });
    hud.setActive(true);
    env.frame();
    env.frame();
    return hud;
}

describe('hint line', () => {
    it('is hidden until a hint is shown, shows its text, and hides when it ends', () => {
        const line = createHintLine({ hints: env.state.hints });
        expect(line.isShown()).toBe(false);
        expect(line.text()).toBe('');
        env.state.hints.showHint('first_move', 'Кликните правой кнопкой мыши по земле, чтобы идти.');
        expect(line.isShown()).toBe(true);
        expect(line.text()).toBe('Кликните правой кнопкой мыши по земле, чтобы идти.');
        env.state.hints.endHint();
        expect(line.isShown()).toBe(false);
        expect(line.text()).toBe('');
        line.dispose();
    });

    it('picks up a hint that is already on screen when it is built', () => {
        env.state.hints.showHint('x', 'Уже на экране');
        const line = createHintLine({ hints: env.state.hints });
        expect(line.text()).toBe('Уже на экране');
        line.dispose();
    });

    it('stops listening after dispose', () => {
        const line = createHintLine({ hints: env.state.hints });
        line.dispose();
        expect(() => env.state.hints.showHint('x', 'text')).not.toThrow();
    });

    it('wraps instead of widening past the span it was given, and never exceeds MAX_WIDTH', () => {
        const line = createHintLine({ hints: env.state.hints });
        env.state.hints.showHint('x', 'я'.repeat(300));
        env.frame();
        line.setSpan(10000);
        env.frame();
        expect(line.widget.w).toBeLessThanOrEqual(MAX_WIDTH);
        line.setSpan(200);
        env.frame();
        expect(line.widget.w).toBeLessThanOrEqual(200);
        line.dispose();
    });
});

describe('hint line in the HUD', () => {
    const TEXT = 'Кликните левой кнопкой по монстру, чтобы выбрать его.';

    it('landscape: centred on the screen right under the character, clear of the chat bar', () => {
        env.dispose();
        env = makeHudEnv({ w: 1400, h: 800 });
        const hud = makeHud();
        env.state.hints.showHint('monster_near', TEXT);
        env.frame();
        env.frame();
        const hint = hud.parts.hint.widget;
        expect(hint.visible).toBe(true);
        expect(Math.abs(hint.x + hint.w / 2 - 700)).toBeLessThanOrEqual(1);
        expect(hint.y).toBeGreaterThan(400); // under the hero at the centre
        expect(hint.y).toBeLessThan(400 + 80);
    });

    it('upright: centred under the character, between the menu column and the skills column', () => {
        env.dispose();
        env = makeHudEnv({ w: 390, h: 844, scale: 390 / 360 });
        env.state.isGuest = true;
        const hud = makeHud();
        env.state.hints.showHint('first_move', 'Идите джойстиком слева внизу или клавишами WASD, чтобы начать путь.'.repeat(2));
        env.frame();
        env.frame();
        env.frame();
        const hint = hud.parts.hint.widget;
        const rt = hud.parts.layout.parts.rightTop;
        expect(hint.visible).toBe(true);
        expect(hint.y).toBeGreaterThan(env.gui.size.uiH / 2);
        expect(Math.abs(hint.x + hint.w / 2 - env.gui.size.uiW / 2)).toBeLessThanOrEqual(1);
        expect(hint.x + hint.w).toBeLessThanOrEqual(rt.x); // the menu column keeps its room
        expect(hint.x).toBeGreaterThanOrEqual(0);
    });

    it('does not move the left column or the toast stack', () => {
        const hud = makeHud();
        const toasts = env.gui.toasts;
        const before = toasts.bottomOffset;
        const lt = hud.parts.layout.parts.leftTop;
        const ltY = lt.y;
        env.state.hints.showHint('monster_near', TEXT);
        env.frame();
        env.frame();
        expect(hud.parts.hint.widget.visible).toBe(true);
        expect(toasts.bottomOffset).toBe(before);
        expect(lt.y).toBe(ltY);
    });

    it('is removed with the HUD', () => {
        const hud = makeHud();
        env.state.hints.showHint('monster_near', TEXT);
        hud.dispose();
        expect(() => env.state.hints.endHint()).not.toThrow();
    });
});
