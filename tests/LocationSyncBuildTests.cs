using System.Text.Json;

/// <summary>
/// <c>LocationSync build</c> (tools/LocationSync): the offline compiler from the tracked
/// <c>shared/maps/*/location-data.json</c> files to <c>server/src/Data/config/*.json</c>. These tests build from the
/// REAL location data, load the result through the server's own <see cref="GameData"/> loader and check that every
/// cross-reference resolves, that the checked-in config is exactly what build produces, and the special id rules.
/// </summary>
[Collection("MapData tests")] // calls the process-wide GameData.Load itself: must not overlap another class's TestServices.Build()
public class LocationSyncBuildTests
{
    private static readonly string[] ConfigFiles =
        { "items.json", "npcs.json", "equipment.json", "resourcenodes.json", "recipes.json", "poispawners.json", "quests.json", "triggers.json" };

    private static ConfigBuilder.BuiltConfig BuildReal(out string repoRoot)
    {
        repoRoot = TestMaps.RepoRoot();
        var files = ConfigBuilder.LoadLocationFiles(Path.Combine(repoRoot, "shared", "maps"));
        Assert.NotEmpty(files);
        return ConfigBuilder.Build(files.Select(f => f.data));
    }

    private static List<SkillCastTemplate> SkillCasts(string configDir) =>
        JsonSerializer.Deserialize<List<SkillCastTemplate>>(File.ReadAllText(Path.Combine(configDir, "skill_casts.json")), new JsonSerializerOptions { PropertyNameCaseInsensitive = true })!;

    private static IReadOnlySet<int> SkillCastIds(string configDir) => SkillCasts(configDir).Select(s => s.TemplateId).ToHashSet();

    private static IReadOnlySet<int> PlayerSkillCastIds(string configDir) => SkillCasts(configDir).Where(s => s.IsPlayerSkill()).Select(s => s.TemplateId).ToHashSet();

