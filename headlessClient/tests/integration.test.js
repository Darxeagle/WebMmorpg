/**
 * Server integration tests (REST auth + the /ws protocol) — require a running server on http://localhost:5000
 * Start with: docker compose up -d postgres  &&  dotnet run --project server/src
 * Run with:   cd headlessClient && npm test
 *
 * Moved here from the removed browser client's folder (client/tests/): they never tested the client, they drive the
 * server over real HTTP/WebSocket round trips, which is exactly what this package is for. Every run registers
 * throw-away accounts named test_<timestamp>@example.com in the server's database.
 *
 * They run against the live shared dev world, not an isolated arena: town guards fight monsters on their own, monsters
 * respawn slowly, and a returning character starts wherever it last stood. So nothing here hard-codes an NPC, a skill
 * number or a count — targets and expectations come from the packets the server sends (see the world helpers below) —
 * and the few tests that need a live monster to hit SKIP, with the reason, when none can be engaged (each run of the
 * suite itself kills a few; they come back on the spawners' timers).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import WebSocket from 'ws';

// WEBMMORPG_HTTP_BASE / WEBMMORPG_WS_URL point the suite at another server (the same variables the MCP server reads),
// e.g. the throw-away `server-test` on :5099 instead of the shared dev server.
const BASE = process.env.WEBMMORPG_HTTP_BASE ?? 'http://localhost:5000';
const WS   = process.env.WEBMMORPG_WS_URL ?? 'ws://localhost:5000/ws';

// unique email per test run to avoid conflicts
const EMAIL    = `test_${Date.now()}@example.com`;
const PASSWORD = 'TestPass123!';

let accessToken = '';
let sessionId   = '';
// A second login session for slot B (see wsAuth) — ConnectionManager keys a live connection by
// sessionId, so two *simultaneous* sockets sharing one sessionId (Movement/Combat's ws1+ws2 tests)
// would silently overwrite each other's routing entry, misdelivering broadcasts between them. A
// real client only ever has one socket per session; two live sockets needs two sessions, same as
// two browser tabs logged into the same account would each mint their own.
let sessionB      = null;
let accessTokenB  = null;
// Reused across wsAuth() calls (per slot) so the account stays under MaxCharactersPerAccount.
const characterIds = { A: null, B: null };

// ── helpers ───────────────────────────────────────────────────────────────

async function post(path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

// Every socket gets one permanent 'message' listener that queues what arrives; wsNextMessage pops from that queue.
// (A per-call ws.once('message') drops any frames that land in the same tick as the one it consumed — the server's
// bursts of NpcSpawn/Move* packets right around CharacterSelectResult made that lose the reply and time out.)
function bufferMessages(ws) {
  ws._inbox = [];
  ws._waiter = null;
  // Every frame the socket ever received, in order and never consumed — lets a test look back at what happened before
  // the message it is asserting on (see hpBefore).
  ws._seen = [];
  ws.on('message', data => {
    const parsed = JSON.parse(data.toString());
    if (process.env.WS_DEBUG) console.log('WS_DEBUG <-', JSON.stringify(parsed));
    ws._seen.push(parsed);
    if (ws._waiter) {
      const w = ws._waiter;
      ws._waiter = null;
      w(parsed);
    } else {
      ws._inbox.push(parsed);
    }
  });
}

function wsConnect() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS);
    bufferMessages(ws);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
    setTimeout(() => reject(new Error('ws connect timeout')), 3000);
  });
}

function wsNextMessage(ws, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    if (ws._inbox.length) return resolve(ws._inbox.shift());
    // built here, not in the timer, so the failure's stack names the test line that was waiting
    const timeout = new Error(`ws message timeout after ${timeoutMs}ms`);
    const t = setTimeout(() => {
      ws._waiter = null;
      reject(timeout);
    }, timeoutMs);
    ws._waiter = msg => {
      clearTimeout(t);
      resolve(msg);
    };
  });
}

/** Reads messages off the socket (in order) until one matches `predicate`, or `timeoutMs` elapses. */
async function findMessage(ws, predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const msg = await wsNextMessage(ws, deadline - Date.now());
    if (predicate(msg)) return msg;
  }
  throw new Error('findMessage: no matching message before timeout');
}

/**
 * Full lobby handshake: Auth (account-level, no character yet) → CreateCharacter (once per test
 * run, cached in `characterId`) → SelectCharacter (spawns the actor). Mirrors what the client does
 * between login and entering the world. Returns an AuthResult-shaped object with `playerId` added,
 * so existing assertions against the old single-step Auth flow still hold.
 */
async function wsAuth(ws, slot = 'A') {
  let tok = accessToken, sid = sessionId;
  if (slot === 'B') {
    if (sessionB == null) {
      const login = await post('/api/auth/login', { email: EMAIL, password: PASSWORD });
      accessTokenB = login.body.accessToken;
      sessionB = login.body.sessionId;
    }
    tok = accessTokenB; sid = sessionB;
  }

  ws.send(JSON.stringify({ type: 'Auth', payload: { accessToken: tok, sessionId: sid } }));
  const authRes = await wsNextMessage(ws);
  if (!authRes.success) return authRes;

  if (characterIds[slot] == null) {
    ws.send(JSON.stringify({ type: 'CreateCharacter', payload: { name: 'T' + Math.random().toString(36).slice(2, 10) } }));
    const created = await wsNextMessage(ws);
    characterIds[slot] = created.character.id;
  }

  ws.send(JSON.stringify({ type: 'SelectCharacter', payload: { characterId: characterIds[slot] } }));
  // SelectCharacter's actor joins the spatial grid before the reply is sent, so nearby NPCs'
  // visibility broadcasts can land on this socket ahead of it — skip past them rather than assuming
  // the reply is the very next message (same reason Combat/NPCs tests below use findMessage). Give
  // it a longer budget than the 3s default: a shared dev server accumulating actors/broadcasts
  // across a whole test run can make this queue deeper than a single isolated select would.
  const selected = await findMessage(ws, m => m.type === 'CharacterSelectResult', 8000);

  return { ...authRes, playerId: selected.characterId };
}

// ── world helpers ──────────────────────────────────────────────────────────
// The dev server is a busy shared world, not an empty arena: town guards fight monsters on their own, civilians /
// merchants share the interest radius, and a returning character starts wherever it last stood. So a
// test must never assume "the next message" or "the first NpcSpawn" is the one it wants — it picks its target from the
// snapshot it received and then only looks at packets about itself (same filtering a real client does).

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** Where an NpcSpawn puts the NPC: a stationary one carries `pos`, one already walking carries `start`/`dest` instead. */
const npcPos = n => n.pos ?? n.start;

/** The actor a packet is about: the mover (objectId), the caster (casterId) or the one who struck (attackerId). */
const actorOf = m => m.payload && (m.payload.objectId ?? m.payload.casterId ?? m.payload.attackerId);

