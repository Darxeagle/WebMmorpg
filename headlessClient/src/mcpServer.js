import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { AgentClient } from "./agentClient.js";

const HTTP_BASE = process.env.WEBMMORPG_HTTP_BASE ?? "http://localhost:5000";
const WS_URL = process.env.WEBMMORPG_WS_URL ?? "ws://localhost:5000/ws";
const DEFAULT_AGENT_ID = process.env.WEBMMORPG_AGENT_ID ?? "default";

// One AgentClient per agentId — each gets its own persisted account, character, WebSocket connection,
// and world model, so multiple agents can play concurrently through this one MCP server process just by
// passing different `agentId`s. Lazily created on first use per id, then reused (same connection stays
// open across calls). Single-agent usage doesn't need to think about this at all: every tool's `agentId`
// is optional and falls back to WEBMMORPG_AGENT_ID / "default".
const clients = new Map();
function getClient(agentId = DEFAULT_AGENT_ID) {
  if (!clients.has(agentId)) {
    clients.set(agentId, new AgentClient({ agentId, httpBase: HTTP_BASE, wsUrl: WS_URL }));
  }
  return clients.get(agentId);
}

const text = (obj) => ({ content: [{ type: "text", text: JSON.stringify(obj, null, 2) }] });
const agentIdParam = z.string().optional().describe(
  `Which agent's character to act as, when multiple agents are playing at once (each gets its own persisted account/character). Omit to use "${DEFAULT_AGENT_ID}". Pick a stable, distinct name per concurrent player (e.g. "scout", "merchant-tester") and reuse it across calls — a new value creates a brand new character.`
);

/** Runs an action, gives the server a beat to react, then returns the resulting world state — so every
 * tool call is self-contained (send + see the effect) instead of needing a separate follow-up read. */
async function afterAction(agentId, fn) {
  const client = getClient(agentId);
  await client.ensureReady();
  await fn(client);
  await client.wait(300);
  return text(client.getState());
}

const server = new McpServer({ name: "webmmorpg-agent-client", version: "1.0.0" });

server.tool(
  "get_world_state",
  "Everything this character currently knows about the game world — its own hp/maxHp/level/pos (self.hp, self.pos...), exp bar (self.exp), mana/gold/map, every nearby entity (NPCs, players, loot, resource nodes, fixtures, machinery) keyed by objectId (an NPC with hp 0 is a corpse, `corpse: true`: not a target, it stays until NpcDespawn), recent nearby `chat`, any in-flight or just-resolved projectile/skillshot, inventory (usable items listed in self.usableItems), quest log, skill catalog (each entry marked learned/locked once self.learnedSkills is known) and any open shop/dialogue — built purely from server packets, the same information a real player's client has.",
  { agentId: agentIdParam },
  async ({ agentId }) => {
    const client = getClient(agentId);
    await client.ensureReady();
    return text(client.getState());
  }
);

server.tool(
  "move",
  "Walk to a destination position on the current map.",
  { x: z.number().int(), y: z.number().int(), z: z.number().int().optional(), agentId: agentIdParam },
  async ({ x, y, z, agentId }) => afterAction(agentId, (c) => c.move(x, y, z))
);

server.tool(
  "move_dir",
  "Walk in a compass direction for about one second (whole degrees: 0 = east/+x, 90 = south/+y, clockwise), stopping early at an obstacle without routing around it. Call again to keep walking; like `move`, it cancels any attack, gather or cast in progress.",
  { dir: z.number().int(), agentId: agentIdParam },
  async ({ dir, agentId }) => afterAction(agentId, (c) => c.moveDir(dir))
);

server.tool("stop_move", "Stop walking exactly where you currently are.", { agentId: agentIdParam }, async ({ agentId }) =>
  afterAction(agentId, (c) => c.stopMove())
);

server.tool(
  "attack_start",
  "Start auto-attacking a target (by objectId).",
  { targetId: z.number().int(), force: z.boolean().optional(), agentId: agentIdParam },
  async ({ targetId, force, agentId }) => afterAction(agentId, (c) => c.attackStart(targetId, force))
);

server.tool("attack_stop", "Stop auto-attacking.", { agentId: agentIdParam }, async ({ agentId }) =>
  afterAction(agentId, (c) => c.attackStop())
);

server.tool(
  "gather_start",
  "Start gathering a resource node (by objectId).",
  { objectId: z.number().int(), agentId: agentIdParam },
  async ({ objectId, agentId }) => afterAction(agentId, (c) => c.gatherStart(objectId))
);