    [Fact]
    public void RealLocationData_BuildsValidates_AndLoadsThroughGameData()
    {
        var built = BuildReal(out var root);
        var realConfig = Path.Combine(root, "server", "src", "Data", "config");

        var errors = ConfigBuilder.Validate(built, SkillCastIds(realConfig), Path.Combine(root, "shared", "art-cache"), PlayerSkillCastIds(realConfig), Path.Combine(root, "shared", "sprites"));
        Assert.Empty(errors);

        var tmp = Path.Combine(Path.GetTempPath(), "webrpg_test_locsync_" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(tmp);
        try
        {
            ConfigBuilder.Write(built, tmp);
            foreach (var f in new[] { "skills.json", "skill_casts.json" }) File.Copy(Path.Combine(realConfig, f), Path.Combine(tmp, f));

            // Same loader the server uses. The built data equals the checked-in config (see the sync test below), so the
            // process-wide static other tests read is unchanged in content; restored in finally anyway.
            GameData.Load(tmp); // bare Load on purpose: this test loads the freshly BUILT config, not the shipped one
            Assert.Equal(built.Items.Count, GameData.GetItems().Count);
            Assert.Equal(built.Npcs.Count, GameData.GetNpcs().Count);
            Assert.Equal(built.Quests.Count, GameData.GetQuests().Count);
            Assert.Equal(built.PoiSpawners.Count, GameData.GetPoiSpawners().Count);
            Assert.Equal(built.Triggers.Count, GameData.GetTriggers().Count);
            Assert.Equal(built.ResourceNodes.Count, GameData.GetResourceNodes().Count);

            // every reference resolves through the loaded tables (independent of Validate's own bookkeeping)
            foreach (var q in GameData.GetQuests())
            {
                if (!q.IsAuto) Assert.NotNull(GameData.GetNpc(q.GiverNpcTemplateId)); // an auto quest has no giver (Validate checks that it has none)
                if (q.TurnInNpcTemplateId != 0) Assert.NotNull(GameData.GetNpc(q.TurnInNpcTemplateId));
                foreach (var pre in ConfigBuilder.PrerequisiteIds(q)) Assert.NotNull(GameData.GetQuest(pre));
                if (q.RewardItemTemplateId != 0) Assert.NotNull(GameData.GetItem(q.RewardItemTemplateId));
                switch (q.ObjectiveKind)
                {
                    case QuestObjectiveKind.Kill or QuestObjectiveKind.Talk: Assert.NotNull(GameData.GetNpc(q.ObjectiveTemplateId)); break;
                    case QuestObjectiveKind.Collect: Assert.NotNull(GameData.GetItem(q.ObjectiveTemplateId)); break;
                    case QuestObjectiveKind.Gather: Assert.NotNull(GameData.GetResourceNode(q.ObjectiveTemplateId)); break;
                    case QuestObjectiveKind.Track: Assert.Contains(GameData.GetTriggers(), t => t.SubType == TriggerSubType.Discover && t.Params.GroupId == q.ObjectiveTemplateId); break;
                }
            }
            foreach (var n in GameData.GetNpcs())
            {
                foreach (var l in n.Loot ?? Array.Empty<LootEntry>()) Assert.NotNull(GameData.GetItem(l.TemplateId));
                foreach (var s in n.MerchantStock ?? Array.Empty<MerchantStockEntry>()) Assert.NotNull(GameData.GetItem(s.ItemTemplateId));
            }
            foreach (var p in GameData.GetPoiSpawners())
            {
                Assert.NotNull(GameData.GetNpc(p.TemplateId));
                if (p.Kind == PoiSpawnerKind.GuardedBoss) Assert.NotNull(GameData.GetNpc(p.Params.BossTemplateId));
            }
            foreach (var t in GameData.GetTriggers().Where(t => t.SubType == TriggerSubType.ToggleHazard))
                Assert.Equal(TriggerType.Hazard, GameData.GetTrigger(int.Parse(t.Value!))!.TriggerType);
            foreach (var t in GameData.GetTriggers().Where(t => t.SubType == TriggerSubType.SpawnAmbush))
                Assert.NotNull(GameData.GetNpc(int.Parse(t.Value!)));
            foreach (var r in GameData.GetResourceNodes()) Assert.NotNull(GameData.GetItem(r.YieldItemTemplateId));
            foreach (var i in GameData.GetItems().Where(i => i.EquipSlot != null)) Assert.NotNull(GameData.GetEquipment(i.TemplateId));
        }
        finally
        {
            TestConfig.Reload(); // back to shipped config + live test overlays
            Directory.Delete(tmp, recursive: true);
        }
    }

    [Fact]
    public void CheckedInConfig_IsExactlyWhatBuildProduces()
    {
        var built = BuildReal(out var root);
        var tmp = Path.Combine(Path.GetTempPath(), "webrpg_test_locsync_" + Guid.NewGuid().ToString("N"));
        try
        {
            ConfigBuilder.Write(built, tmp);
            foreach (var f in ConfigFiles)
            {
                var expected = File.ReadAllText(Path.Combine(tmp, f)).Replace("\r\n", "\n");
                var actual = File.ReadAllText(Path.Combine(root, "server", "src", "Data", "config", f)).Replace("\r\n", "\n");
                Assert.True(expected == actual, $"server/src/Data/config/{f} is stale - run: dotnet run --project tools/LocationSync -- build");
            }
        }
        finally
        {
            if (Directory.Exists(tmp)) Directory.Delete(tmp, recursive: true);
        }
    }

    [Fact]
    public void Offset_TrackObjectiveGroupId_IsNotShifted_ButEveryOtherObjectiveIs()
    {
        QuestTemplate Q(QuestObjectiveKind k) => new(5, "q", "d", 7, 4, k, 9, 1, 0, RewardItemTemplateId: 3, ExtraRequiresQuestIds: new[] { 2 });
        var track = IdOffset.Offset(Q(QuestObjectiveKind.Track), 2_000_000);
        var kill = IdOffset.Offset(Q(QuestObjectiveKind.Kill), 2_000_000);

        Assert.Equal(9, track.ObjectiveTemplateId);
        Assert.Equal(2_000_009, kill.ObjectiveTemplateId);
        Assert.Equal(2_000_005, kill.Id);
        Assert.Equal(2_000_007, kill.GiverNpcTemplateId);
        Assert.Equal(2_000_004, kill.RequiresQuestId);
        Assert.Equal(2_000_003, kill.RewardItemTemplateId);
        Assert.Equal(new[] { 2_000_002 }, kill.ExtraRequiresQuestIds);
        // and back (pull direction)
        var trackBack = IdOffset.Offset(track, -2_000_000);
        var killBack = IdOffset.Offset(kill, -2_000_000);
        Assert.Equal((5, 7, 4, 9, 3), (trackBack.Id, trackBack.GiverNpcTemplateId, trackBack.RequiresQuestId, trackBack.ObjectiveTemplateId, trackBack.RewardItemTemplateId));
        Assert.Equal((5, 7, 4, 9, 3), (killBack.Id, killBack.GiverNpcTemplateId, killBack.RequiresQuestId, killBack.ObjectiveTemplateId, killBack.RewardItemTemplateId));
        Assert.Equal(new[] { 2 }, killBack.ExtraRequiresQuestIds);
    }

    [Fact]
    public void Offset_TurnInNpcTemplateId_IsShiftedLikeTheGiver_AndZeroStaysZero()
    {
        QuestTemplate Q(int turnIn) => new(5, "q", "d", 7, 0, QuestObjectiveKind.Kill, 9, 1, 0, TurnInNpcTemplateId: turnIn);
        var shifted = IdOffset.Offset(Q(8), 2_000_000);
        Assert.Equal(2_000_008, shifted.TurnInNpcTemplateId);
        Assert.Equal(8, IdOffset.Offset(shifted, -2_000_000).TurnInNpcTemplateId);
        Assert.Equal(0, IdOffset.Offset(Q(0), 2_000_000).TurnInNpcTemplateId); // 0 = the giver, never a base offset
        Assert.Equal(0, IdOffset.Offset(Q(0), -2_000_000).TurnInNpcTemplateId);
    }

    [Fact]
    public void Validate_TurnInNpc_MustBeAnExistingNonMonsterNpc()
    {
        var ok = ConfigBuilder.Build(new[] { Tiny((n, q) =>
        {
            n.Add(new NpcTemplate(3, "Warden", Params: new NpcParams(Kind: NpcKind.Guard)));
            q[0] = q[0] with { TurnInNpcTemplateId = 3 };
        }) });
        Assert.Empty(ConfigBuilder.Validate(ok));
        Assert.Equal(7_000_003, ok.Quests.Single(x => x.Id == 7_000_001).TurnInNpcTemplateId);
        Assert.Equal(0, ok.Quests.Single(x => x.Id == 7_000_002).TurnInNpcTemplateId);

        var missing = ConfigBuilder.Build(new[] { Tiny((_, q) => q[0] = q[0] with { TurnInNpcTemplateId = 55 }) });
        Assert.Contains(ConfigBuilder.Validate(missing), e => e.Contains("turn-in NPC") && e.Contains("missing"));

        var monster = ConfigBuilder.Build(new[] { Tiny((_, q) => q[0] = q[0] with { TurnInNpcTemplateId = 2 }) });
        Assert.Contains(ConfigBuilder.Validate(monster), e => e.Contains("turn-in NPC") && e.Contains("not a Civilian/Merchant/Guard"));
    }

    [Fact]
    public void Validate_NpcSprite_NeedsAValidSetIdAnExistingSetAndSaneNumbers()
    {
        var sprites = Path.Combine(Path.GetTempPath(), "webrpg_test_sprites_" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path.Combine(sprites, "wolf"));
        File.WriteAllText(Path.Combine(sprites, "wolf", "set.json"), "{}");
        try
        {
            List<string> Check(SpriteParams s) => ConfigBuilder.Validate(ConfigBuilder.Build(new[] { Tiny((n, _) =>
                n.Add(new NpcTemplate(3, "Wolf", Params: new NpcParams(Sprite: s)))) }), null, null, null, sprites);

            Assert.Empty(Check(null)); // no sprite: unchanged behaviour
            Assert.Empty(Check(new SpriteParams("wolf"))); // the set alone: every number neutral
            Assert.Empty(Check(new SpriteParams("wolf", Scale: 0.7, Brightness: 1.15, Contrast: 0.9, Hue: -150)));

            Assert.Contains(Check(new SpriteParams("Wolf!")), e => e.Contains("not a set id"));
            Assert.Contains(Check(new SpriteParams(null, Scale: 2)), e => e.Contains("not a set id"));
            Assert.Contains(Check(new SpriteParams("bear")), e => e.Contains("no set.json"));
            Assert.Contains(Check(new SpriteParams("wolf", Scale: 0)), e => e.Contains("Sprite.Scale"));
            Assert.Contains(Check(new SpriteParams("wolf", Scale: 5)), e => e.Contains("Sprite.Scale"));
            Assert.Contains(Check(new SpriteParams("wolf", Brightness: 0)), e => e.Contains("Sprite.Brightness"));
            Assert.Contains(Check(new SpriteParams("wolf", Contrast: -0.1)), e => e.Contains("Sprite.Contrast"));
            Assert.Contains(Check(new SpriteParams("wolf", Hue: double.NaN)), e => e.Contains("Sprite.Hue"));
        }
        finally { Directory.Delete(sprites, recursive: true); }
    }

    [Fact]
    public void NpcSprite_RoundTripsThroughTheParamsCell_AndNeutralNumbersAreLeftOut()
    {
        // The Sheet's Params cell: only non-default fields are written, a missing number reads back as neutral.
        var write = new JsonSerializerOptions { Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() }, DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingDefault };
        var read = new JsonSerializerOptions { PropertyNameCaseInsensitive = true, Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() } };
        var cub = new NpcParams(Sprite: new SpriteParams("wolf", Scale: 0.7, Brightness: 1.15, Contrast: 0.9));
        var text = JsonSerializer.Serialize(cub, write);
        Assert.DoesNotContain("Hue", text);
        Assert.Equal(cub, JsonSerializer.Deserialize<NpcParams>(text, read));
        var plain = JsonSerializer.Deserialize<NpcParams>("{\"sprite\":{\"set\":\"wolf\"}}", read)!.Sprite!;
        Assert.Equal(new SpriteParams("wolf", 1.0, 1.0, 1.0, 0.0), plain);
        Assert.Null(JsonSerializer.Deserialize<NpcParams>("{}", read)!.Sprite);
    }

    [Fact]
    public void Offset_RewardSkillTemplateId_IsAGlobalSkillId_NeverShifted()
    {
        var q = new QuestTemplate(5, "q", "d", 7, 0, QuestObjectiveKind.Kill, 9, 1, 0, RewardSkillTemplateId: 5);
        var shifted = IdOffset.Offset(q, 2_000_000);
        Assert.Equal(2_000_005, shifted.Id);
        Assert.Equal(5, shifted.RewardSkillTemplateId);
        Assert.Equal(5, IdOffset.Offset(shifted, -2_000_000).RewardSkillTemplateId);
    }

    [Fact]
    public void Validate_RewardSkill_MustBeAnExistingPlayerSkill()
    {
        var root = TestMaps.RepoRoot();
        var config = Path.Combine(root, "server", "src", "Data", "config");
        var all = SkillCastIds(config);
        var player = PlayerSkillCastIds(config);
        List<string> Check(int skillId) => ConfigBuilder.Validate(
            ConfigBuilder.Build(new[] { Tiny((_, q) => q[0] = q[0] with { RewardSkillTemplateId = skillId }) }), all, null, player);

        Assert.Empty(Check(0));  // no skill reward
        Assert.Empty(Check(5));  // Execute: a player skill
        Assert.Empty(Check(6));  // Fireball: grant-only (UnlockLevel -1) player skill is a valid reward
        Assert.Contains(Check(9999), e => e.Contains("reward skill 9999") && e.Contains("not in skill_casts.json"));
        Assert.Contains(Check(20), e => e.Contains("reward skill 20") && e.Contains("not a player skill"));  // auto-attack
        Assert.Contains(Check(101), e => e.Contains("reward skill 101") && e.Contains("not a player skill")); // monster skill
        // and the build carries the (unshifted) id through to the compiled quest
        Assert.Equal(5, ConfigBuilder.Build(new[] { Tiny((_, q) => q[0] = q[0] with { RewardSkillTemplateId = 5 }) }).Quests.Single(x => x.Id == 7_000_001).RewardSkillTemplateId);
    }

    [Fact]
    public void Offset_ObjectiveIds_UseSkillIsGlobal_ItemAndZoneKindsShift_ZeroMeansAny_AndTheKitShifts()
    {
        QuestTemplate Q(QuestObjectiveKind k, int objective, int[]? kit = null) => new(5, "q", "d", 7, 0, k, objective, 1, 0, GrantItemTemplateIds: kit);
        const int O = 2_000_000;

        Assert.Equal(7, IdOffset.Offset(Q(QuestObjectiveKind.UseSkill, 7), O).ObjectiveTemplateId);   // global skill_casts.json id
        Assert.Equal(0, IdOffset.Offset(Q(QuestObjectiveKind.UseSkill, 0), O).ObjectiveTemplateId);
        foreach (var k in new[] { QuestObjectiveKind.Equip, QuestObjectiveKind.Sell, QuestObjectiveKind.Buy, QuestObjectiveKind.Craft, QuestObjectiveKind.EnterZone })
        {
            var shifted = IdOffset.Offset(Q(k, 9), O);
            Assert.Equal(O + 9, shifted.ObjectiveTemplateId);
            Assert.Equal(9, IdOffset.Offset(shifted, -O).ObjectiveTemplateId);   // pull direction
            Assert.Equal(0, IdOffset.Offset(Q(k, 0), O).ObjectiveTemplateId);    // 0 = any, never a base offset
            Assert.Equal(0, IdOffset.Offset(Q(k, 0), -O).ObjectiveTemplateId);
        }

        var withKit = IdOffset.Offset(Q(QuestObjectiveKind.Kill, 9, new[] { 2, 3 }), O);
        Assert.Equal(new[] { O + 2, O + 3 }, withKit.GrantItemTemplateIds);
        Assert.Equal(new[] { 2, 3 }, IdOffset.Offset(withKit, -O).GrantItemTemplateIds);
        Assert.Null(IdOffset.Offset(Q(QuestObjectiveKind.Kill, 9), O).GrantItemTemplateIds);
    }

    [Fact]
    public void Validate_NewObjectiveKinds_NeedTheirTargetsToExist()
    {
        var root = TestMaps.RepoRoot();
        var config = Path.Combine(root, "server", "src", "Data", "config");
        var all = SkillCastIds(config);
        var player = PlayerSkillCastIds(config);
        var zone = new TriggerTemplate(1, "Mill", TriggerType.Trigger, TriggerSubType.ZoneEnter, "tiny", "Mill");
        var point = new TriggerTemplate(2, "Well", TriggerType.Trigger, TriggerSubType.PointEnter, "tiny", "Well", Radius: 100);
        var hazard = new TriggerTemplate(3, "Bog", TriggerType.Hazard, TriggerSubType.DamageOverTime, "tiny", "Bog", Value: "5");
        List<string> Check(QuestObjectiveKind kind, int objectiveId, bool withRecipe = false) => ConfigBuilder.Validate(ConfigBuilder.Build(new[]
        {
            Tiny((_, q) => q[0] = q[0] with { ObjectiveKind = kind, ObjectiveTemplateId = objectiveId }) with
            {
                Items = new() { new ItemTemplate(1, "Blade"), new ItemTemplate(2, "Other") },
                Recipes = withRecipe ? new() { new RecipeTemplate(1, "Forge Blade", 1, 0, 0, 0) } : null,
                Triggers = new() { zone, point, hazard }
            }
        }), all, null, player);

        // Equip / Sell / Buy: an existing item, or 0 = any
        foreach (var kind in new[] { QuestObjectiveKind.Equip, QuestObjectiveKind.Sell, QuestObjectiveKind.Buy })
        {
            Assert.Empty(Check(kind, 1));
            Assert.Empty(Check(kind, 0));
            Assert.Contains(Check(kind, 99), e => e.Contains($"{kind} item") && e.Contains("missing"));
        }

        // Craft: an existing item; once the config has recipes it must be some recipe's result, 0 = any
        Assert.Empty(Check(QuestObjectiveKind.Craft, 1));                        // no recipes in the config yet: no recipe check
        Assert.Empty(Check(QuestObjectiveKind.Craft, 2));
        Assert.Empty(Check(QuestObjectiveKind.Craft, 0, withRecipe: true));
        Assert.Empty(Check(QuestObjectiveKind.Craft, 1, withRecipe: true));
        Assert.Contains(Check(QuestObjectiveKind.Craft, 2, withRecipe: true), e => e.Contains("not the result of any recipe"));
        Assert.Contains(Check(QuestObjectiveKind.Craft, 99), e => e.Contains("Craft item") && e.Contains("missing"));

        // UseSkill: a global skill_casts.json player skill (Execute = 5), 0 = any; never an auto-attack or a monster skill
        Assert.Empty(Check(QuestObjectiveKind.UseSkill, 5));
        Assert.Empty(Check(QuestObjectiveKind.UseSkill, 0));
        Assert.Contains(Check(QuestObjectiveKind.UseSkill, 9999), e => e.Contains("UseSkill skill 9999") && e.Contains("not in skill_casts.json"));
        Assert.Contains(Check(QuestObjectiveKind.UseSkill, 20), e => e.Contains("UseSkill skill 20") && e.Contains("not a player skill"));   // auto-attack
        Assert.Contains(Check(QuestObjectiveKind.UseSkill, 101), e => e.Contains("UseSkill skill 101") && e.Contains("not a player skill")); // monster skill

        // EnterZone: a ZoneEnter or PointEnter row, nothing else (the objective id is a LOCAL trigger id here, offset to 7_00000x by Build)
        Assert.Empty(Check(QuestObjectiveKind.EnterZone, 1));
        Assert.Empty(Check(QuestObjectiveKind.EnterZone, 2));
        Assert.Contains(Check(QuestObjectiveKind.EnterZone, 3), e => e.Contains("EnterZone trigger") && e.Contains("DamageOverTime row, not a ZoneEnter/PointEnter"));
        Assert.Contains(Check(QuestObjectiveKind.EnterZone, 99), e => e.Contains("EnterZone trigger") && e.Contains("missing"));
        Assert.Contains(Check(QuestObjectiveKind.EnterZone, 0), e => e.Contains("EnterZone trigger") && e.Contains("missing"));
    }

    [Fact]
    public void Recipes_PlayerColumns_OffsetStationAndEveryIngredientItem_ZeroStaysZero()
    {
        const int O = 7_000_000;
        var r = new RecipeTemplate(3, "Shield", 5, 0, 0, 0, Ingredients: "1:4, 2:1", StationNpcTemplateId: 1, MinLevel: 3);

        var shifted = IdOffset.Offset(r, O);
        Assert.Equal((O + 3, O + 5, O + 1), (shifted.TemplateId, shifted.ResultItemTemplateId, shifted.StationNpcTemplateId));
        Assert.Equal($"{O + 1}:4,{O + 2}:1", shifted.Ingredients);   // each item id moves, counts do not
        Assert.Equal(3, shifted.MinLevel);
        Assert.Equal("1:4,2:1", IdOffset.Offset(shifted, -O).Ingredients); // pull direction

        var plain = IdOffset.Offset(new RecipeTemplate(1, "Old", 5, 3, 1, 3000), O);   // the Blacksmith's recipe: no player columns
        Assert.Null(plain.Ingredients);
        Assert.Equal(0, plain.StationNpcTemplateId);
    }

    [Fact]
    public void RecipeIngredients_TheOneParser_IsStrict()
    {
        Assert.True(RecipeTemplate.TryParseIngredients("1:4,2:1", out var ok));
        Assert.Equal(new[] { new RecipeTemplate.Ingredient(1, 4), new RecipeTemplate.Ingredient(2, 1) }, ok);
        Assert.True(RecipeTemplate.TryParseIngredients(" 3 : 2 ", out var spaced) && spaced.Single() == new RecipeTemplate.Ingredient(3, 2));
        Assert.True(RecipeTemplate.TryParseIngredients(null, out var none) && none.Count == 0);
        Assert.True(RecipeTemplate.TryParseIngredients("", out _));
        foreach (var bad in new[] { "1", "1:", ":2", "a:2", "1:b", "1:0", "0:1", "1:-2", "1:2,1:3", "1:2,", "1:2:3" })
            Assert.False(RecipeTemplate.TryParseIngredients(bad, out var empty) || empty.Count != 0, bad);
        Assert.Empty(new RecipeTemplate(1, "x", 1, 0, 0, 0, Ingredients: "oops").GetIngredients());
    }

    [Fact]
    public void Validate_PlayerRecipes_NeedTheirIngredientsStationAndResultToExist()
    {
        List<string> Check(RecipeTemplate recipe) => ConfigBuilder.Validate(ConfigBuilder.Build(new[]
        {
            Tiny() with { Items = new() { new ItemTemplate(1, "Log", Stackable: true, MaxStack: 9), new ItemTemplate(2, "Blade") }, Recipes = new() { recipe } }
        }));
        RecipeTemplate R(string? ing = "1:2", int station = 1, int result = 2, int minLevel = 0) => new(1, "Forge Blade", result, 0, 0, 0, ing, station, minLevel);

        Assert.Empty(Check(R()));
        Assert.Empty(Check(R(station: 0)));                                                  // craft anywhere
        Assert.Contains(Check(R(result: 9)), e => e.Contains("result item") && e.Contains("missing"));
        Assert.Contains(Check(R(ing: "1:2,9:1")), e => e.Contains("ingredient item") && e.Contains("missing"));
        Assert.Contains(Check(R(ing: "1x2")), e => e.Contains("Ingredients") && e.Contains("itemId:count"));
        Assert.Contains(Check(R(station: 9)), e => e.Contains("station NPC") && e.Contains("missing"));
        Assert.Contains(Check(R(station: 2)), e => e.Contains("is a Monster"));              // local NPC 2 is the Rat
        Assert.Contains(Check(R(ing: null)), e => e.Contains("station without Ingredients"));
        Assert.Contains(Check(R(ing: null, station: 0, minLevel: 3)), e => e.Contains("MinLevel without Ingredients"));
        Assert.Contains(Check(R(minLevel: -1)), e => e.Contains("negative MinLevel"));
        Assert.Empty(Check(new RecipeTemplate(1, "Old", 2, 3, 1, 3000)));                    // the Blacksmith's ore/coal recipe is untouched by all of this
    }

    [Fact]
    public void Validate_QuestKit_EveryListedItemMustExist()
    {
        List<string> Check(int[]? kit) => ConfigBuilder.Validate(ConfigBuilder.Build(new[]
        {
            Tiny((_, q) => q[0] = q[0] with { GrantItemTemplateIds = kit }) with { Items = new() { new ItemTemplate(1, "Blade"), new ItemTemplate(2, "Vest") } }
        }));

        Assert.Empty(Check(null));
        Assert.Empty(Check(new[] { 1, 2 }));
        Assert.Contains(Check(new[] { 1, 55 }), e => e.Contains("kit item") && e.Contains("missing"));
        // the build carries the shifted list into the compiled quest
        var built = ConfigBuilder.Build(new[] { Tiny((_, q) => q[0] = q[0] with { GrantItemTemplateIds = new[] { 1, 2 } }) with { Items = new() { new ItemTemplate(1, "Blade"), new ItemTemplate(2, "Vest") } } });
        Assert.Equal(new[] { 7_000_001, 7_000_002 }, built.Quests.Single(x => x.Id == 7_000_001).GrantItemTemplateIds);
    }

    [Fact]
    public void Validate_ItemParams_MustDescribeAUsableStackableNonEquipmentItem()
    {
        List<string> Check(ItemTemplate item, bool withEquipmentRow = false)
        {
            var data = Tiny() with { Items = new() { item } };
            if (withEquipmentRow) data = data with { Equipment = new() { new EquipmentTemplate(item.TemplateId, new Stats()) } };
            return ConfigBuilder.Validate(ConfigBuilder.Build(new[] { data }));
        }
        ItemTemplate Potion(ItemParams p) => new(1, "Brew", Stackable: true, MaxStack: 9, Params: p);

        Assert.Empty(Check(Potion(new ItemParams(HealHp: 50, CooldownMs: 15000, CooldownGroup: "potion"))));
        Assert.Empty(Check(Potion(new ItemParams(HealPct: 0.25))));                    // no cooldown needs no group
        Assert.Empty(Check(new ItemTemplate(1, "Plain", Stackable: true, MaxStack: 9))); // no Params = not usable, fine

        Assert.Contains(Check(Potion(new ItemParams(HealHp: -1))), e => e.Contains("negative heal"));
        Assert.Contains(Check(Potion(new ItemParams(HealPct: -0.1))), e => e.Contains("negative heal"));
        Assert.Contains(Check(Potion(new ItemParams(HealPct: 25))), e => e.Contains("above 1"));
        Assert.Contains(Check(Potion(new ItemParams(HealHp: 5, CooldownMs: -1))), e => e.Contains("negative CooldownMs"));
        Assert.Contains(Check(Potion(new ItemParams(HealHp: 5, CooldownMs: 5000))), e => e.Contains("without a CooldownGroup"));
        Assert.Contains(Check(Potion(new ItemParams(HealHp: 5, CooldownMs: 5000, CooldownGroup: " "))), e => e.Contains("without a CooldownGroup"));
        Assert.Contains(Check(new ItemTemplate(1, "Single", Params: new ItemParams(HealHp: 5))), e => e.Contains("non-stackable"));
        Assert.Contains(Check(new ItemTemplate(1, "Helm", Stackable: true, MaxStack: 9, EquipSlot: global::EquipSlot.Weapon, Params: new ItemParams(HealHp: 5)), withEquipmentRow: true),
            e => e.Contains("equippable"));
    }

    [Fact]
    public void Build_KeepsItemParams_AndTheShippedPotionAndAppleAreUsable()
    {
        var built = ConfigBuilder.Build(new[] { Tiny() with { Items = new() { new ItemTemplate(1, "Brew", Stackable: true, MaxStack: 9, Params: new ItemParams(HealHp: 5, CooldownMs: 1000, CooldownGroup: "g")) } } });
        Assert.Equal(new ItemParams(HealHp: 5, CooldownMs: 1000, CooldownGroup: "g"), built.Items.Single().Params);

        var shipped = TestConfig.ReadList<ItemTemplate>(Path.Combine(TestMaps.RepoRoot(), "server", "src", "Data", "config"), "items.json");
        Assert.Equal(new ItemParams(HealHp: 50, CooldownMs: 15000, CooldownGroup: "potion"), shipped.Single(i => i.Name == "Health Potion").Params);
        Assert.Equal(new ItemParams(HealHp: 15, CooldownMs: 5000, CooldownGroup: "food"), shipped.Single(i => i.Name == "Orchard Apple").Params);
    }

    [Fact]
    public void Validate_NoneQuest_NeedsNoObjectiveAndADifferentFinisher()
    {
        QuestTemplate None(int objectiveId = 0, int count = 0, int turnIn = 3) =>
            new(1, "relay", "d", 1, 0, QuestObjectiveKind.None, objectiveId, count, 0, TurnInNpcTemplateId: turnIn);
        List<string> Check(QuestTemplate q) => ConfigBuilder.Validate(ConfigBuilder.Build(new[] { Tiny((n, qs) =>
        {
            n.Add(new NpcTemplate(3, "Warden", Params: new NpcParams(Kind: NpcKind.Civilian)));
            qs[0] = q;
        }) }));

        Assert.Empty(Check(None())); // the good shape: no objective, finishes at another NPC

        Assert.Contains(Check(None(count: 1)), e => e.Contains("None quest") && e.Contains("ObjectiveCount must be 0"));
        Assert.Contains(Check(None(objectiveId: 2)), e => e.Contains("None quest") && e.Contains("ObjectiveTemplateId must be 0"));
        Assert.Contains(Check(None(turnIn: 0)), e => e.Contains("None quest") && e.Contains("needs a TurnInNpcTemplateId"));
        Assert.Contains(Check(None(turnIn: 1)), e => e.Contains("None quest") && e.Contains("different NPC than its giver"));

        // every other kind still needs a positive count
        Assert.Contains(ConfigBuilder.Validate(ConfigBuilder.Build(new[] { Tiny((_, q) => q[0] = q[0] with { ObjectiveCount = 0 }) })), e => e.Contains("ObjectiveCount"));
    }

    [Fact]
    public void Validate_AutoQuest_HasNoGiverAndNeedsATurnInNpcAndRealReferences()
    {
        QuestTemplate Auto(int giver = 0, int turnIn = 3, QuestAutoOffer? offer = null) =>
            new(1, "report", "d", giver, 0, QuestObjectiveKind.None, 0, 0, 0, MinLevel: 2, TurnInNpcTemplateId: turnIn, AutoOffer: offer ?? new QuestAutoOffer(MinKills: 10, MinMinutes: 3));
        List<string> Check(QuestTemplate q) => ConfigBuilder.Validate(ConfigBuilder.Build(new[] { Tiny((n, qs) =>
        {
            n.Add(new NpcTemplate(3, "Warden", Params: new NpcParams(Kind: NpcKind.Civilian)));
            qs[0] = q;
        }) }));

        Assert.Empty(Check(Auto())); // the good shape: no giver, a turn-in NPC

        Assert.Contains(Check(Auto(giver: 1)), e => e.Contains("auto quest has no giver"));
        Assert.Contains(Check(Auto(turnIn: 0)), e => e.Contains("auto quest needs a TurnInNpcTemplateId"));
        Assert.Contains(Check(Auto(offer: new QuestAutoOffer(NotAfterQuestId: 77))), e => e.Contains("NotAfterQuestId") && e.Contains("missing"));
        Assert.Contains(Check(Auto(offer: new QuestAutoOffer(MinKills: -1))), e => e.Contains("cannot be negative"));
        Assert.Empty(Check(Auto(offer: new QuestAutoOffer(NotAfterQuestId: 2)))); // a quest of the same file is a fine reference

        // an ordinary quest still needs its giver
        Assert.Contains(Check(Auto() with { AutoOffer = null }), e => e.Contains("giver 0 missing"));
    }

    [Fact]
    public void Validate_Harmless_IsForAMonsterThatStandsStill()
    {
        List<string> Check(NpcParams p) => ConfigBuilder.Validate(ConfigBuilder.Build(new[] { Tiny((n, _) => n.Add(new NpcTemplate(9, "Nettle", Params: p))) }));

        Assert.Empty(Check(new NpcParams(Harmless: true)));
        Assert.Contains(Check(new NpcParams(Harmless: true, Wander: new WanderParams(100, 0, 0))), e => e.Contains("Harmless"));
        Assert.Contains(Check(new NpcParams(Harmless: true, Aggro: new AggroParams(100))), e => e.Contains("Harmless"));
        Assert.Contains(Check(new NpcParams(Harmless: true, Kind: NpcKind.Civilian)), e => e.Contains("Harmless"));
    }

    [Fact]
    public void Offset_AutoQuest_KeepsItsZeroGiver_ShiftsTheNotAfterQuest_AndRoundTripsThroughTheSheetOffset()
    {
        var auto = new QuestTemplate(5, "report", "d", 0, 0, QuestObjectiveKind.None, 0, 0, 0, TurnInNpcTemplateId: 8, AutoOffer: new QuestAutoOffer(MinKills: 10, MinMinutes: 3, NotAfterQuestId: 31));

        var shifted = IdOffset.Offset(auto, 2_000_000);

        Assert.Equal(0, shifted.GiverNpcTemplateId);                                  // no giver stays no giver
        Assert.Equal(2_000_008, shifted.TurnInNpcTemplateId);
        Assert.Equal(new QuestAutoOffer(10, 3, 2_000_031), shifted.AutoOffer);        // the quest reference is a row id like any other
        Assert.Equal(auto, IdOffset.Offset(shifted, -2_000_000));                     // pull gives back the local file
        Assert.Equal(0, IdOffset.Offset(auto with { AutoOffer = new QuestAutoOffer(MinKills: 1) }, 2_000_000).AutoOffer!.NotAfterQuestId); // 0 = none stays 0
        Assert.Equal(2_000_007, IdOffset.Offset(auto with { GiverNpcTemplateId = 7 }, 2_000_000).GiverNpcTemplateId); // an ordinary giver shifts as always
    }

    [Fact]
    public void Build_KeepsTheAutoQuestHarmlessAndStopsAutoBattleFlags_AndWritesNothingExtraWhileTheyAreOff()
    {
        var plain = ConfigBuilder.Build(new[] { Tiny() with { Items = new() { new ItemTemplate(2, "Leaf") } } });
        var flaggedData = Tiny((n, q) =>
        {
            n.Add(new NpcTemplate(9, "Nettle", Params: new NpcParams(Harmless: true)));
            q[0] = q[0] with { AutoOffer = new QuestAutoOffer(MinKills: 10) };
        });
        var flagged = ConfigBuilder.Build(new[] { flaggedData with { Items = new() { new ItemTemplate(1, "Stick", StopsAutoBattle: true) } } });

        Assert.True(flagged.Npcs.Single(n => n.Name == "Nettle").Params.Harmless);
        Assert.Equal(10, flagged.Quests.First().AutoOffer!.MinKills);
        Assert.True(flagged.Items.Single().StopsAutoBattle);

        // The generated config files stay byte-identical for every row that does not use the new fields: none of them is written while it has its default.
        string Json<T>(IEnumerable<T> rows) => System.Text.Json.JsonSerializer.Serialize(rows, ConfigBuilder.ConfigJson);
        var unused = Json(plain.Quests) + Json(plain.Npcs) + Json(plain.Items);
        Assert.DoesNotContain("AutoOffer", unused);
        Assert.DoesNotContain("Harmless", unused);
        Assert.DoesNotContain("StopsAutoBattle", unused);
        Assert.Contains("StopsAutoBattle", Json(flagged.Items));
        Assert.Contains("Harmless", Json(flagged.Npcs));
        Assert.Contains("AutoOffer", Json(flagged.Quests));
    }

    [Fact]
    public void Offset_NoneQuest_KeepsItsZeroObjectiveIdAndShiftsTheFinisher()
    {
        var none = new QuestTemplate(5, "relay", "d", 7, 0, QuestObjectiveKind.None, 0, 0, 0, TurnInNpcTemplateId: 8);
        var shifted = IdOffset.Offset(none, 2_000_000);
        Assert.Equal(0, shifted.ObjectiveTemplateId); // not a row id: stays 0 in both directions
        Assert.Equal(2_000_008, shifted.TurnInNpcTemplateId);
        Assert.Equal(0, IdOffset.Offset(shifted, -2_000_000).ObjectiveTemplateId);
    }

    [Fact]
    public void QuestObjectiveKind_None_IsAppendedLast_ExistingNumbersUnchanged_AndParsesByName()
    {
        Assert.Equal(0, (int)QuestObjectiveKind.Kill);
        Assert.Equal(4, (int)QuestObjectiveKind.Track);
        Assert.Equal(5, (int)QuestObjectiveKind.None);
        Assert.Equal(QuestObjectiveKind.None, Enum.Parse<QuestObjectiveKind>("None")); // what the Sheet cell / GameDataSync / TableSchemas.Quests.FromRow do
    }

    [Fact]
    public void Offset_TriggerValue_IsShiftedOnlyForSpawnAmbushAndToggleHazard()
    {
        TriggerTemplate T(TriggerSubType sub, string? value) => new(4, "t", TriggerType.Hazard, sub, "m", "z", 0, value);
        Assert.Equal("2000034", IdOffset.Offset(T(TriggerSubType.SpawnAmbush, "34"), 2_000_000).Value);
        Assert.Equal("2000005", IdOffset.Offset(T(TriggerSubType.ToggleHazard, "5"), 2_000_000).Value);
        Assert.Equal("34", IdOffset.Offset(T(TriggerSubType.SpawnAmbush, "2000034"), -2_000_000).Value);
        Assert.Equal("0.7", IdOffset.Offset(T(TriggerSubType.SlowMovement, "0.7"), 2_000_000).Value);
        Assert.Equal("8", IdOffset.Offset(T(TriggerSubType.WindZone, "8"), 2_000_000).Value);
        Assert.Equal("some lore", IdOffset.Offset(T(TriggerSubType.ShowLore, "some lore"), 2_000_000).Value);
        Assert.Null(IdOffset.Offset(T(TriggerSubType.SpawnAmbush, null), 2_000_000).Value);
        Assert.Equal(2_000_004, IdOffset.Offset(T(TriggerSubType.WindZone, "8"), 2_000_000).TemplateId);
    }

    [Theory]
    [InlineData("https://lh3.googleusercontent.com/d/abc-DEF_1", "/art-cache/abc-DEF_1.png")]
    [InlineData("https://lh3.googleusercontent.com/d/abc-DEF_1=w200", "/art-cache/abc-DEF_1.png")]
    [InlineData("/art-cache/x.png", "/art-cache/x.png")]
    [InlineData("", null)]
    [InlineData(null, null)]
    [InlineData("https://example.com/pic.png", null)]
    public void ArtCachePath_MatchesGameDataSyncsLinkRewrite(string? link, string? expected) =>
        Assert.Equal(expected, ConfigBuilder.ArtCachePath(link));

    private static LocationData Tiny(Action<List<NpcTemplate>, List<QuestTemplate>>? tweak = null)
    {
        var npcs = new List<NpcTemplate>
        {
            new(1, "Giver", Params: new NpcParams(Kind: NpcKind.Civilian)),
            new(2, "Rat", Params: new NpcParams(Kind: NpcKind.Monster)),
        };
        var quests = new List<QuestTemplate>
        {
            new(1, "a", "d", 1, 0, QuestObjectiveKind.Kill, 2, 3, 0),
            new(2, "b", "d", 1, 1, QuestObjectiveKind.Kill, 2, 3, 0),
        };
        tweak?.Invoke(npcs, quests);
        return new LocationData(7, "tiny", "Tiny", Npcs: npcs, Quests: quests);
    }

    [Fact]
    public void Build_OffsetsEveryIdByLocationId_AndEmbedsLootAndShopRows()
    {
        var data = Tiny() with
        {
            Items = new() { new ItemTemplate(1, "Tail", Stackable: true, MaxStack: 9) },
            NpcLoot = new() { new NpcLootRow(2, 1, 0.5, 1, 2) },
        };
        var cfg = ConfigBuilder.Build(new[] { data });
        Assert.Empty(ConfigBuilder.Validate(cfg));
        var rat = cfg.Npcs.Single(n => n.Name == "Rat");
        Assert.Equal(7_000_002, rat.TemplateId);
        Assert.Equal("tiny", rat.LocationMapId);
        Assert.Equal(new[] { new LootEntry(7_000_001, 0.5, 1, 2) }, rat.Loot);
        Assert.Equal(7_000_001, cfg.Quests.Single(q => q.Id == 7_000_002).RequiresQuestId);
        Assert.Equal(7_000_002, cfg.Quests.Single(q => q.Id == 7_000_001).ObjectiveTemplateId);
    }

    [Fact]
    public void Build_RejectsUnassignedLocationId_AndOrphanLootRows()
    {
        Assert.Throws<InvalidDataException>(() => ConfigBuilder.Build(new[] { Tiny() with { LocationId = 0 } }));
        var orphan = Tiny() with { NpcLoot = new() { new NpcLootRow(99, 1, 1) } };
        Assert.Throws<InvalidDataException>(() => ConfigBuilder.Build(new[] { orphan }));
    }

    [Fact]
    public void Validate_FlagsDanglingReferences_Cycles_AndDuplicates()
    {
        var dangling = ConfigBuilder.Build(new[] { Tiny((_, q) => q[0] = q[0] with { ObjectiveTemplateId = 55, RequiresQuestId = 66 }) });
        var errs = ConfigBuilder.Validate(dangling);
        Assert.Contains(errs, e => e.Contains("kill target"));
        Assert.Contains(errs, e => e.Contains("prerequisite"));

        var cycle = ConfigBuilder.Build(new[] { Tiny((_, q) => q[0] = q[0] with { RequiresQuestId = 2 }) });
        Assert.Contains(ConfigBuilder.Validate(cycle), e => e.Contains("cycle"));

        var dup = ConfigBuilder.Build(new[] { Tiny((_, q) => q.Add(q[0])) });
        Assert.Contains(ConfigBuilder.Validate(dup), e => e.Contains("duplicate id"));
    }
}