/** Predicate: a packet of one of `types` that is about `playerId` itself. */
const ownMsg = (playerId, ...types) => m => types.includes(m.type) && actorOf(m) === playerId;

const skillBy = (catalog, skillId) => {
  const skill = catalog.find(s => s.skillId === skillId);
  if (!skill) throw new Error(`skill '${skillId}' is not in the SkillCatalog`);
  return skill;
};

/**
 * A skill the character KNOWS (its LearnedSkills packet, which follows the catalog in the Spawned burst) that matches `shape`,
 * or SKIPS the test with the reason. A fresh character knows only the level-0 skills (today: Charge); the rest unlock by level
 * or quest grant (`unlockLevel` in the catalog) and the server refuses to cast them before that, so a test must not assume one.
 */
function learnedSkill(ctx, ws, catalog, shape, what) {
  const learned = new Set(ws._seen.find(m => m.type === 'LearnedSkills')?.payload.skills ?? []);
  const skill = catalog.find(s => learned.has(s.templateId) && shape(s));
  if (!skill) {
    const known = catalog.filter(s => learned.has(s.templateId)).map(s => s.skillId).join(', ') || 'none';
    ctx.skip(`the character knows no ${what} yet (skills unlock by level / quest grant; known: ${known})`);
  }
  return skill;
}

/**
 * Sends `Spawned` and reads the whole post-Spawned burst (nearby NpcSpawn / PlayerSpawn, then Inventory, Gold, Mana, Exp,
 * QuestLog and finally SkillCatalog) into one snapshot: everything a test needs to choose targets — its own position
 * (the PlayerSpawn about itself), the NPCs around it, the skill table, and its starting mana.
 */
async function enterWorld(ws, playerId) {
  // the character outlives the previous test's socket and may still be walking to / swinging at a monster it was
  // sent after (monsters are far from Hearthfield's Spawn, so that walk takes ~10 s): end it before anything is measured
  ws.send(JSON.stringify({ type: 'AttackStop', clientTime: Date.now() }));
  ws.send(JSON.stringify({ type: 'CastSkillStop', clientTime: Date.now() }));
  ws.send(JSON.stringify({ type: 'Spawned' }));
  const npcs = new Map();
  let selfPos = null;
  let mana = null;
  // the predicate collects as a side effect: it sees each packet exactly once, in arrival order
  const catalogMsg = await findMessage(ws, m => {
    if (m.type === 'NpcSpawn') npcs.set(m.payload.objectId, m.payload); // a repeat for the same id is the fresher state
    else if (m.type === 'PlayerSpawn' && m.payload.objectId === playerId) selfPos = npcPos(m.payload); // a walking character carries start/dest, not pos
    else if (m.type === 'ManaUpdate') mana = m.payload;
    return m.type === 'SkillCatalog';
  }, 8000);
  if (!selfPos) throw new Error('enterWorld: no PlayerSpawn about ourselves in the post-Spawned burst');
  // let the AttackStop above settle: its CastInterrupted('cancelled') for the previous test's swing must not be
  // mistaken for the first cast of the test that follows
  const settleUntil = Date.now() + 1000;
  while (Date.now() < settleUntil) {
    try { await wsNextMessage(ws, Math.max(1, settleUntil - Date.now())); } catch { break; }
  }
  return { selfPos, npcs: [...npcs.values()], catalog: catalogMsg.payload, mana };
}

/**
 * Live monsters from a snapshot, nearest first — Monster-kind is the only kind attackable without force (guards,
 * civilians and merchants are not), and hp 0 is one already dead and waiting to despawn.
 * `stationaryOnly` keeps the ones whose spawn packet gives a fixed `pos`, for tests that need the target to stay put.
 */
function monstersByDistance(world, { stationaryOnly = false } = {}) {
  return world.npcs
    .filter(n => n.kind === 'Monster' && n.hp > 0 && (!stationaryOnly || !n.isMoving))
    .sort((a, b) => dist(world.selfPos, npcPos(a)) - dist(world.selfPos, npcPos(b)));
}

/**
 * Waits for `playerId`'s own CastStarted however long the approach walk takes: every one of our own MoveStarts (the
 * approach toward a target that is out of range) pushes the deadline out to that walk's arrival + `slackMs`, so the wait
 * is derived from what the server says, not guessed. A CastInterrupted of ours before the cast begins (target killed
 * on the way, no line of sight, ...) rejects with `.interruptReason` set — unless `isNotice` says it is only a notice.
 */
async function findOwnCastStarted(ws, playerId, { slackMs = 4000, isNotice = () => false } = {}) {
  let deadline = Date.now() + slackMs;
  for (;;) {
    const m = await wsNextMessage(ws, Math.max(1, deadline - Date.now()));
    if (!ownMsg(playerId, 'CastStarted', 'CastInterrupted', 'MoveStart')(m)) continue;
    if (m.type === 'CastStarted') return m;
    if (m.type === 'MoveStart') {
      deadline = Math.max(deadline, Date.now() + (m.payload.arrivalTime - m.payload.startTime) + slackMs);
      continue;
    }
    if (isNotice(m)) continue;
    throw Object.assign(new Error(`cast interrupted before it began: ${m.payload.reason}`), { interruptReason: m.payload.reason });
  }
}

/**
 * Waits for `playerId`'s own walk to finish: the MoveStop at the walk's `finalDest`. A path around obstacles is sent as
 * one MoveStart per leg, and every leg ends in a MoveStop of its own — so the first MoveStop is not necessarily the
 * arrival, and each new MoveStart both names the destination to wait for and pushes the deadline out to its own arrival.
 */
async function findOwnArrival(ws, playerId, slackMs = 3000) {
  let deadline = Date.now() + slackMs;
  let finalDest = null;
  for (;;) {
    const m = await wsNextMessage(ws, Math.max(1, deadline - Date.now()));
    if (!ownMsg(playerId, 'MoveStart', 'MoveStop')(m)) continue;
    if (m.type === 'MoveStart') {
      finalDest = m.payload.finalDest;
      deadline = Math.max(deadline, Date.now() + (m.payload.arrivalTime - m.payload.startTime) + slackMs);
    } else if (finalDest && dist(m.payload.pos, finalDest) < 2) {
      return m;
    }
  }
}

/** Walks to `dest` and resolves with where the server actually stopped us (the MoveStop at the end of the walk). */
async function walkTo(ws, playerId, dest) {
  ws.send(JSON.stringify({ type: 'MoveRequest', clientTime: Date.now(), payload: { dest, targetId: null } }));
  return (await findOwnArrival(ws, playerId)).payload.pos;
}