server.tool("gather_stop", "Stop gathering.", { agentId: agentIdParam }, async ({ agentId }) =>
  afterAction(agentId, (c) => c.gatherStop())
);

server.tool(
  "cast_skill_start",
  "Cast a skill by its skillId, optionally at a target (objectId) or a ground position.",
  {
    skillId: z.number().int(),
    targetId: z.number().int().optional(),
    pos: z.object({ x: z.number().int(), y: z.number().int(), z: z.number().int().optional() }).optional(),
    agentId: agentIdParam,
  },
  async ({ skillId, targetId, pos, agentId }) =>
    afterAction(agentId, (c) => c.castSkillStart(skillId, targetId ?? null, pos ?? null))
);

server.tool("cast_skill_stop", "Cancel the current skill cast.", { agentId: agentIdParam }, async ({ agentId }) =>
  afterAction(agentId, (c) => c.castSkillStop())
);

server.tool(
  "set_auto_battle",
  "Switch the SERVER-side Auto-battle on or off. While on, the server plays this character on its own: it seeks the nearest monster within ~500 px of where it was switched on, fights it, re-targets after each kill, retaliates against whatever attacks it, and casts the given skills (in order, whenever ready and affordable) between basic attacks. It pauses while you walk, attack, cast, gather or interact by hand (status \"paused\" + reason) and resumes afterwards; it stops on death. `skills` = ordered skill template ids (rotation priority) - omit to keep the previous list, [] for basic attack only. Idempotent; the answer shows up in get_world_state as self.autoBattle ({enabled, status: seeking|fighting|paused|stopped, reason, targetId?, skills?, ack?}).",
  { enabled: z.boolean(), skills: z.array(z.number().int()).optional(), agentId: agentIdParam },
  async ({ enabled, skills, agentId }) => afterAction(agentId, (c) => c.setAutoBattle(enabled, skills))
);

server.tool(
  "interact",
  "Click/interact with a fixture or piece of machinery (by objectId) — e.g. read a lore object or flip a lever.",
  { objectId: z.number().int(), agentId: agentIdParam },
  async ({ objectId, agentId }) => afterAction(agentId, (c) => c.interact(objectId))
);

server.tool(
  "equip_item",
  "Equip an inventory item (by its inventory objectId).",
  { objectId: z.number().int(), agentId: agentIdParam },
  async ({ objectId, agentId }) => afterAction(agentId, (c) => c.equipItem(objectId))
);

server.tool(
  "use_item",
  "Use (consume one unit of) an inventory item that has a non-null `use` - e.g. a healing potion (by its inventory objectId; usable items are also listed in self.usableItems). On success the events show ItemUsed and your hp rises; if nothing happened, look for an ItemUseRejected event in lastEvents (reason: cooldown, dead, notUsable, fullHp). An unknown objectId is silently ignored.",
  { objectId: z.number().int(), agentId: agentIdParam },
  async ({ objectId, agentId }) => afterAction(agentId, (c) => c.useItem(objectId))
);

server.tool(
  "inspect_item",
  "Inspect an inventory item to read its lore/description text (by its inventory objectId).",
  { objectId: z.number().int(), agentId: agentIdParam },
  async ({ objectId, agentId }) => afterAction(agentId, (c) => c.inspectItem(objectId))
);

server.tool(
  "unequip_item",
  "Unequip whatever is in the given slot (\"Weapon\" or \"Armor\").",
  { slot: z.string(), agentId: agentIdParam },
  async ({ slot, agentId }) => afterAction(agentId, (c) => c.unequipItem(slot))
);

server.tool(
  "pickup_item",
  "Pick up a ground item (by its objectId, from a LootSpawn entity).",
  { objectId: z.number().int(), agentId: agentIdParam },
  async ({ objectId, agentId }) => afterAction(agentId, (c) => c.pickupItem(objectId))
);

server.tool(
  "open_shop",
  "Open a merchant NPC's shop (by its objectId) to see its stock.",
  { merchantId: z.number().int(), agentId: agentIdParam },
  async ({ merchantId, agentId }) => afterAction(agentId, (c) => c.openShop(merchantId))
);

server.tool(
  "buy_item",
  "Buy an item from an already-opened merchant.",
  { merchantId: z.number().int(), templateId: z.number().int(), count: z.number().int(), agentId: agentIdParam },
  async ({ merchantId, templateId, count, agentId }) => afterAction(agentId, (c) => c.buyItem(merchantId, templateId, count))
);

