---
name: test-fixtures-hearthfield
description: How the test suite gets Hearthfield data after the single-map content rebuild (HearthData, TestConfig, QuestDataOverlay) and the parallel-class GameData trap
metadata:
  type: project
---

Since the hearthfield-only rebuild (2026-10-24) tests must not hard-code template ids (old ids 1..7 are gone; content ids start at 2000001).

- `HearthData` (tests/TestServices.cs) parses the shipped json directly (not GameData): `Item/Npc/Node(name)`, `Quest(predicate, what)`, `SequelOf`, `NpcWithoutQuests(slot, kind)`. Look things up by NAME or by SHAPE.
- `TestConfig.BaseConfigDir` = shipped config + test-only rows (recipes; shipped recipes.json is empty). `TestServices.Build()` loads it through `TestConfig.Reload()`.
- `QuestDataOverlay` registers with TestConfig; every Build() re-applies live overlays, so parallel classes no longer wipe each other's synthetic quests.
- Trap: xunit runs classes in parallel against the process-wide static GameData; two classes hanging synthetic overlay quests on the SAME shipped NPC see each other's quests. Give each class its own `NpcWithoutQuests(slot)`.
- Rule: any test class that calls `GameData.Load` itself (LocationSyncBuildTests, SkillCastTests, SkillshotSplashDoubleHitTests, HearthfieldTests, MapDrivenSpawnTests) must carry `[Collection("MapData tests")]` (DisableParallelization), otherwise it races with Build() in other classes (was seen as a flaky LocationSyncBuildTests failure). Fixed 2026-10-24.
- `HearthData.Pois`/`Poi(kind, where)`/`AnyMonsterId` give shipped poispawners rows by shape; PoiSpawnerTests builds its synthetic map with one zone per real POI zone name.
- Shape lookups rot when content grows (2026-11-09: QuestTests/QuestIndicatorTests were red ~10 days after the Dion story rebuild: every shipped quest has a MinLevel, most hand in at another NPC, givers have extra entry quests). `HearthData.KillChainRoot()` now encodes those assumptions; a test must still raise the player to MinLevel (`Unlock`). A red default run usually means shipped data drifted from the tests: check `git log` of `server/src/Data/config/` first.
- Open bug: BlacksmithJobBehavior hardcodes ore/coal ids 15/16 (bugs/server-blacksmith-hardcoded-ore-coal-ids.md).
