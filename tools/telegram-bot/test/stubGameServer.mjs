// A local stand-in for the game server's /internal/bot API (DECISIONS D4 and D10): checks X-Bot-Secret, records every request, answers the
// calls the bot tools make. The tests never reach a real game server.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

export const STUB_SECRET = 'stub-secret-0123456789-abcdefghijklmnop'; // 39 characters, like a real one (>= 32)

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.sample.json`, import.meta.url), 'utf8'));
/**
 * The JSON shapes of the server's answers (D4, D10, D11). Each file also pins the key names the server (C#) side writes, so the two cannot drift apart
 * unnoticed; the stub and the tests read them instead of typing bodies by hand.
 */
export const sampleStats = fixture('stats');
/** `GET /due`: {messages: [nudge, story with liveTexts, levelUp, found], pollAfterSeconds}. */
export const sampleDue = fixture('due');
/** `POST /create-hero`: {created, existing, refused, nameTaken, nameInvalid} bodies. */
export const sampleCreateHero = fixture('create-hero');
/** `POST /name-options`: {options (three names), existing (the player has a hero), refused} bodies. */
export const sampleNameOptions = fixture('name-options');

export async function startStubGameServer({ secret = STUB_SECRET, stats = sampleStats } = {}) {
  const requests = [];
  const failures = []; // {status, path?}: answered to the next authorized request (of that path, when given) before any real handling
  const dueAnswers = []; // answers of GET /internal/bot/due, one per request; when it runs out the stub answers "nothing due"
  const waiters = [];
  let echoInError = false;
  let createHeroAnswer = (body) => ({ ...sampleCreateHero.created, heroName: body.name }); // the hero is made with the name that was sent
  let nameOptionsAnswer = sampleNameOptions.options;
  let startedAnswer = (body) => ({ reachable: false, firstStart: true, canCreate: false }); // the shape of docs/PROTOCOL.md; a stub for a server that lets nobody create a hero
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const url = new URL(req.url, 'http://stub');
    const given = req.headers['x-bot-secret'];
    const record = { method: req.method, path: url.pathname, query: url.search, headers: req.headers, body: raw ? JSON.parse(raw) : null, at: Date.now() };
    requests.push(record);
    for (const w of waiters.splice(0)) w();
    const reply = (status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); };
    if (given !== secret) return reply(401, { error: echoInError ? `unauthorized ${given}` : 'unauthorized' });
    const failure = failures.findIndex((f) => !f.path || f.path === url.pathname);
    if (failure >= 0) return reply(failures.splice(failure, 1)[0].status, { error: 'server_busy' });
    if (req.method === 'POST' && url.pathname === '/internal/bot/started') return reply(200, typeof startedAnswer === 'function' ? await startedAnswer(record.body) : startedAnswer);
    if (req.method === 'POST' && url.pathname === '/internal/bot/blocked') return reply(200, { ok: true });
    if (req.method === 'GET' && url.pathname === '/internal/bot/stats') return reply(200, stats);
    if (req.method === 'GET' && url.pathname === '/internal/bot/due') return reply(200, dueAnswers.shift() ?? { messages: [], pollAfterSeconds: sampleDue.pollAfterSeconds });
    if (req.method === 'POST' && url.pathname === '/internal/bot/sent') return reply(200, { ok: true });
    if (req.method === 'POST' && url.pathname === '/internal/bot/create-hero') {
      // The real server keeps a nameless create-hero (a generated name) for a bot that predates the name choice (N2); this bot never makes that call, so the stub refuses it loudly.
      if (typeof record.body?.name !== 'string' || record.body.name === '') return reply(400, { error: 'name_required' });
      return reply(200, typeof createHeroAnswer === 'function' ? await createHeroAnswer(record.body) : createHeroAnswer);
    }
    if (req.method === 'POST' && url.pathname === '/internal/bot/name-options') return reply(200, typeof nameOptionsAnswer === 'function' ? await nameOptionsAnswer(record.body) : nameOptionsAnswer);
    if (req.method === 'POST' && url.pathname === '/internal/bot/mute') return reply(200, { ok: true });
    return reply(404, { error: 'not_found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    secret,
    requests,
    /** the requests to one path, in order */
    on: (path) => requests.filter((r) => r.path === path),
    /** answer the next `count` authorized requests (to `path` only, when given) with this HTTP status (a server that is restarting: 503, 500) */
    failNext: (status, count = 1, path) => { for (let i = 0; i < count; i++) failures.push({ status, path }); },
    /** the next GET /internal/bot/due answers with these messages (D10 / D11 shape: sampleDue.messages[i]) and this pollAfterSeconds */
    queueDue: (messages, pollAfterSeconds = sampleDue.pollAfterSeconds) => { dueAnswers.push({ messages, pollAfterSeconds }); },
    /** the next GET /internal/bot/due answers with this body as it is (a broken server) */
    queueDueRaw: (body) => { dueAnswers.push(body); },
    /** what POST /internal/bot/create-hero answers from now on (default: the fixture's `created` body with the name that was sent): a body, or an (async) function of the request body that returns one (to hold the answer back) */
    setCreateHeroAnswer: (answer) => { createHeroAnswer = answer; },
    /** what POST /internal/bot/name-options answers from now on (default: three names, sampleNameOptions.options): a body, or an (async) function of the request body that returns one */
    setNameOptionsAnswer: (answer) => { nameOptionsAnswer = answer; },
    /** what POST /internal/bot/started answers from now on (default: {reachable: false, firstStart: true, canCreate: false}): a body, or an (async) function of the request body that returns one (to hold the answer back) */
    setStartedAnswer: (answer) => { startedAnswer = answer; },
    /** the server's 401 body repeats the secret it was given (a hostile or sloppy server) */
    echoSecretInErrors: () => { echoInError = true; },
    /** resolves once `count` requests to `path` were made */
    async waitFor(path, count = 1) {
      while (requests.filter((r) => r.path === path).length < count) await new Promise((r) => waiters.push(r));
    },
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
  };
}