server.tool(
  "sell_item",
  "Sell an inventory item to a merchant.",
  { merchantId: z.number().int(), objectId: z.number().int(), count: z.number().int(), agentId: agentIdParam },
  async ({ merchantId, objectId, count, agentId }) => afterAction(agentId, (c) => c.sellItem(merchantId, objectId, count))
);

server.tool(
  "open_craft",
  "Open a crafting NPC's recipe list (by its objectId; the server walks you into range first). Ignored for an unknown NPC or one that is no crafting station. The answer lands in self.craftOpen: each recipe with its ingredients (need/have), minLevel and canCraft.",
  { npcId: z.number().int(), agentId: agentIdParam },
  async ({ npcId, agentId }) => afterAction(agentId, (c) => c.openCraft(npcId))
);

server.tool(
  "craft_item",
  "Craft one item (by recipeId from self.craftOpen.recipes) at a crafting NPC (by objectId). Silently ignored when the recipe is unknown, you are out of range (80 px), below minLevel or missing an ingredient. Consumes the ingredients; self.craftOpen and self.inventory refresh on success.",
  { npcId: z.number().int(), recipeId: z.number().int(), agentId: agentIdParam },
  async ({ npcId, recipeId, agentId }) => afterAction(agentId, (c) => c.craftItem(npcId, recipeId))
);

server.tool(
  "chat",
  "Say something in nearby chat (cut at 200 characters). Everyone in view, you included, receives it; read it back in get_world_state under `chat` ({senderId, senderName, text}).",
  { text: z.string().min(1), agentId: agentIdParam },
  async ({ text: message, agentId }) => afterAction(agentId, (c) => c.chat(message))
);

server.tool(
  "interact_npc",
  "Interact with an NPC (by its objectId) the way a click on it does when it is not a plain dialogue: the server handles it like an interactable. For dialogue, quests and shops use talk_to_npc / open_shop.",
  { npcId: z.number().int(), agentId: agentIdParam },
  async ({ npcId, agentId }) => afterAction(agentId, (c) => c.interactNpc(npcId))
);

server.tool(
  "talk_to_npc",
  "Talk to an NPC (by its objectId) — opens dialogue, credits any active Talk-objective quest.",
  { npcId: z.number().int(), agentId: agentIdParam },
  async ({ npcId, agentId }) => afterAction(agentId, (c) => c.talkToNpc(npcId))
);

server.tool(
  "accept_quest",
  "Accept a quest (by questId) from its giver NPC (by objectId). Fails if the NPC is not that quest's giver.",
  { npcId: z.number().int(), questId: z.number().int(), agentId: agentIdParam },
  async ({ npcId, questId, agentId }) => afterAction(agentId, (c) => c.acceptQuest(npcId, questId))
);

server.tool(
  "turn_in_quest",
  "Turn in a completed quest (by questId) to its turn-in NPC (by objectId) - usually the giver, but a quest may name another NPC (see turnInNpcName in the quest log / NpcDialogue).",
  { npcId: z.number().int(), questId: z.number().int(), agentId: agentIdParam },
  async ({ npcId, questId, agentId }) => afterAction(agentId, (c) => c.turnInQuest(npcId, questId))
);

server.tool(
  "cancel_quest",
  "Abandon an active quest (by questId).",
  { questId: z.number().int(), agentId: agentIdParam },
  async ({ questId, agentId }) => afterAction(agentId, (c) => c.cancelQuest(questId))
);

server.tool(
  "wait",
  "Do nothing for a bit and let the world state catch up — use after an action whose effect takes a moment (a cast landing, a dash finishing, walking a long distance) before reading get_world_state again.",
  { ms: z.number().int().min(0).max(30000), agentId: agentIdParam },
  async ({ ms, agentId }) => {
    const client = getClient(agentId);
    await client.ensureReady();
    await client.wait(ms);
    return text(client.getState());
  }
);

server.tool(
  "list_active_agents",
  "List every agentId currently connected through this MCP server process (i.e. every concurrent player this tool is juggling right now) and each one's characterId/map, so you can tell who's already playing before picking a new agentId.",
  {},
  async () => text(Array.from(clients.entries()).map(([agentId, c]) => ({ agentId, ...c.getState().self }))
));

const transport = new StdioServerTransport();
await server.connect(transport);
