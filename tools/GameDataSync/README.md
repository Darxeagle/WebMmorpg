# GameDataSync

Downloads the "WebrpgConfig" Google Sheet (Items / Npcs / NpcLoot / Equipment tabs) and writes
`server/src/Data/config/items.json`, `npcs.json` and `equipment.json` for the server to load at startup.
Run this after editing the sheet to push a balance change live.

## One-time setup (Google Cloud service account)

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project (or reuse one) and
   enable the **Google Sheets API** for it.
2. Under **IAM & Admin → Service Accounts**, create a service account. No project roles are needed — it
   only needs access to the one sheet, granted in the next step.
3. On that service account, create a JSON key and download it. Save it as
   `tools/GameDataSync/service-account.json` (already gitignored) — never commit this file. Running
   without any arguments picks it up automatically from there.
4. Open the WebrpgConfig sheet, click **Share**, and add the service account's `client_email` (from the
   JSON key file) as a **Viewer**.

## Running

```
dotnet run --project tools/GameDataSync -- [spreadsheetId] [serviceAccountKeyPath] [outputDir]
```

All arguments are optional:
- `spreadsheetId` — defaults to the WebrpgConfig sheet id.
- `serviceAccountKeyPath` — defaults to the `GOOGLE_APPLICATION_CREDENTIALS` env var, then
  `service-account.json` next to the built exe (i.e. `tools/GameDataSync/service-account.json`,
  regardless of which directory you run the command from).
- `outputDir` — defaults to `server/src/Data/config`.

## Sheet layout

- **Items**: `TemplateId | Name | Stackable | MaxStack | EquipSlot` (EquipSlot blank if not equippable).
- **Npcs**: `TemplateId | Name | MaxHp | MinDamage | MaxDamage | RespawnMs | CanWander | WanderRadius | WanderPauseMinMs | WanderPauseMaxMs | Speed | CanAggro | AggroRadius | AggroScanMs`.
- **NpcLoot**: `NpcTemplateId | ItemTemplateId | Chance | MinCount | MaxCount` — one row per loot table
  entry; joined onto the parent NPC by `NpcTemplateId`.
- **Equipment**: `TemplateId | Stats | IsRanged | AttackRange` — one row per equippable item, keyed by the
  same `TemplateId` as its entry in the Items tab. `Stats` is a JSON blob deserialized straight into the
  shared BattleSystem `Stats` struct (e.g. `{"AttackDamage":5,"AttackSpeed":0.3}`) — `AttackDamage`/`Armor`
  replace the old flat AttackBonus/DefenseBonus columns, `AttackSpeed` replaces the old AttackSpeedBonus
  column; any other `Stats` field (AbilityPower, MagicResist, ...) works too, no column changes needed.
  `IsRanged`/`AttackRange` are optional (blank = melee/`CombatConfig.AttackRange`) and, like `Stats`'
  `AttackSpeed`, only a Weapon-slot item's values matter. `AttackSpeed` is ADDED to the player baseline
  attack speed (`CombatController.PlayerBaseAttackSpeed`, 0.8 attacks/sec) — 0 is a no-op, positive is
  faster, negative (e.g. a heavy two-hander) is slower. NPC attack speed is unrelated — see
  `NpcParams.AttackSpeedMultiplier`.
