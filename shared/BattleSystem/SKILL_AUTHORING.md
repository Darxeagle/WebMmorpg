# Battle System — справочник для построения JSON скиллов по текстовому описанию

Скилл описывается **двумя** JSON-блоками с разными задачами и разным регистром ключей:

| Файл | Sheet-таб | Класс C# | Отвечает за |
|---|---|---|---|
| `server/src/Data/config/skills.json` | "Skills", колонка Definition | `Skill` (`shared/BattleSystem/Models/*.cs`) | **ЧТО** делает скилл: урон/хил/баф/CC, snake_case |
| `server/src/Data/config/skill_casts.json` | "SkillCasts", колонка Params | `SkillCastTemplate`/`SkillCastParams` (`shared/GameData.Contracts/*.cs`) | **КАК** он кастуется: мана, кулдаун, дальность, форма таргетинга, PascalCase |

Связь: `SkillCastTemplate.SkillId` (строка) ↔ `Skill.Id`. Сетевой id — `TemplateId` (int).
Регистр нельзя путать: `skills.json` парсится вручную по `snake_case`, `skill_casts.json` — обычным `System.Text.Json` по `PascalCase` (case-insensitive).

## 1. skill_casts.json — параметры каста

```
TemplateId int, SkillId string, Name string, Class string (только для описания, гейта нет),
ManaCost int, CastTimeMs long (0 = мгновенно), CooldownMs long, Range double, Params {...}
```

`Params` (`SkillCastParams`) — все поля опциональны, дефолт безвреден, **не пишите поле, если оно равно дефолту** (конвенция "без нулевых значений"):

- `CastShape` (enum, default `SingleTarget`) — форма, см. §3.
- `IsGroundTargeted` (bool) — нужна точка клика (blink, frost_nova).
- `RequiresTarget` (bool) — нужна живая цель.
- `IsProjectile` (bool) + `ProjectileSpeed` (double) — физический полёт снаряда.
- `Radius` (double) — радиус сплэша вокруг точки импакта/AoE-центра (не радиус отрисовки снаряда).
- `MeleeStandoff` / `DashSpeed` / `Distance` (double) — для `Charge`/`DashAndTouch`: где остановиться, скорость, фикс. длина рывка (0 = адаптивно: до цели минус MeleeStandoff).
- `DestroysOnHit` (bool, default true) — false = снаряд пронзает и бьёт всех по пути, летит до `Range` (механизм реализован, но сейчас ни один скилл его не использует — годится для "ядовитого облака").
- `IsSkillshot` (bool, default true) — true = уворачиваемый полёт по прямой (`SkillshotController`), false = хоуминг по скалярной дистанции (`ProjectileController`, всегда попадает).
- `EffectColor` (string? hex), `EffectDurationMs` (long, default 300) — вспышка на импакте.
- `ProjectileRadius`/`ProjectileColor`/`ProjectileOutlineColor` — визуал самого летящего снаряда.
- `CastFromPlace` (bool) — резолв прямо с места каста, без подхода (blink).

## 2. skills.json — движковое дерево эффектов

```
Skill { id, triggers: [Trigger], subjects: [Subject], required_buffs: [Buff] }
Trigger { type: OnCast|OnTargetHit (для скилла) | OnApply|OnTick (для бафа), effects: [Effect] }
```

Общие поля `Effect`: `type`, `category` (Primary|Secondary|BuffPrimary, для фильтров модификаторов), `target` (Self|Other), `tags` ([Physical|Magical|Fire|Cold|Lightning|Poison|Bleeding|Sand] — **только косметика для тултипа, никакого сопротивления/множителя не считается**), `sub_effects` (вложенные Effect, срабатывают через условие-родитель).

Типы эффектов и их поля:
- `Damage { damage: StatValue }`, `Heal { heal: StatValue }`
- `DamagePerBuffStack { buff_id, buff_owner(Self|Other, default Other), damage }`
- `Buff` / `Debuff` (одна и та же форма) `{ buff_id, stacks(default "1"), duration(default "0", сек), power(default "1") }`
- `ChanceCondition { chance: StatValue(0..1) }` — sub_effects только при удачном броске
- `BuffCondition { buff_id, required_stacks(default 1), buff_owner(default Self) }`
- `HealthCondition { health_percent(default 0.5), less_than(default true) }` — для добивающих ударов
- `RemoveBuff { buff_id, buff_owner(default Self), stacks_to_remove(default 999) }`
- `Teleport { max_distance: StatValue }`, `Knockback { distance: StatValue, speed: StatValue }` — обрабатываются отдельно от обычного движка (позиция — не часть UnitModel). `speed` = 0 (по умолчанию): мгновенный толчок. `speed` > 0: отбрасывание как жёсткий контроль: цель получает Stun (баф `knocked_back`: не ходит, не атакует, не кастует) на время полёта distance / speed и летит на distance со скоростью speed; убитую цель не двигаем

**StatValue** — формула скейлинга, парсится как строка: `"25 + 15 AD + 10 AP"` → `Base=25 + 15%*AttackDamage + 10%*AbilityPower` цели-кастера. Суффиксы `AD`/`AP` обязательны и регистрозависимы; что угодно другое — плоское число. **У скилла нет собственного скейлинга по уровню каста** — сила растёт только через живые AD/AP кастера (шмот+бафы); левел-скейлинг NPC (`Stats + StatsPerLevel*(Level-1)`) — это его *базовые* статы, а не поле скилла.

