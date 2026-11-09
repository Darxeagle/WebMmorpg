import { describe, it, expect, beforeEach } from 'vitest';
import { useDocument } from '../../src/ui/dom.js';
import { createGame } from '../../src/app/gameModules.js';
import { BotReachabilityModel } from '../../src/model/botReachability.js';
import { makeRouter } from '../handlers/harness.js';
import { makeFakeDocument, FakeNode } from '../ui/fakeDom.js';

let doc;
let win;
let sent;
let session;

beforeEach(() => {
    doc = makeFakeDocument();
    useDocument(doc);
    win = new FakeNode('window');
    win.innerWidth = 800;
    win.innerHeight = 600;
    win.navigator = { userAgent: 'Chrome', maxTouchPoints: 0 };
    sent = [];
    const commands = new Proxy({}, { get: (_t, name) => (...args) => { sent.push([String(name), ...args]); return true; } });
    session = { router: makeRouter(), clock: { now: () => 1_000_000 }, commands, botReach: new BotReachabilityModel(), config: { staticBase: 'http://static.test' } };
});

const skill = (templateId, over = {}) => ({ templateId, name: `S${templateId}`, manaCost: 5, cooldownMs: 1000, range: 100, class: 'Skill', tooltipLines: [], ...over });

describe('createGame', () => {
    it('assembles state, the HUD proxy and the controllers over one session', () => {
        const game = createGame({ session, win, doc, storage: null });
        expect(Object.keys(game).sort()).toEqual(['controllers', 'hud', 'state']);
        expect(game.hud.isActive()).toBe(false);
        expect(game.hud.hasGui()).toBe(false); // the real HUD lives in the canvas and attaches when the world starts
        expect(game.state.controls.isJoystick()).toBe(false); // desktop UA: mouse scheme
        expect(session.router.routes.size).toBeGreaterThan(10); // the packet handlers are registered
    });

    it('builds the bot banner controller over the session bot model and hands it to the controllers', () => {
        const game = createGame({ session, win, doc, storage: null });
        expect(game.controllers.botBanner).toBeTruthy();
        expect(game.controllers.botBanner.bot).toBe(session.botReach);
        expect(game.controllers.botBanner.view().show).toBe(false); // not Telegram, nothing known yet
    });

    it('a hotbar press reaches the hotbar controller', () => {
        const game = createGame({ session, win, doc, storage: null });
        game.state.hotbar.setCatalog([skill(1)]);
        game.controllers.hotbar.press(1, false);
        expect(sent.map((c) => c[0])).toContain('castSkillStart');
    });
});
