// A Session wired to a fake server, fake storage (with a stored session) and a fake fetch: the starting point of the
// session / reconnect tests, reusable by any test that needs a connected Session without a real server.
import { resolveConfig } from '../../src/net/config.js';
import { Session } from '../../src/net/session.js';
import { createFakeFetch, createFakeServer, createFakeStorage } from './fakeServer.js';

const quietLog = () => ({ warn() {}, log() {}, error(...a) { throw new Error('unexpected error log: ' + a.join(' ')); } });

/**
 * @param {object} serverOptions createFakeServer options (characters default: one character, id 7 "Hero")
 * @param {object} sessionOptions Session options (reconnect defaults to false)
 */
export function makeSession(serverOptions = {}, sessionOptions = {}) {
    const server = createFakeServer({ characters: [{ id: 7, name: 'Hero', level: 3 }], ...serverOptions });
    const session = new Session({
        config: resolveConfig({ location: { hostname: 'localhost', origin: 'http://localhost:8090', search: '' } }),
        storage: createFakeStorage(),
        fetchFn: createFakeFetch(),
        WebSocketImpl: server.WebSocketImpl,
        log: quietLog(),
        reconnect: false,
        ...sessionOptions,
    });
    session.auth.saveTokens({ accessToken: 'tok', sessionId: 'sid', isGuest: false });
    return { server, session };
}
