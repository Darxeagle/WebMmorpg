using System.Text.Json;
using Xunit;

/// <summary>The spawn packet carries <see cref="NpcParams.Sprite"/> (set id + scale/brightness/contrast/hue) for an NPC that has one, and nothing for one that has not.</summary>
public class NpcSpritePacketTests
{
    private static JsonElement SpawnPayload(NpcTemplate template)
    {
        var bundle = TestServices.Build();
        var npc = bundle.Npcs.Spawn(template, PlayerController.DefaultSpawnPos);
        return JsonDocument.Parse(JsonSerializer.Serialize(PacketFactory.BuildSpawnPacket(npc))).RootElement.GetProperty("payload");
    }

    [Fact]
    public void NpcSpawn_CarriesTheSpriteSetAndItsLookNumbers()
    {
        var payload = SpawnPayload(new NpcTemplate(TemplateId: 9801, Name: "TestCub", Stats: new Stats { Health = 10 },
            Params: new NpcParams(Sprite: new SpriteParams("wolf", Scale: 0.7, Brightness: 1.15, Contrast: 0.9, Hue: 20))));
        var sprite = payload.GetProperty("sprite");
        Assert.Equal("wolf", sprite.GetProperty("set").GetString());
        Assert.Equal(0.7, sprite.GetProperty("scale").GetDouble());
        Assert.Equal(1.15, sprite.GetProperty("brightness").GetDouble());
        Assert.Equal(0.9, sprite.GetProperty("contrast").GetDouble());
        Assert.Equal(20, sprite.GetProperty("hue").GetDouble());
    }

    [Fact]
    public void NpcSpawn_WithTheSetAlone_SendsNeutralNumbers()
    {
        var sprite = SpawnPayload(new NpcTemplate(TemplateId: 9802, Name: "TestWolf", Stats: new Stats { Health = 10 },
            Params: new NpcParams(Sprite: new SpriteParams("wolf")))).GetProperty("sprite");
        Assert.Equal((1.0, 1.0, 1.0, 0.0), (sprite.GetProperty("scale").GetDouble(), sprite.GetProperty("brightness").GetDouble(), sprite.GetProperty("contrast").GetDouble(), sprite.GetProperty("hue").GetDouble()));
    }

    [Fact]
    public void NpcSpawn_WithoutASpriteOrWithABlankSet_HasNoSpriteKey()
    {
        Assert.False(SpawnPayload(new NpcTemplate(TemplateId: 9803, Name: "TestRat", Stats: new Stats { Health = 10 })).TryGetProperty("sprite", out _));
        Assert.False(SpawnPayload(new NpcTemplate(TemplateId: 9804, Name: "TestBlank", Stats: new Stats { Health = 10 },
            Params: new NpcParams(Sprite: new SpriteParams(" ")))).TryGetProperty("sprite", out _));
    }

    [Fact]
    public void TheShippedWolves_AllDrawFromOneSetWithDifferentLooks()
    {
        var wolves = new[] { "Wolf Cub", "Greywood Wolf", "Blighted Wolf" };
        var looks = new System.Collections.Generic.List<SpriteParams>();
        foreach (var name in wolves)
        {
            var sprite = HearthData.Npc(name).Params.Sprite;
            Assert.NotNull(sprite);
            Assert.Equal("wolf", sprite.Set);
            looks.Add(sprite);
        }
        Assert.Equal(3, looks.Distinct().Count()); // one source, three different sprites
        Assert.True(looks[0].Scale < looks[1].Scale && looks[1].Scale < looks[2].Scale);
    }
}
