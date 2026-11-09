import { AuthClient } from "./authClient.js";
import { Connection } from "./connection.js";
import { WorldModel } from "./worldModel.js";
import { commands } from "./commands.js";

const DEFAULT_HTTP_BASE = process.env.WEBMMORPG_HTTP_BASE ?? "http://localhost:5000";
const DEFAULT_WS_URL = process.env.WEBMMORPG_WS_URL ?? "ws://localhost:5000/ws";
const WAIT_TIMEOUT_MS = 10_000;

// CharacterService enforces "3-16 letters, digits or underscores" — an agentId is a free-form string
// (an orchestrating agent might pick "scout-1" or "merchant tester"), so deriving a default character
// name from it needs to actually satisfy that rule, not just happen to when it does.
function sanitizeCharacterName(raw) {
  let name = raw.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 16);
  if (name.length < 3) name = `Agent_${name}`.slice(0, 16);
  return name;
}

/**
 * Plays WebMmorpg the way a real player's client does: REST auth -> WS Auth -> character list/select
 * (auto, no human involved) -> Spawned -> then just sends the same commands a player has access to and
 * learns about the world purely from the packets that come back. Never touches server source or
 * GameData directly — see .claude/agents/tester.md's sibling rule, same principle, different agent.
 */
export class AgentClient {
  /**
   * agentId identifies WHICH persisted account/character this instance plays as — see
   * authClient.js's per-agentId account file. Two AgentClient instances with different agentIds are two
   * fully independent players (own account, own character, own WebSocket connection, own world model),
   * so N agents can play concurrently without stepping on each other; two instances with the SAME agentId
   * would fight over one character's single connection, so don't do that on purpose.
   */
  constructor({ agentId = "default", httpBase = DEFAULT_HTTP_BASE, wsUrl = DEFAULT_WS_URL } = {}) {
    this.agentId = agentId;
    this.httpBase = httpBase;
    this.wsUrl = wsUrl;
    this.world = new WorldModel();
    this.connection = new Connection(wsUrl);
    this._waiters = [];
    this._ready = null;
    this._characterId = null;
    // Connection status, surfaced through getState() so a tool call after a drop reports the truth
    // instead of silently returning the last-known (now stale) snapshot — see connection.js's onClose.
    this.connected = false;
    this._reconnecting = false;
  }

  /** True once the server said another connection took this character over (SessionReplaced — recorded by the world model as `self.sessionReplaced`, which getState() reports). The server closes this socket right after; reconnecting would just take the character back from the other connection, which would reconnect in turn — an endless ping-pong — so a replaced agent stays down. */
  get replaced() {
    return this.world.self.sessionReplaced != null;
  }

  /** Idempotent — later calls just return the same in-flight/completed bootstrap. Character name defaults to a sanitized version of this instance's agentId, so each agent's character is recognizable as theirs. */
  async ensureReady(characterName = sanitizeCharacterName(this.agentId)) {
    if (!this._ready) this._ready = this._bootstrap(characterName);
    return this._ready;
  }

  async _bootstrap(characterName) {
    this.connection.onMessage = (msg) => {
      this.world.apply(msg);
      this._checkWaiters(msg);
    };
    this.connection.onClose = (intentional) => this._handleDisconnect(intentional);

    await this._connectAndAuth();

    this._send({ type: "RequestCharacterList" });
    const list = await this._waitFor((m) => m.type === "CharacterList");

    let characters = list.payload?.characters ?? [];
    if (characters.length === 0) {
      this._send({ type: "CreateCharacter", payload: { name: characterName } });
      await this._waitFor((m) => m.type === "CharacterCreateResult");
      this._send({ type: "RequestCharacterList" });
      const relisted = await this._waitFor((m) => m.type === "CharacterList");
      characters = relisted.payload?.characters ?? [];
    }
    if (characters.length === 0) throw new Error("no character available even after auto-create");

    this._characterId = characters[0].id ?? characters[0].Id;
    await this._selectCharacterAndSpawn(this._characterId);
    this.connected = true;
    return true;
  }

  /** Fresh transport + full Auth handshake — shared by the initial bootstrap and every reconnect
   * attempt, since both need exactly the same "new socket, re-authenticate" sequence. Re-running
   * autoLogin is cheap (register 409s, login just re-issues a token), same as the very first call. */
  async _connectAndAuth() {
    const auth = new AuthClient(this.httpBase);
    const { accessToken, sessionId } = await auth.autoLogin(this.agentId);
    await this.connection.connect();
    this._send({ type: "Auth", payload: { accessToken, sessionId } });
    await this._waitFor((m) => m.type === "AuthResult");
  }

  async _selectCharacterAndSpawn(characterId) {
    this._send({ type: "SelectCharacter", payload: { characterId } });
    const selectResult = await this._waitFor((m) => m.type === "CharacterSelectResult");
    this.world.self.characterId = selectResult.characterId;
    this.world.self.mapId = selectResult.mapId;

    // Tells the server "I've appeared" — triggers the initial burst of nearby-entity Spawn packets
    // plus this character's own Inventory/Gold/Mana/QuestLog/SkillCatalog, same as a real client does
    // right after picking a character (see WebSocketHandler.cs's "Spawned" handler).
    this._send({ type: "Spawned" });
    // No single reply packet marks "the initial burst is done" — give it a beat to land before the
    // first tool call reads world state, same as a real client's first render being a frame or two late.
    await new Promise((r) => setTimeout(r, 500));
  }

