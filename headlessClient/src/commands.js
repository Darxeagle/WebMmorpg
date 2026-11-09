// Exact {type, payload} shapes WebSocketHandler.cs expects for each command — the full vocabulary of
// "things a player can do", read straight from its switch on `mtype` (server/src/Network/WebSocketHandler.cs).
// Pure builders — sending is the caller's job.

export const commands = {
  move: (x, y, z = 0) => ({ type: "MoveRequest", payload: { dest: { x, y, z } } }),
  // Joystick-style walking: one ~1 s leg in a compass direction (whole degrees; 0 = +x/east, 90 = +y/south,
  // clockwise), clipped at obstacles, no detour. Re-send while "held"; cancels attack/gather/cast like `move`.
  moveDir: (dir) => ({ type: "MoveDir", payload: { dir } }),
  // Stops walking exactly where the character currently is (the stick release). Cancels nothing.
  stopMove: () => ({ type: "StopMove" }),
  attackStart: (targetId, force = false) => ({ type: "AttackStart", payload: { targetId, force } }),
  attackStop: () => ({ type: "AttackStop" }),

  gatherStart: (objectId) => ({ type: "GatherStart", payload: { objectId } }),
  gatherStop: () => ({ type: "GatherStop" }),

  castSkillStart: (skillId, targetId = null, pos = null) => ({
    type: "CastSkillStart",
    payload: { skillId, targetId, pos },
  }),
  castSkillStop: () => ({ type: "CastSkillStop" }),

  // Server-side Auto-battle: the SERVER plays the character (seeks the nearest monster around an anchor, fights,
  // re-targets, retaliates, weaves in the given skills) until switched off, killed, or moved to another map.
  // `skills` = ordered skill template ids (rotation priority): omit/null = keep the previous list, [] = basic
  // attack only. Idempotent. Every call is answered with an AutoBattleStatus packet (kept in self.autoBattle)
  // whose `ack` echoes the clientTime sent here. Walking, attacking, casting or interacting by hand pauses it
  // for a moment ("paused" + reason), after which it resumes from wherever the character ended up.
  setAutoBattle: (enabled, skills) => ({
    type: "SetAutoBattle",
    clientTime: Date.now(),
    payload: skills == null ? { enabled } : { enabled, skills },
  }),

  // Fixture and Machinery objects are handled identically server-side (same InteractAsync path) —
  // exposed as one verb since a player experiences both as "click the thing".
  interact: (objectId) => ({ type: "InteractFixture", payload: { objectId } }),

  equipItem: (objectId) => ({ type: "EquipItem", payload: { objectId } }),
  // Consumes one unit of a usable bag item (Inventory entry with a non-null `use`, e.g. a healing potion). Answered by
  // ItemUsed + ActorHealed + a fresh Inventory, or ItemUseRejected {reason: cooldown|dead|notUsable|fullHp}; an unknown id is ignored.
  useItem: (objectId) => ({ type: "UseItem", payload: { objectId } }),
  inspectItem: (objectId) => ({ type: "InspectItem", payload: { objectId } }),
  unequipItem: (slot) => ({ type: "UnequipItem", payload: { slot } }),
  pickupItem: (objectId) => ({ type: "PickupItem", payload: { objectId } }),

  openShop: (merchantId) => ({ type: "OpenShop", payload: { merchantId } }),
  buyItem: (merchantId, templateId, count) => ({ type: "BuyItem", payload: { merchantId, templateId, count } }),
  sellItem: (merchantId, objectId, count) => ({ type: "SellItem", payload: { merchantId, objectId, count } }),

  // Crafting at a station NPC: OpenCraft is answered by CraftOpen {npcId, npcName, recipes}; CraftItem by a fresh CraftOpen
  // (and an Inventory update) on success. CraftItem is silently ignored when out of range / below minLevel / short of an ingredient.
  openCraft: (npcId) => ({ type: "OpenCraft", payload: { npcId } }),
  craftItem: (npcId, recipeId) => ({ type: "CraftItem", payload: { npcId, recipeId } }),

  // Nearby chat: everyone in view (including this client) gets a ChatReceived {senderId, senderName, text}. The server cuts the text at 200 characters.
  chat: (text) => ({ type: "ChatMessage", payload: { text: String(text ?? "").slice(0, 200) } }),

  // Non-dialogue NPC interaction (the click on an NPC that is not a talk/quest/shop one); the server routes it like an interactable.
  interactNpc: (npcId) => ({ type: "InteractNpc", payload: { npcId } }),

  talkToNpc: (npcId) => ({ type: "TalkToNpc", payload: { npcId } }),
  acceptQuest: (npcId, questId) => ({ type: "AcceptQuest", payload: { npcId, questId } }),
  turnInQuest: (npcId, questId) => ({ type: "TurnInQuest", payload: { npcId, questId } }),
  cancelQuest: (questId) => ({ type: "CancelQuest", payload: { questId } }),

};
