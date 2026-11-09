// The bot engagement wire (DECISIONS.md D3) on the client: the two new fields of AuthResult, the BotReachability packet, and the two outgoing packets.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GameCommands } from '../../src/net/commands.js';
import { LOBBY_PACKETS } from '../../src/net/session.js';
import { makeSession } from './testSession.js';

const START = 'https://t.me/webrpg_bot?start=game';

async function flush() {
    await vi.advanceTimersByTimeAsync(0);
}

async function connect(serverOptions = {}) {
    const made = makeSession(serverOptions);
    const pending = made.session.connectAndListCharacters();
    await flush();
    await pending;
    return made;
}

describe('outgoing packets', () => {
    function recorder() {
        const sent = [];
        const net = { send: (p) => { sent.push(p); return true; }, isOpen: () => true };
        return { sent, cmd: new GameCommands(net, { now: () => 777 }) };
    }

    it('ReportWriteAccess carries { allowed } as a real boolean', () => {
        const { sent, cmd } = recorder();
        expect(cmd.reportWriteAccess(true)).toBe(true);
        cmd.reportWriteAccess(false);
        cmd.reportWriteAccess(undefined);
        expect(sent.map((p) => [p.type, p.payload])).toEqual([
            ['ReportWriteAccess', { allowed: true }], ['ReportWriteAccess', { allowed: false }], ['ReportWriteAccess', { allowed: false }],
        ]);
    });

    it('RequestBotReachability has no payload', () => {
        const { sent, cmd } = recorder();
        cmd.requestBotReachability();
        expect(sent).toEqual([{ type: 'RequestBotReachability', clientTime: 777 }]);
        expect('payload' in sent[0]).toBe(false);
    });

    it('both are silent no-ops returning false while the socket is closed', () => {
        const cmd = new GameCommands({ send: () => false, isOpen: () => false }, { now: () => 1 });
        expect(cmd.reportWriteAccess(true)).toBe(false);
        expect(cmd.requestBotReachability()).toBe(false);
    });
});

describe('Session.botReach over the fake server', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
        vi.setSystemTime(1_800_000_000_000);
    });
    afterEach(() => { vi.useRealTimers(); });

    it('BotReachability is a lobby packet (account level)', () => {
        expect(LOBBY_PACKETS.has('BotReachability')).toBe(true);
    });

    it('AuthResult fills the model before the character list is even asked for', async () => {
        const { session } = await connect({ botReachable: false, botStartUrl: START });
        expect(session.botReach.reachable).toBe(false);
        expect(session.botReach.startUrl).toBe(START);
    });

    it('botBlocked in the AuthResult and blocked in a BotReachability answer reach the model; a Start (reachable) clears it', async () => {
        const { server, session } = await connect({ botReachable: false, botBlocked: true, botStartUrl: START });
        expect(session.botReach.blocked).toBe(true);
        session.commands.requestBotReachability();
        expect(session.botReach.blocked).toBe(true);
        server.botReachable = true;
        session.commands.requestBotReachability();
        expect([session.botReach.reachable, session.botReach.blocked]).toEqual([true, false]);
        server.botReachable = false;
        server.botBlocked = true;
        session.commands.requestBotReachability();
        expect([session.botReach.reachable, session.botReach.blocked]).toEqual([false, true]);
    });

    it('an account with no Telegram identity (botReachable null) or an old server (absent) stays unknown', async () => {
        for (const options of [{ botReachable: null }, {}]) {
            const { session } = await connect(options);
            expect(session.botReach.reachable).toBe(null);
        }
    });

    it('RequestBotReachability gets BotReachability back and the model follows, in the lobby or in game', async () => {
        const { server, session } = await connect({ botReachable: false, botStartUrl: START });
        server.botReachable = true;
        session.commands.requestBotReachability();
        expect(server.framesOfType('RequestBotReachability')).toHaveLength(1);
        expect(session.botReach.reachable).toBe(true);

        server.botReachable = false;
        await session.enterGame(7);
        session.commands.requestBotReachability();
        expect(session.botReach.reachable).toBe(false);
    });

    it('ReportWriteAccess is answered by BotReachability: allowed makes the bot reachable, declined does not', async () => {
        const { server, session } = await connect({ botReachable: false, botStartUrl: START });
        session.commands.reportWriteAccess(false);
        expect(session.botReach.reachable).toBe(false);
        session.commands.reportWriteAccess(true);
        expect(server.writeAccessReports).toEqual([false, true]);
        expect(session.botReach.reachable).toBe(true);
    });

    it('when the server says allow does not suffice, the answer stays false', async () => {
        const { session } = await connect({ botReachable: false, botStartUrl: START, allowSuffices: false });
        session.commands.reportWriteAccess(true);
        expect(session.botReach.reachable).toBe(false);
    });

    it('a deliberate close (logout) forgets the account\'s answers', async () => {
        const { session } = await connect({ botReachable: false, botStartUrl: START });
        session.botReach.setAllowAnswer(false);
        session.closeConnection();
        expect(session.botReach.reachable).toBe(null);
        expect(session.botReach.startUrl).toBe('');
        expect(session.botReach.allowAnswered).toBe(false);
    });

    it('a new connection (a reconnect) takes the AuthResult\'s answer', async () => {
        const { server, session } = await connect({ botReachable: false, botStartUrl: START });
        server.botReachable = true;
        const pending = session.connect();
        await flush();
        await pending;
        expect(session.botReach.reachable).toBe(true);
    });
});