  /** Fires on every socket close. Unlike clientGodot/src/app/app.gd's own
   * _handleUnexpectedDisconnect (which gives up after 8 attempts and falls back to a login screen a
   * human can act on), this retries indefinitely — an agent has no human standing by to notice a
   * "connection lost" state and manually refresh, so it needs to recover on its own no matter how long
   * the outage lasts (a slow rebuild, a devops restart cycle, several restarts in a row...). Backoff
   * still ramps up front (1s, 2s, 3s, ...) but caps at 8s between attempts forever after, so a long
   * outage doesn't spam the server but a short one still recovers quickly. Guarded on `wasConnected` so
   * a failure during the very first connect (before `connected` is ever true) doesn't race with
   * _bootstrap's own error handling — only an established session retries here. */
  async _handleDisconnect(intentional) {
    const wasConnected = this.connected;
    this.connected = false;
    if (intentional || this.replaced || this._reconnecting || !wasConnected) return;
    this._reconnecting = true;

    // Stale entities/projectiles belonged to the connection that just died — a successful reconnect
    // gets a fresh Spawn burst from the server.
    this.world.entities.clear();
    this.world.projectiles.clear();

    for (let attempt = 1; ; attempt++) {
      await this.wait(Math.min(1000 * attempt, 8000));
      try {
        await this._connectAndAuth();
        await this._selectCharacterAndSpawn(this._characterId);
        this.connected = true;
        this._reconnecting = false;
        return;
      } catch {
        // expected mid-outage (server still down, etc.) — keep retrying, no give-up
      }
    }
  }

  getState() {
    return { connected: this.connected, reconnecting: this._reconnecting, ...this.world.snapshot() };
  }

  // One method per command.js builder — thin, just needs ensureReady() to have already run.
  move(x, y, z) { return this._send(commands.move(x, y, z)); }
  moveDir(dir) { return this._send(commands.moveDir(dir)); }
  stopMove() { return this._send(commands.stopMove()); }
  attackStart(targetId, force) { return this._send(commands.attackStart(targetId, force)); }
  attackStop() { return this._send(commands.attackStop()); }
  gatherStart(objectId) { return this._send(commands.gatherStart(objectId)); }
  gatherStop() { return this._send(commands.gatherStop()); }
  castSkillStart(skillId, targetId, pos) { return this._send(commands.castSkillStart(skillId, targetId, pos)); }
  castSkillStop() { return this._send(commands.castSkillStop()); }
  setAutoBattle(enabled, skills) { return this._send(commands.setAutoBattle(enabled, skills)); }
  interact(objectId) { return this._send(commands.interact(objectId)); }
  equipItem(objectId) { return this._send(commands.equipItem(objectId)); }
  useItem(objectId) { return this._send(commands.useItem(objectId)); }
  inspectItem(objectId) { return this._send(commands.inspectItem(objectId)); }
  unequipItem(slot) { return this._send(commands.unequipItem(slot)); }
  pickupItem(objectId) { return this._send(commands.pickupItem(objectId)); }
  openShop(merchantId) { return this._send(commands.openShop(merchantId)); }
  buyItem(merchantId, templateId, count) { return this._send(commands.buyItem(merchantId, templateId, count)); }
  sellItem(merchantId, objectId, count) { return this._send(commands.sellItem(merchantId, objectId, count)); }
  openCraft(npcId) { return this._send(commands.openCraft(npcId)); }
  craftItem(npcId, recipeId) { return this._send(commands.craftItem(npcId, recipeId)); }
  chat(text) { return this._send(commands.chat(text)); }
  interactNpc(npcId) { return this._send(commands.interactNpc(npcId)); }
  talkToNpc(npcId) { return this._send(commands.talkToNpc(npcId)); }
  acceptQuest(npcId, questId) { return this._send(commands.acceptQuest(npcId, questId)); }
  turnInQuest(npcId, questId) { return this._send(commands.turnInQuest(npcId, questId)); }
  cancelQuest(questId) { return this._send(commands.cancelQuest(questId)); }

  /** Lets a tool call pause and let async server responses accumulate into the world model before reading it. */
  wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

  _send(obj) {
    this.connection.send(obj);
  }

  _waitFor(predicate) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._waiters = this._waiters.filter((w) => w.resolve !== resolve);
        reject(new Error("timed out waiting for expected server response"));
      }, WAIT_TIMEOUT_MS);
      this._waiters.push({ predicate, resolve: (m) => { clearTimeout(timer); resolve(m); } });
    });
  }

  _checkWaiters(msg) {
    const match = this._waiters.find((w) => w.predicate(msg));
    if (match) {
      this._waiters = this._waiters.filter((w) => w !== match);
      match.resolve(msg);
    }
  }
}