`Buff` (внутри `required_buffs`, отдельной таблицы бафов нет):
```
id, is_unique(default true), stacks_max(default 1),
stats_base: Stats, stats_per_stack: Stats (существует, но нигде не используется — свободная точка расширения),
triggers: [OnApply|OnTick], subjects: [],
status_effect: null|Root|Fear|Charging|Slow  — CC-тег, который читают движение/AI
```
`Stats` (snake_case, действуют флэт-бонусом, пока баф активен): `health, attack_damage, ability_power, armor, magic_resist, attack_speed, attack_rating, defence_rating, dodge_rating, accuracy_rating, blocking_rating, penetration_rating, move_speed_bonus`. **Armor/MagicResist хранятся и видны в тултипе, но урон не снижают** — механики брони нет.
`TickIntervalSeconds` DoT/HoT — **не авторится из JSON**, всегда 1 сек (код-константа).

## 3. Формы каста (`CastShape`, обязателен по имени, опечатка = ошибка загрузки)

- `SingleTarget` — обычный удар/чистый селф-баф (дефолт).
- `SelfAoe` — мгновенный радиус вокруг кастера (`whirlwind_slash`).
- `GroundAoe` — мгновенный радиус вокруг точки клика, `IsGroundTargeted=true` (`frost_nova`).
- `Charge` — реальный хоуминг-рывок к живой позиции цели, останавливается за `MeleeStandoff` (`charge`).
- `DashAndTouch` — рывок по прямой, направление фиксируется в момент каста, резолвится непрерывно во время полёта; ближайший аналог "движущегося AoE", т.к. бьёт всех новых врагов в `Radius` от текущей позиции кастера (`gore_charge`).
- `AutoAttack` — обычная атака оружием, обёрнутая в скилл-цикл; авто-повторяется; `CastTimeMs`/`Range` — заглушки, реально берутся из живого профиля оружия/NPC.

## 4. CC-вокабуляр (`status_effect` на бафе)

`Root` (не двигается, но атакует), `Fear` (движение уводится от источника, решается один раз при наложении), `Charging` (самонакладываемый рут во время рывка), `Slow` (величина = `Power` бафа, в процентах). **`Stun` не реализован** — "оглушение" нужно моделировать как `Root`.

## 5. Что уже можно и чего нет (для area/траектории)

Работает: статичный AoE-пульс (`SelfAoe`/`GroundAoe`), уворачиваемый снаряд по прямой линии со сплэшем на попадании, хоуминг-снаряд (всегда попадает), пронзающий снаряд через `DestroysOnHit:false` (реализовано, но не используется ни в одном скилле), "движущийся круг" при рывке (`DashAndTouch`).
Нет: независимого летящего объекта с собственной длящейся зоной ("настоящее облако с эффектом по пути" нужно собирать вручную — накладывать `Buff` со `status_effect:"Slow"` на каждый пронзающий хит); скилл-специфичного скейлинга по уровню персонажа; настраиваемого тик-рейта DoT/HoT; реально используемого `stats_per_stack`.

## 6. Готовый пример (простейший скилл)

`skills.json`:
```json
{ "id": "heroic_strike", "subjects": [], "required_buffs": [],
  "triggers": [ { "type": "OnTargetHit", "effects": [
    { "type": "Damage", "damage": "30 + 80 AD", "tags": ["Physical"], "category": "Primary", "target": "Other" }
  ] } ] }
```
`skill_casts.json`:
```json
{ "TemplateId": 1, "SkillId": "heroic_strike", "Name": "Heroic Strike", "Class": "Warrior",
  "ManaCost": 0, "CastTimeMs": 0, "CooldownMs": 3000, "Range": 60,
  "Params": { "RequiresTarget": true } }
```

Пример с DoT-дебаффом на снаряде (`arcane_missiles`) — накладывает стакающийся `Buff` с `OnTick`-эффектом внутри `required_buffs`:
```json
{ "id": "arcane_missiles", "subjects": [],
  "triggers": [ { "type": "OnTargetHit", "effects": [
    { "type": "Damage", "damage": "25 + 50 AP", "tags": ["Magical"], "category": "Primary", "target": "Other" },
    { "type": "Buff", "buff_id": "arcane_mark", "stacks": "1", "duration": "6", "power": "1", "tags": ["Magical"], "category": "Secondary", "target": "Other" }
  ] } ],
  "required_buffs": [ { "id": "arcane_mark", "is_unique": true, "stacks_max": 5, "stats_base": {}, "stats_per_stack": {},
    "subjects": [], "triggers": [ { "type": "OnTick", "effects": [
      { "type": "Damage", "damage": "5 + 10 AP", "category": "BuffPrimary", "target": "Self", "tags": ["Magical"] }
    ] } ] } ] }
```
`skill_casts.json`: `{ "TemplateId": 8, "SkillId": "arcane_missiles", "Name": "Arcane Missiles", "Class": "Mage", "ManaCost": 25, "CastTimeMs": 800, "CooldownMs": 6000, "Range": 450, "Params": { "RequiresTarget": true, "IsProjectile": true, "ProjectileSpeed": 500 } }`

## Прочие ссылки

Диспетчеризация каста: `server/src/Gameplay/Controllers/SkillsController.cs`. Применение эффектов: `server/src/Gameplay/Controllers/EffectsController.cs`. Резолв формул: `shared/BattleSystem/EffectsSolver.cs`. NPC-каст: `NpcParams.SkillTemplateId` + `server/src/Gameplay/Behaviors/AttackBehavior.cs` (проверка каждые 250мс). Готовые примеры для сверки чисел: `tests/SkillCastTests.cs`, `tests/NpcSkillTests.cs`, `tests/KnockbackTests.cs`, `tests/RootEffectTests.cs`, `tests/FearEffectTests.cs`.
