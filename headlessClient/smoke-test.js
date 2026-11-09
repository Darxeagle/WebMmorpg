import { AgentClient } from "./src/agentClient.js";

// Two independent agents, connecting concurrently, each with their own agentId — proves they get
// distinct accounts/characters and don't interfere with each other.
const scout = new AgentClient({ agentId: "smoke-scout" });
const merchant = new AgentClient({ agentId: "smoke-merchant" });

await Promise.all([scout.ensureReady(), merchant.ensureReady()]);

const scoutSelf = scout.getState().self;
const merchantSelf = merchant.getState().self;
console.log("scout:", scoutSelf.characterId, "merchant:", merchantSelf.characterId);
if (scoutSelf.characterId === merchantSelf.characterId) {
  throw new Error("FAIL: both agentIds ended up on the same character");
}

console.log("\n=== scout moves ===");
await scout.move(400, 300);
await scout.wait(300);
console.log("scout entity in scout's own world:", JSON.stringify(scout.getState().entities[scoutSelf.characterId]));

console.log("\n=== does merchant see scout nearby? ===");
const merchantSeesScout = merchant.getState().entities[scoutSelf.characterId];
console.log(merchantSeesScout ? JSON.stringify(merchantSeesScout) : "(not in range / not yet received)");

scout.connection.close();
merchant.connection.close();
process.exit(0);
