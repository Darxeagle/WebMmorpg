import { describe, it, expect } from 'vitest';
import { BotReachabilityModel } from '../../src/model/botReachability.js';

const START = 'https://t.me/webrpg_bot?start=game';
const auth = (over = {}) => ({ type: 'AuthResult', success: true, serverTime: 1, ...over });

describe('BotReachabilityModel', () => {
    it('starts unknown: no reachability, no link, not asked', () => {
        const m = new BotReachabilityModel();
        expect(m.reachable).toBe(null);
        expect(m.startUrl).toBe('');
        expect(m.allowAnswer).toBe(null);
        expect(m.allowAnswered).toBe(false);
    });

    it('reads botReachable and botStartUrl from the top level of an AuthResult', () => {
        const m = new BotReachabilityModel();
        m.applyAuth(auth({ botReachable: false, botStartUrl: START }));
        expect(m.reachable).toBe(false);
        expect(m.startUrl).toBe(START);
        m.applyAuth(auth({ botReachable: true, botStartUrl: START }));
        expect(m.reachable).toBe(true);
    });

    it('reads the PascalCase spelling too (AuthResult is dual-read)', () => {
        const m = new BotReachabilityModel();
        m.applyAuth(auth({ BotReachable: false, BotStartUrl: START }));
        expect(m.reachable).toBe(false);
        expect(m.startUrl).toBe(START);
    });

    it('absent (an old server, or a JSON null the router stripped) means never show', () => {
        const m = new BotReachabilityModel();
        m.applyAuth(auth());
        expect(m.reachable).toBe(null);
        m.applyAuth(auth({ botReachable: false }));
        m.applyAuth(auth({ botReachable: null }));
        expect(m.reachable).toBe(null);
    });

    it('a non-boolean botReachable is unknown, not "false"', () => {
        const m = new BotReachabilityModel();
        m.applyAuth(auth({ botReachable: 'false' }));
        expect(m.reachable).toBe(null);
    });

    it('a failed AuthResult says nothing', () => {
        const m = new BotReachabilityModel();
        m.applyAuth(auth({ botReachable: false, botStartUrl: START }));
        m.applyAuth({ type: 'AuthResult', success: false, message: 'invalid session' });
        expect(m.reachable).toBe(false);
        expect(m.startUrl).toBe(START);
    });

    it('only the bot\'s t.me link is kept as the Start link', () => {
        const m = new BotReachabilityModel();
        for (const bad of ['', 'http://t.me/x', 'https://evil.example/t.me/x', 'javascript:alert(1)', 'tg://resolve?domain=x']) {
            m.applyAuth(auth({ botReachable: false, botStartUrl: bad }));
            expect(m.startUrl).toBe('');
        }
        m.applyAuth(auth({ botReachable: false, botStartUrl: 'https://t.me/x?start=game' }));
        expect(m.startUrl).toBe('https://t.me/x?start=game');
    });

    it('BotReachability{reachable} updates the flag and keeps the link', () => {
        const m = new BotReachabilityModel();
        m.applyAuth(auth({ botReachable: false, botStartUrl: START }));
        m.applyReachability({ reachable: true });
        expect(m.reachable).toBe(true);
        expect(m.startUrl).toBe(START);
        m.applyReachability({ reachable: false });
        expect(m.reachable).toBe(false);
    });

    it('a malformed BotReachability payload is ignored', () => {
        const m = new BotReachabilityModel();
        m.applyAuth(auth({ botReachable: false }));
        for (const bad of [undefined, null, {}, { reachable: 'yes' }, { reachable: null }]) m.applyReachability(bad);
        expect(m.reachable).toBe(false);
    });

    it('botBlocked counts only next to botReachable false, camelCase or PascalCase; absent means not blocked', () => {
        const m = new BotReachabilityModel();
        expect(m.blocked).toBe(false);
        m.applyAuth(auth({ botReachable: false, botBlocked: true, botStartUrl: START }));
        expect(m.blocked).toBe(true);
        m.applyAuth(auth({ botReachable: false, BotBlocked: true }));
        expect(m.blocked).toBe(true);
        m.applyAuth(auth({ botReachable: false }));
        expect(m.blocked).toBe(false);
        m.applyAuth(auth({ botReachable: true, botBlocked: true }));
        expect(m.blocked).toBe(false);
        m.applyAuth(auth({ botReachable: null, botBlocked: true }));
        expect(m.blocked).toBe(false);
        m.applyAuth(auth({ botReachable: false, botBlocked: 'true' }));
        expect(m.blocked).toBe(false);
    });

    it('BotReachability{reachable, blocked} follows the block: a block comes in, a Start (reachable) clears it, an old answer without it means not blocked', () => {
        const m = new BotReachabilityModel();
        m.applyAuth(auth({ botReachable: true, botStartUrl: START }));
        m.applyReachability({ reachable: false, blocked: true });
        expect([m.reachable, m.blocked, m.startUrl]).toEqual([false, true, START]);
        m.applyReachability({ reachable: false });
        expect(m.blocked).toBe(false);
        m.applyReachability({ reachable: false, blocked: true });
        m.applyReachability({ reachable: true, blocked: true });
        expect([m.reachable, m.blocked]).toEqual([true, false]);
    });

    it('a change of the block alone is a change (the views refresh)', () => {
        const m = new BotReachabilityModel();
        m.applyAuth(auth({ botReachable: false, botStartUrl: START }));
        let n = 0;
        m.on('changed', () => { n++; });
        m.applyReachability({ reachable: false, blocked: true });
        expect(n).toBe(1);
        m.applyReachability({ reachable: false, blocked: true });
        expect(n).toBe(1);
    });

    it('records the answer to the write-access popup, yes or no', () => {
        const m = new BotReachabilityModel();
        m.setAllowAnswer(false);
        expect(m.allowAnswer).toBe(false);
        expect(m.allowAnswered).toBe(true);
        m.setAllowAnswer(true);
        expect(m.allowAnswer).toBe(true);
        expect(m.allowAnswered).toBe(true);
    });

    it('emits changed only when something really changed', () => {
        const m = new BotReachabilityModel();
        let n = 0;
        m.on('changed', () => { n++; });
        m.applyAuth(auth({ botReachable: false, botStartUrl: START }));
        expect(n).toBe(1);
        m.applyAuth(auth({ botReachable: false, botStartUrl: START }));
        m.applyReachability({ reachable: false });
        expect(n).toBe(1);
        m.applyReachability({ reachable: true });
        m.setAllowAnswer(true);
        m.setAllowAnswer(true);
        expect(n).toBe(3);
    });

    it('reset forgets everything (another account)', () => {
        const m = new BotReachabilityModel();
        m.applyAuth(auth({ botReachable: false, botBlocked: true, botStartUrl: START }));
        m.setAllowAnswer(false);
        let n = 0;
        m.on('changed', () => { n++; });
        m.reset();
        expect([m.reachable, m.blocked, m.startUrl, m.allowAnswer]).toEqual([null, false, '', null]);
        expect(n).toBe(1);
        m.reset();
        expect(n).toBe(1);
    });
});