/**
 * Like findMessage, but also looks at packets this socket has already read past (everything from `mark` = an earlier
 * `ws._seen.length` on). For a packet that may legitimately land on either side of one the test waited for: the
 * ManaUpdate a cast produces and its CastStarted are two separate async sends, in no guaranteed order.
 */
async function findSince(ws, mark, predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = ws._seen.slice(mark).find(predicate);
    if (found) return found;
    if (Date.now() >= deadline) throw new Error(`findSince: no matching message within ${timeoutMs}ms`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

/**
 * Where `objectId` was at server time `atMs`, from the last movement packet this socket saw for it (a walk is a straight
 * line from `start` to `dest` between `startTime` and `arrivalTime`), else `spawnPos`. Wandering and aggroed monsters do
 * not stay where their NpcSpawn said, so geometry against "the monster" has to be taken at the moment it matters.
 */
function positionAt(ws, objectId, atMs, spawnPos) {
  for (let i = ws._seen.length - 1; i >= 0; i--) {
    const m = ws._seen[i];
    if (!m.payload || m.payload.objectId !== objectId) continue;
    if (m.type === 'MoveStop') return m.payload.pos;
    const walking = m.type === 'MoveStart' || (m.type === 'NpcSpawn' && m.payload.isMoving);
    if (!walking) continue;
    const { start, dest, startTime, arrivalTime } = m.payload;
    const t = Math.min(1, Math.max(0, (atMs - startTime) / (arrivalTime - startTime)));
    return { x: start.x + (dest.x - start.x) * t, y: start.y + (dest.y - start.y) * t };
  }
  return spawnPos;
}

/**
 * Whether `monsterId` went away since `mark` (an earlier `ws._seen.length`): a NpcDespawn, or a hit that killed it. A
 * command aimed at a monster that is already gone is silently ignored by the server — no cast, no CastInterrupted —
 * so "nothing happened" after the wait is how a target that died under us shows up.
 */
const vanishedSince = (ws, mark, monsterId) => ws._seen.slice(mark).some(m =>
  (m.type === 'NpcDespawn' && m.payload.objectId === monsterId) ||
  (m.type === 'CombatHit' && m.payload.targetId === monsterId && m.payload.isDead));

/**
 * Runs `start(monster)` against the nearest live monsters in turn until one is actually engaged: it begins a cast for
 * `playerId` (CastStarted) and, with `untilHit`, our first CombatHit on it lands too. With `survives` the monster must
 * outlast that first hit (healthiest tried first) — for a test that needs a second swing at the same target.
 *
 * The monsters are not ours: town guards kill them on sight, other runs of this suite chew through them, and respawns
 * are slow. A target can vanish under us — while we approach, or while our swing winds up — which ends the cast with
 * 'targetGone'; or stand behind a wall from where the approach stops ('no_los': the walk goes around obstacles, the line
 * of sight check is a straight line). Either way the next candidate is tried. When none can be engaged for those reasons
 * (or there are none left in range at all) there is nothing for the test to exercise and it SKIPS, saying why; any other
 * way a cast can fail is a real failure and throws. Resolves with { monster, castStarted, hit }.
 */
async function castOnNearestMonster(ctx, ws, playerId, world, start, { untilHit = false, survives = false } = {}) {
  const candidates = monstersByDistance(world);
  if (survives) candidates.sort((a, b) => b.hp - a.hp);
  // a weapon swing still on cooldown from the previous candidate is queued, and announced as a 'cooldown' CastInterrupted
  // — a notice that the attack will start by itself, not a failure (see SkillsController.StartCast)
  const autoAttackIds = world.catalog.filter(sk => sk.skillId.startsWith('auto_attack')).map(sk => sk.templateId);
  const isNotice = m => m.payload.reason === 'cooldown' && autoAttackIds.includes(m.payload.skillId);

  const failures = [];
  for (const monster of candidates) {
    const mark = ws._seen.length;
    start(monster);
    try {
      const castStarted = await findOwnCastStarted(ws, playerId, { isNotice });
      if (!untilHit) return { monster, castStarted };
      // the swing resolves when its cast timer elapses — normally well inside this, but the cast can still be ended under us
      let outcome;
      do outcome = await findMessage(ws, ownMsg(playerId, 'CombatHit', 'CastInterrupted'), 4000);
      while (outcome.type === 'CastInterrupted' && isNotice(outcome));
      if (outcome.type === 'CastInterrupted') throw Object.assign(new Error('swing interrupted'), { interruptReason: outcome.payload.reason });
      if (survives && outcome.payload.isDead) throw Object.assign(new Error('killed by the first hit'), { interruptReason: 'targetGone' });
      return { monster, castStarted, hit: outcome };
    } catch (err) {
      if (!err.interruptReason && !vanishedSince(ws, mark, monster.objectId)) throw err;
      failures.push({ monster, reason: err.interruptReason ?? 'targetGone' });
    }
  }
  const summary = failures.map(f => `${f.monster.name} ${f.monster.objectId}: ${f.reason}`).join('; ');
  if (failures.every(f => f.reason === 'targetGone' || f.reason === 'no_los')) {
    ctx.skip(`no monster in the shared world could be engaged (${candidates.length} in range${summary ? `; ${summary}` : ''})`);
  }
  throw new Error(`no monster could be engaged (${candidates.length} candidates) ${summary}`);
}

/**
 * The HP the target of `hit` had just before it landed, per the last NpcSpawn / CombatHit this socket saw for it. Other
 * attackers (guards fight monsters too) move a target's HP between our swings, so the spawn-time number is not the
 * baseline — the previous hit on it is.
 */
function hpBefore(ws, hit) {
  const id = hit.payload.targetId;
  for (let i = ws._seen.indexOf(hit) - 1; i >= 0; i--) {
    const m = ws._seen[i];
    if (m.type === 'CombatHit' && m.payload.targetId === id) return m.payload.targetHp;
    if (m.type === 'NpcSpawn' && m.payload.objectId === id) return m.payload.hp;
  }
  return null;
}

const attackStart = (ws, monster) =>
  ws.send(JSON.stringify({ type: 'AttackStart', clientTime: Date.now(), payload: { targetId: monster.objectId } }));

// A test that makes its character walk to a monster pays for the walk at the server's real movement speed (100 u/s) —
// the snapshot's monsters are often a thousand units away as the crow flies, and the path around the village's obstacles
// is about twice that — on top of the 15s default ceiling in vitest.config.js. (A returning character starts where it
// last stood, so only the first walk of a run is that long.)
const WALKING_TEST_TIMEOUT = 90000;

// ── auth (HTTP) ────────────────────────────────────────────────────────────

describe('Auth HTTP', () => {
  it('register with new email returns 200', async () => {
    const r = await post('/api/auth/register', { email: EMAIL, password: PASSWORD });
    expect(r.status).toBe(200);
  });

  it('register same email again returns 409', async () => {
    const r = await post('/api/auth/register', { email: EMAIL, password: PASSWORD });
    expect(r.status).toBe(409);
  });

  it('login with wrong password returns 401', async () => {
    const r = await post('/api/auth/login', { email: EMAIL, password: 'wrong' });
    expect(r.status).toBe(401);
  });

  it('login with correct credentials returns tokens', async () => {
    const r = await post('/api/auth/login', { email: EMAIL, password: PASSWORD });
    expect(r.status).toBe(200);
    expect(r.body.accessToken).toBeTruthy();
    expect(r.body.sessionId).toBeTruthy();
    accessToken = r.body.accessToken;
    sessionId   = r.body.sessionId;
  });

  it('logout invalidates session', async () => {
    const login = await post('/api/auth/login', { email: EMAIL, password: PASSWORD });
    const r = await post('/api/auth/logout', { sessionId: login.body.sessionId });
    expect(r.status).toBe(200);
  });
});

// ── Characters over WebSocket (list/create/select replace the old REST endpoint entirely —
// selecting a character is also the only place the server spawns its actor) ──────────────

describe('Characters over WebSocket', () => {
  async function authOnly(ws) {
    ws.send(JSON.stringify({ type: 'Auth', payload: { accessToken, sessionId } }));
    return wsNextMessage(ws);
  }

  it('RequestCharacterList returns an array', async () => {
    const ws = await wsConnect();
    try {
      await authOnly(ws);
      ws.send(JSON.stringify({ type: 'RequestCharacterList' }));
      const list = await wsNextMessage(ws);
      expect(list.type).toBe('CharacterList');
      expect(Array.isArray(list.payload.characters)).toBe(true);
    } finally {
      ws.close();
    }
  });

  it('CreateCharacter with a valid name succeeds and appears in the list', async () => {
    const ws = await wsConnect();
    try {
      await authOnly(ws);
      const name = 'It' + Date.now().toString(36); // stays within the 16-char name limit
      ws.send(JSON.stringify({ type: 'CreateCharacter', payload: { name } }));
      const created = await wsNextMessage(ws);
      expect(created.type).toBe('CharacterCreateResult');
      expect(created.success).toBe(true);
      expect(created.character.name).toBe(name);

      ws.send(JSON.stringify({ type: 'RequestCharacterList' }));
      const list = await wsNextMessage(ws);
      expect(list.payload.characters.some(c => c.id === created.character.id)).toBe(true);
    } finally {
      ws.close();
    }
  });

  it('CreateCharacter with an invalid name fails', async () => {
    const ws = await wsConnect();
    try {
      await authOnly(ws);
      ws.send(JSON.stringify({ type: 'CreateCharacter', payload: { name: '!!' } }));
      const created = await wsNextMessage(ws);
      expect(created.success).toBe(false);
      expect(created.message).toBeTypeOf('string');
    } finally {
      ws.close();
    }
  });

  it('SelectCharacter for a character owned by another account fails', async () => {
    const otherEmail = `other_${Date.now()}@example.com`;
    await post('/api/auth/register', { email: otherEmail, password: PASSWORD });
    const otherLogin = await post('/api/auth/login', { email: otherEmail, password: PASSWORD });

    const otherWs = await wsConnect();
    let otherCharacterId;
    try {
      otherWs.send(JSON.stringify({ type: 'Auth', payload: { accessToken: otherLogin.body.accessToken, sessionId: otherLogin.body.sessionId } }));
      await wsNextMessage(otherWs);
      otherWs.send(JSON.stringify({ type: 'CreateCharacter', payload: { name: 'Ot' + Date.now().toString(36) } }));
      const created = await wsNextMessage(otherWs);
      otherCharacterId = created.character.id;
    } finally {
      otherWs.close();
    }

    const ws = await wsConnect();
    try {
      await authOnly(ws);
      ws.send(JSON.stringify({ type: 'SelectCharacter', payload: { characterId: otherCharacterId } }));
      const result = await wsNextMessage(ws);
      expect(result.type).toBe('CharacterSelectResult');
      expect(result.success).toBe(false);
    } finally {
      ws.close();
    }
  });

  it('SelectCharacter with an owned character succeeds and returns its id', async () => {
    const ws = await wsConnect();
    try {
      await authOnly(ws);

      const name = 'St' + Date.now().toString(36);
      ws.send(JSON.stringify({ type: 'CreateCharacter', payload: { name } }));
      const created = await wsNextMessage(ws);

      ws.send(JSON.stringify({ type: 'SelectCharacter', payload: { characterId: created.character.id } }));
      // the newly-selected actor joins the spatial grid before the reply is sent, so a wandering
      // NPC broadcast can race in ahead of it — see wsAuth() above for the same reasoning.
      const selected = await findMessage(ws, m => m.type === 'CharacterSelectResult', 8000);
      expect(selected.type).toBe('CharacterSelectResult');
      expect(selected.success).toBe(true);
      expect(selected.characterId).toBe(created.character.id);
    } finally {
      ws.close();
    }
  });
});

// ── WebSocket auth ─────────────────────────────────────────────────────────

describe('WebSocket auth', () => {
  it('auth with valid token returns AuthResult success', async () => {
    const ws = await wsConnect();
    try {
      const msg = await wsAuth(ws);
      expect(msg.type).toBe('AuthResult');
      expect(msg.success).toBe(true);
      expect(msg.playerId).toBeTypeOf('number');
    } finally {
      ws.close();
    }
  });

  it('auth with bad token returns AuthResult failure and closes', async () => {
    const ws = await wsConnect();
    ws.send(JSON.stringify({ type: 'Auth', payload: { accessToken: 'bad', sessionId } }));
    const msg = await wsNextMessage(ws);
    expect(msg.type).toBe('AuthResult');
    expect(msg.success).toBe(false);
    ws.close();
  });

  it('non-Auth first message closes connection', async () => {
    const ws = await wsConnect();
    ws.send(JSON.stringify({ type: 'Ping' }));
    await new Promise(resolve => ws.once('close', resolve));
    expect(ws.readyState).toBe(WebSocket.CLOSED);
  });

  it('a packet sent after the session is logged out server-side closes the connection', async () => {
    const login = await post('/api/auth/login', { email: EMAIL, password: PASSWORD });
    const ws = await wsConnect();
    ws.send(JSON.stringify({ type: 'Auth', payload: { accessToken: login.body.accessToken, sessionId: login.body.sessionId } }));
    const authRes = await wsNextMessage(ws);
    expect(authRes.success).toBe(true);

    await post('/api/auth/logout', { sessionId: login.body.sessionId });

    ws.send(JSON.stringify({ type: 'Ping', clientTime: Date.now() }));
    await new Promise(resolve => ws.once('close', resolve));
    expect(ws.readyState).toBe(WebSocket.CLOSED);
  });
});

// ── Ping / Pong ────────────────────────────────────────────────────────────

describe('Ping/Pong', () => {
  it('server replies with Pong containing serverTime', async () => {
    const ws = await wsConnect();
    try {
      await wsAuth(ws);
      ws.send(JSON.stringify({ type: 'Ping', clientTime: Date.now() }));
      const pong = await findMessage(ws, m => m.type === 'Pong');
      expect(pong.serverTime).toBeTypeOf('number');
    } finally {
      ws.close();
    }
  });
});

// ── Movement ───────────────────────────────────────────────────────────────

describe('Movement', () => {
  it('MoveRequest broadcasts MoveStart to all connected clients', async () => {
    // two clients: one sends MoveRequest, both should receive MoveStart
    const ws1 = await wsConnect();
    const ws2 = await wsConnect();
    try {
      const auth1 = await wsAuth(ws1, 'A');
      await wsAuth(ws2, 'B');
      const { selfPos } = await enterWorld(ws1, auth1.playerId);
      const dest = { x: selfPos.x + 40, y: selfPos.y + 40, z: 0 };

      ws1.send(JSON.stringify({
        type: 'MoveRequest',
        clientTime: Date.now(),
        payload: { dest, targetId: null },
      }));

      // ws2 sees the world's other movers too (wandering NPCs, guards on patrol) — wait for the one about ws1's character
      const moveStart = await findMessage(ws2, ownMsg(auth1.playerId, 'MoveStart'));
      expect(moveStart.payload.dest).toMatchObject(dest);
      expect(moveStart.payload.startTime).toBeTypeOf('number');
      expect(moveStart.payload.arrivalTime).toBeGreaterThan(moveStart.payload.startTime);
    } finally {
      ws1.close();
      ws2.close();
    }
  });

  it('MoveRequest followed by arrival broadcasts MoveStop', async () => {
    const ws = await wsConnect();
    try {
      const { playerId } = await wsAuth(ws);
      // a destination a short walk from wherever this character stands (the map's own coordinates are not fixed
      // numbers a test may assume), on open ground: Hearthfield's Spawn is on the road
      const { selfPos } = await enterWorld(ws, playerId);
      const dest = { x: selfPos.x + 40, y: selfPos.y + 40, z: 0 };

      ws.send(JSON.stringify({
        type: 'MoveRequest',
        clientTime: Date.now(),
        payload: { dest, targetId: null },
      }));

      // however far this character was from the destination, the MoveStart(s) say how long the walk takes
      const moveStop = await findOwnArrival(ws, playerId);
      expect(moveStop.payload.pos).toMatchObject(dest);
    } finally {
      ws.close();
    }
  });
});

// ── Combat / NPCs ────────────────────────────────────────────────────────────

describe('Combat / NPCs', () => {
  it('Spawned sends the nearby NPCs as NpcSpawn packets (negative ids)', async () => {
    const ws = await wsConnect();
    try {
      const { playerId } = await wsAuth(ws);
      const world = await enterWorld(ws, playerId);

      expect(world.npcs.length).toBeGreaterThan(0);
      for (const npc of world.npcs) {
        expect(npc.objectId).toBeLessThan(0);
        expect(npc.name).toBeTypeOf('string');
        expect(npc.kind).toBeTypeOf('string');
        // hp 0 is a legitimate snapshot value: a corpse that has not despawned yet
        expect(npc.hp).toBeGreaterThanOrEqual(0);
        expect(npc.hp).toBeLessThanOrEqual(npc.maxHp);
        // exactly one of the two position shapes: fixed `pos`, or a walk in progress (`start` -> `dest`)
        expect(npcPos(npc)).toMatchObject({ x: expect.any(Number), y: expect.any(Number) });
      }
    } finally {
      ws.close();
    }
  });

  it('attacking a monster approaches it, casts (CastStarted), then broadcasts CombatHit with reduced hp', async ctx => {
    const ws = await wsConnect();
    try {
      const { playerId } = await wsAuth(ws);
      const world = await enterWorld(ws, playerId);

      // AttackStart walks into range by itself when the target is out of it — the snapshot's nearest monster is
      // usually far from where this character stands, and the approach's MoveStart sets how long CastStarted may take.
      // Regular attacks are a real skill cast now (CastShape.AutoAttack): the same CastStarted every other skill
      // publishes, not a swing-specific message.
      const { monster, castStarted, hit } = await castOnNearestMonster(ctx, ws, playerId, world, m => attackStart(ws, m), { untilHit: true });
      expect(castStarted.payload.targetId).toBe(monster.objectId);
      expect(castStarted.payload.castEnd).toBeGreaterThan(castStarted.payload.castStart);

      // the hit resolves only after the server-side cast timer elapses
      expect(hit.payload.targetId).toBe(monster.objectId);
      expect(hit.payload.damage).toBeGreaterThan(0);
      // the HP it was left with is what it had just before (other attackers may have hit it first) minus our damage
      expect(hit.payload.targetHp).toBe(Math.max(0, hpBefore(ws, hit) - hit.payload.damage));
      expect(hit.payload.isDead).toBe(hit.payload.targetHp === 0);
    } finally {
      ws.close();
    }
  }, WALKING_TEST_TIMEOUT);

  it('a manual move after a hit cancels the attack, and re-engaging still waits out the weapon cooldown', async ctx => {
    const ws = await wsConnect();
    try {
      const { playerId } = await wsAuth(ws);
      const world = await enterWorld(ws, playerId);

      // the first swing must leave the monster standing, or there is no second swing to wait out the cooldown for
      const { monster } = await castOnNearestMonster(ctx, ws, playerId, world, m => attackStart(ws, m), { untilHit: true, survives: true });

      // Move a short hop, then immediately re-engage the same target — a manual move cancels the
      // attack outright (same as before kiting was ever on the table).
      const at = positionAt(ws, monster.objectId, Date.now(), npcPos(monster));
      const nearbyDest = { x: Math.round(at.x) + 10, y: Math.round(at.y), z: 0 };
      ws.send(JSON.stringify({ type: 'MoveRequest', clientTime: Date.now(), payload: { dest: nearbyDest, targetId: null } }));
      const interrupted = await findMessage(ws, ownMsg(playerId, 'CastInterrupted'), 2000);
      expect(interrupted.payload.reason).toBe('cancelled');

      attackStart(ws, monster);

      // The weapon's cooldown from the cancelled attack is still running server-side — a second hit
      // shouldn't land almost immediately just because we cancelled and restarted.
      await expect(findMessage(ws, ownMsg(playerId, 'CombatHit'), 500)).rejects.toThrow();

      // But it does eventually land, once the cooldown actually expires — either from this re-engage
      // directly, or (since a still-on-cooldown AttackStart now queues instead of dropping — see
      // SkillsController.StartCast) from the engage request above finally firing once ready.
      const secondHit = await findMessage(ws, ownMsg(playerId, 'CombatHit'), 4000);
      expect(secondHit.payload.targetId).toBe(monster.objectId);
    } finally {
      ws.close();
    }
  }, WALKING_TEST_TIMEOUT);

  it('attacking an out-of-range monster approaches (MoveStart) before casting', async ctx => {
    const ws = await wsConnect();
    try {
      const { playerId } = await wsAuth(ws);
      const world = await enterWorld(ws, playerId);

      // a monster that stays where its spawn packet says it is, so the geometry below is checkable
      // (one that does not hunt us down: sort() is stable, so non-aggressive ones come first, nearest first within each group)
      const [monster] = monstersByDistance(world, { stationaryOnly: true }).sort((a, b) => a.canAggro - b.canAggro);
      if (!monster) ctx.skip('no stationary monster left in the shared world to approach');
      const meleeRange = skillBy(world.catalog, 'auto_attack_melee').range;

      // deliberately position ourselves just outside attack range of it, regardless of where we actually are right now
      const spawnPos = npcPos(monster);
      const outside = await walkTo(ws, playerId, { x: spawnPos.x + meleeRange + 40, y: spawnPos.y, z: 0 });
      if (dist(outside, positionAt(ws, monster.objectId, Date.now(), spawnPos)) <= meleeRange)
        ctx.skip('the monster wandered into attack range while we positioned — nothing left to approach');

      const mark = ws._seen.length;
      attackStart(ws, monster);

      // the first thing we do about it is walk, not cast...
      const first = await findMessage(ws, ownMsg(playerId, 'MoveStart', 'CastStarted', 'CastInterrupted'))
        .catch(err => (vanishedSince(ws, mark, monster.objectId) ? ctx.skip('the monster was killed before we could engage it') : Promise.reject(err)));
      if (first.type === 'CastInterrupted' && first.payload.reason === 'targetGone') ctx.skip('the monster was killed before we could engage it');
      expect(first.type).toBe('MoveStart');
      // ...to a standoff point on our side of the monster: inside attack range, but not onto the monster's exact spot.
      // "The monster" is wherever it was when the server planned this walk — an aggressive one starts toward us as we arrive.
      const target = positionAt(ws, monster.objectId, first.payload.startTime, spawnPos);
      const standoff = dist(first.payload.dest, target);
      expect(standoff).toBeGreaterThan(0);
      expect(standoff).toBeLessThan(meleeRange);
      expect(dist(first.payload.dest, outside)).toBeLessThan(dist(target, outside));
    } finally {
      ws.close();
    }
  }, WALKING_TEST_TIMEOUT);

  it('attacking an unflagged player target without force is ignored', async () => {
    const ws1 = await wsConnect();
    const ws2 = await wsConnect();
    try {
      const auth1 = await wsAuth(ws1, 'A');
      const auth2 = await wsAuth(ws2, 'B');

      // a player is attackable only when forced, or already flagged / PK — neither is true of a fresh character
      ws2.send(JSON.stringify({ type: 'AttackStart', clientTime: Date.now(), payload: { targetId: auth1.playerId } }));

      // nothing of B's should come of it: no cast begun, no hit landed (ws1 sees both if they happen — it is close by)
      await expect(findMessage(ws1, ownMsg(auth2.playerId, 'CastStarted', 'CombatHit'), 800)).rejects.toThrow();
    } finally {
      ws1.close();
      ws2.close();
    }
  });
});

// ── Skills (hotbar's server-side backing: SkillCatalog + CastSkillStart/Stop) ──────────────────────
// The cast-resolution engine itself (SkillController/SkillService, the skills' actual effects) is covered by the
// server-side test suite (tests/SkillCastTests.cs) — these only exercise the client-facing wire contract the
// hotbar/cast-bar/mana-bar/ground-target UI consumes: the SkillCatalog packet, and CastSkillStart's
// CastStarted/ManaUpdate/GroundTargetIndicator response sequence. Skills are looked up in the received catalog by their
// skillId string (CastSkillStart's `skillId` field is the catalog's numeric templateId) — the table also holds the
// monsters' skills and the two auto-attacks, so neither its size nor a skill's number is something to hard-code.

describe('Skills', () => {
  it('SkillCatalog arrives after Spawned with the full skill table and the expected shape', async () => {
    const ws = await wsConnect();
    try {
      const { playerId } = await wsAuth(ws);
      const { catalog } = await enterWorld(ws, playerId);
      expect(Array.isArray(catalog)).toBe(true);

      for (const skill of catalog) {
        expect(skill).toMatchObject({
          templateId: expect.any(Number), skillId: expect.any(String), name: expect.any(String),
          manaCost: expect.any(Number), castTimeMs: expect.any(Number), cooldownMs: expect.any(Number),
          range: expect.any(Number), radius: expect.any(Number), projectileSpeed: expect.any(Number),
          isGroundTargeted: expect.any(Boolean), requiresTarget: expect.any(Boolean), isProjectile: expect.any(Boolean),
        });
      }
      expect(new Set(catalog.map(s => s.templateId)).size).toBe(catalog.length);
      expect(new Set(catalog.map(s => s.skillId)).size).toBe(catalog.length);

      // the player skills the hotbar is built from, whatever else the table has grown to hold
      expect(catalog.map(s => s.skillId)).toEqual(expect.arrayContaining([
        'heroic_strike', 'whirlwind_slash', 'charge', 'rallying_cry', 'execute',
        'fireball', 'frost_nova', 'arcane_missiles', 'arcane_barrier', 'blink',
        'auto_attack_melee', 'auto_attack_ranged',
      ]));

      expect(skillBy(catalog, 'heroic_strike')).toMatchObject({
        name: 'Heroic Strike', manaCost: 0, range: 60, requiresTarget: true, isGroundTargeted: false,
      });
      expect(skillBy(catalog, 'frost_nova')).toMatchObject({
        requiresTarget: false, isGroundTargeted: true, radius: 100,
      });
    } finally {
      ws.close();
    }
  });

  it('casting a self-cast skill (no target/pos) broadcasts CastStarted with matching fields', async ctx => {
    const ws = await wsConnect();
    try {
      const { playerId } = await wsAuth(ws);
      const { catalog } = await enterWorld(ws, playerId);

      // a self-cast skill (RequiresTarget=false, IsGroundTargeted=false, Range=0, e.g. rallying_cry) casts immediately
      // regardless of the player's current position, no approach needed.
      const rallyingCry = learnedSkill(ctx, ws, catalog, k => !k.requiresTarget && !k.isGroundTargeted && k.range === 0, 'self-cast skill');
      ws.send(JSON.stringify({ type: 'CastSkillStart', clientTime: Date.now(), payload: { skillId: rallyingCry.templateId, targetId: null, pos: null } }));

      const started = await findMessage(ws, ownMsg(playerId, 'CastStarted'));
      expect(started.payload.skillId).toBe(rallyingCry.templateId);
      expect(started.payload.targetId).toBeFalsy();
      expect(started.payload.pos).toBeFalsy();
      expect(started.payload.castEnd).toBeGreaterThanOrEqual(started.payload.castStart);
    } finally {
      ws.close();
    }
  });

  it('casting a mana-costed targeted skill deducts mana and broadcasts ManaUpdate', async ctx => {
    const ws = await wsConnect();
    try {
      const { playerId } = await wsAuth(ws);
      const world = await enterWorld(ws, playerId);

      // a mana-costed targeted skill (fireball) requires a target within its range — CastSkillStart approaches the nearest monster until it is
      const fireball = learnedSkill(ctx, ws, world.catalog, k => k.requiresTarget && !k.isGroundTargeted && k.manaCost > 0, 'mana-costed targeted skill');
      expect(fireball.manaCost).toBeGreaterThan(0);
      const mark = ws._seen.length;
      const { monster, castStarted } = await castOnNearestMonster(ctx, ws, playerId, world, m =>
        ws.send(JSON.stringify({ type: 'CastSkillStart', clientTime: Date.now(), payload: { skillId: fireball.templateId, targetId: m.objectId, pos: null } })));
      expect(castStarted.payload.skillId).toBe(fireball.templateId);
      expect(castStarted.payload.targetId).toBe(monster.objectId);

      // Mana resets to a fresh full pool on every character (re)load (see PlayerService.LoadAsync), which the snapshot's
      // own ManaUpdate reported — deducted the instant the cast actually begins, same moment CastStarted fires (the
      // ManaUpdate can land on either side of it, and mana regen ticks follow — so the first one since we asked).
      const mana = await findSince(ws, mark, m => m.type === 'ManaUpdate', 2000);
      expect(mana.payload.maxMp).toBe(world.mana.maxMp);
      expect(mana.payload.mp).toBe(world.mana.mp - fireball.manaCost);
    } finally {
      ws.close();
    }
  }, WALKING_TEST_TIMEOUT);

  it('casting a ground-targeted skill accepts pos and is followed by CastStarted + GroundTargetIndicator carrying it', async ctx => {
    const ws = await wsConnect();
    try {
      const { playerId } = await wsAuth(ws);
      const world = await enterWorld(ws, playerId);

      // frost_nova: anchor right beside where this character actually stands (its own PlayerSpawn in the snapshot; a
      // returning character is wherever it last was), so the ground point is in range with no approach walk to wait out.
      // A returning character may be standing hard against a wall, and a ground point on the far side of it fails the
      // line-of-sight check ('no_los'), so a couple of other points around it are tried before that counts as a failure.
      const frostNova = learnedSkill(ctx, ws, world.catalog, k => k.isGroundTargeted, 'ground-targeted skill');
      let pos, started;
      for (const [dx, dy] of [[20, 10], [-20, -10], [20, -10], [-20, 10]]) {
        pos = { x: Math.round(world.selfPos.x) + dx, y: Math.round(world.selfPos.y) + dy, z: 0 };
        ws.send(JSON.stringify({ type: 'CastSkillStart', clientTime: Date.now(), payload: { skillId: frostNova.templateId, targetId: null, pos } }));
        try {
          started = await findOwnCastStarted(ws, playerId);
          break;
        } catch (err) {
          if (err.interruptReason !== 'no_los') throw err;
        }
      }
      expect(started, 'a ground point near the character with a clear line of sight').toBeDefined();
      expect(started.payload.skillId).toBe(frostNova.templateId);
      expect(started.payload.pos).toMatchObject(pos);

      const indicator = await findMessage(ws, ownMsg(playerId, 'GroundTargetIndicator'), 4000);
      expect(indicator.payload.pos).toMatchObject(pos);
      expect(indicator.payload.radius).toBe(frostNova.radius);
      expect(indicator.payload.expiresAt).toBeGreaterThanOrEqual(started.payload.castEnd);
    } finally {
      ws.close();
    }
  });

  it('CastSkillStop cancels an in-progress cast (CastInterrupted with reason "cancelled")', async ctx => {
    const ws = await wsConnect();
    try {
      const { playerId } = await wsAuth(ws);
      const world = await enterWorld(ws, playerId);

      // a targeted skill with a real cast time (fireball; Charge's 600 ms will do) gives a comfortable window to cancel mid-cast.
      const fireball = learnedSkill(ctx, ws, world.catalog, k => k.requiresTarget && !k.isGroundTargeted && k.castTimeMs > 500, 'targeted skill with a cast time over 500 ms');
      await castOnNearestMonster(ctx, ws, playerId, world, m =>
        ws.send(JSON.stringify({ type: 'CastSkillStart', clientTime: Date.now(), payload: { skillId: fireball.templateId, targetId: m.objectId, pos: null } })));

      ws.send(JSON.stringify({ type: 'CastSkillStop', clientTime: Date.now() }));
      const interrupted = await findMessage(ws, ownMsg(playerId, 'CastInterrupted'), 2000);
      expect(interrupted.payload.skillId).toBe(fireball.templateId);
      expect(interrupted.payload.reason).toBe('cancelled');
    } finally {
      ws.close();
    }
  }, WALKING_TEST_TIMEOUT);
});

// ── Learned skills and item use (LearnedSkills / UseItem / ItemUsed / ItemUseRejected) ─────────────────────────
// Like everything above, nothing here hard-codes an item or a skill number: the usable items and the skill table come
// from the packets the server sends, and the cases that need a particular kind of bag item skip (with the reason) when
// the live character has none.

/** The newest Inventory snapshot this socket has received so far (its payload.items), or null. */
const latestInventory = ws => [...ws._seen].reverse().find(m => m.type === 'Inventory')?.payload.items ?? null;

describe('Learned skills and item use', () => {
  it('SkillCatalog entries carry unlockLevel, and LearnedSkills (sent right after the catalog) only names catalog skills', async () => {
    const ws = await wsConnect();
    try {
      const { playerId } = await wsAuth(ws);
      const { catalog } = await enterWorld(ws, playerId);
      for (const skill of catalog) expect(skill.unlockLevel).toEqual(expect.any(Number));

      // enterWorld stops reading at SkillCatalog, then drains for a second: the follow-up LearnedSkills is in ws._seen by now
      const learned = ws._seen.find(m => m.type === 'LearnedSkills');
      expect(learned, 'a LearnedSkills packet in the Spawned burst').toBeDefined();
      const skills = learned.payload.skills;
      expect(Array.isArray(skills)).toBe(true);
      expect(skills).toEqual([...skills].sort((a, b) => a - b)); // ascending, per the protocol
      const ids = new Set(catalog.map(s => s.templateId));
      for (const id of skills) expect(ids.has(id)).toBe(true);
    } finally {
      ws.close();
    }
  });

  it('UseItem with an unknown objectId is silently ignored (no ItemUsed, no ItemUseRejected)', async () => {
    const ws = await wsConnect();
    try {
      const { playerId } = await wsAuth(ws);
      await enterWorld(ws, playerId);
      const mark = ws._seen.length;
      ws.send(JSON.stringify({ type: 'UseItem', clientTime: Date.now(), payload: { objectId: 2147483000 } }));
      await new Promise(r => setTimeout(r, 1000));
      expect(ws._seen.slice(mark).filter(m => m.type === 'ItemUsed' || m.type === 'ItemUseRejected')).toEqual([]);
    } finally {
      ws.close();
    }
  });

  it('UseItem on a bag item with no use effect is rejected as "notUsable"', async ctx => {
    const ws = await wsConnect();
    try {
      const { playerId } = await wsAuth(ws);
      await enterWorld(ws, playerId);
      const item = (latestInventory(ws) ?? []).find(i => i.use === null);
      if (!item) ctx.skip('the character has no unusable bag item to try');
      ws.send(JSON.stringify({ type: 'UseItem', clientTime: Date.now(), payload: { objectId: item.objectId } }));
      const rejected = await findMessage(ws, m => m.type === 'ItemUseRejected', 3000);
      expect(rejected.payload).toMatchObject({ objectId: item.objectId, reason: 'notUsable' });
    } finally {
      ws.close();
    }
  });

  it('UseItem on a usable item is either rejected (fullHp / cooldown / dead) or answered by ItemUsed, ActorHealed and a fresh Inventory', async ctx => {
    const ws = await wsConnect();
    try {
      const { playerId } = await wsAuth(ws);
      await enterWorld(ws, playerId);
      const item = (latestInventory(ws) ?? []).find(i => i.use != null);
      if (!item) ctx.skip('the character has no usable bag item (e.g. a healing potion) to try');
      ws.send(JSON.stringify({ type: 'UseItem', clientTime: Date.now(), payload: { objectId: item.objectId } }));
      const answer = await findMessage(ws, m => m.type === 'ItemUsed' || m.type === 'ItemUseRejected', 3000);
      if (answer.type === 'ItemUseRejected') {
        // a live character may be at full HP (the usual case for a fresh one), dead, or on cooldown from an earlier run
        expect(['fullHp', 'cooldown', 'dead']).toContain(answer.payload.reason);
        expect(answer.payload.objectId).toBe(item.objectId);
      } else {
        expect(answer.payload).toMatchObject({ objectId: item.objectId, templateId: item.templateId });
        const healed = await findMessage(ws, m => m.type === 'ActorHealed' && m.payload.objectId === playerId, 3000);
        expect(healed.payload.hp).toBeLessThanOrEqual(healed.payload.maxHp);
        const inv = await findMessage(ws, m => m.type === 'Inventory', 3000);
        expect(Array.isArray(inv.payload.items)).toBe(true);
      }
    } finally {
      ws.close();
    }
  });
});

// -- Crafting, discovery log, achievement log (OpenCraft / CraftItem / CraftOpen / DiscoveryLog / AchievementLog) --
// Not run yet (written alongside the offline tests). Like the cases above, nothing hard-codes an NPC or recipe id: a
// station is found by asking every nearby NPC to OpenCraft, and the cases skip (with the reason) when none answers.

/** Sends OpenCraft to each non-monster NPC of the snapshot in turn until one answers with CraftOpen; returns that packet or null. */
async function findCraftStation(ws, world) {
  for (const npc of world.npcs.filter(n => n.kind !== 'Monster')) {
    ws.send(JSON.stringify({ type: 'OpenCraft', clientTime: Date.now(), payload: { npcId: npc.objectId } }));
    try {
      return await findMessage(ws, m => m.type === 'CraftOpen' && m.payload.npcId === npc.objectId, 2500);
    } catch { /* not a station (silently ignored) */ }
  }
  return null;
}

describe('Crafting and the logs', () => {
  it('the Spawned burst carries DiscoveryLog and AchievementLog with an entries list', async () => {
    const ws = await wsConnect();
    try {
      const { playerId } = await wsAuth(ws);
      await enterWorld(ws, playerId);
      const discovery = ws._seen.find(m => m.type === 'DiscoveryLog');
      const achievements = ws._seen.find(m => m.type === 'AchievementLog');
      expect(discovery, 'a DiscoveryLog packet in the Spawned burst').toBeDefined();
      expect(achievements, 'an AchievementLog packet in the Spawned burst').toBeDefined();
      expect(Array.isArray(achievements.payload.entries)).toBe(true);
      for (const entry of achievements.payload.entries) expect(entry).toMatchObject({ id: expect.any(Number), unlocked: expect.any(Boolean) });
    } finally {
      ws.close();
    }
  });

  it('OpenCraft on an unknown NPC is silently ignored (no CraftOpen)', async () => {
    const ws = await wsConnect();
    try {
      const { playerId } = await wsAuth(ws);
      await enterWorld(ws, playerId);
      const mark = ws._seen.length;
      ws.send(JSON.stringify({ type: 'OpenCraft', clientTime: Date.now(), payload: { npcId: -2147483000 } }));
      await new Promise(r => setTimeout(r, 1000));
      expect(ws._seen.slice(mark).filter(m => m.type === 'CraftOpen')).toEqual([]);
    } finally {
      ws.close();
    }
  });

  it('a crafting station answers OpenCraft with CraftOpen whose recipes carry their ingredients; CraftItem with an unknown recipe changes nothing', async ctx => {
    const ws = await wsConnect();
    try {
      const { playerId } = await wsAuth(ws);
      const world = await enterWorld(ws, playerId);
      const open = await findCraftStation(ws, world);
      if (!open) ctx.skip('no NPC near the character is a crafting station');
      expect(Array.isArray(open.payload.recipes)).toBe(true);
      for (const r of open.payload.recipes) {
        expect(r).toMatchObject({ recipeId: expect.any(Number), canCraft: expect.any(Boolean), meetsLevel: expect.any(Boolean) });
        for (const ing of r.ingredients) expect(ing).toMatchObject({ need: expect.any(Number), have: expect.any(Number) });
      }
      const mark = ws._seen.length;
      ws.send(JSON.stringify({ type: 'CraftItem', clientTime: Date.now(), payload: { npcId: open.payload.npcId, recipeId: 2147483000 } }));
      await new Promise(r => setTimeout(r, 1000));
      expect(ws._seen.slice(mark).filter(m => m.type === 'CraftOpen' || m.type === 'Inventory')).toEqual([]);
    } finally {
      ws.close();
    }
  });
});
