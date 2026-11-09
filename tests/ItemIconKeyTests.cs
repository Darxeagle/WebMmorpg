using System;
using System.IO;
using System.Linq;
using Xunit;

/// <summary>The item icon key (<see cref="ItemTemplate.IconKey"/>): an authored Icon wins, a blank one falls back to the snake_case of the name; the shipped Hearthfield items all carry an explicit snake_case id.</summary>
public class ItemIconKeyTests
{
    [Theory]
    [InlineData("Health Potion", "health_potion")]
    [InlineData("Field Hand's Pitchfork", "field_hands_pitchfork")]
    [InlineData("Warden\u2019s Draught", "wardens_draught")]
    [InlineData("  Coven-Thorn Blade ", "coven_thorn_blade")]
    [InlineData("Rat  Tail #2", "rat_tail_2")]
    public void DefaultIconKey_IsSnakeCaseOfTheName(string name, string expected) => Assert.Equal(expected, ItemTemplate.DefaultIconKey(name));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("  ")]
    [InlineData("'!?")]
    public void DefaultIconKey_BlankName_IsNull(string name) => Assert.Null(ItemTemplate.DefaultIconKey(name));

    /// <summary>The derived id must always be a valid icon id: the same pattern as ICON_ID in clientJS/src/logic/itemIcons.js and the check in tools/LocationSync/ConfigBuilder.cs.</summary>
    [Theory]
    [InlineData("Health Potion")]
    [InlineData("Field Hand's Pitchfork")]
    [InlineData("Warden’s Draught")]
    [InlineData("Café Über-Blade ⚔")]
    [InlineData("  Rat  Tail #2 ")]
    [InlineData("100% Pure_Iron (Ore)")]
    public void DefaultIconKey_AlwaysMatchesTheClientIconIdPattern(string name) => Assert.Matches("^[a-z0-9_]+$", ItemTemplate.DefaultIconKey(name));

    [Fact]
    public void IconKey_ExplicitIconWins_BlankFallsBackToTheName()
    {
        Assert.Equal("potion_red", new ItemTemplate(1, "Health Potion", Icon: "potion_red").IconKey);
        Assert.Equal("health_potion", new ItemTemplate(1, "Health Potion").IconKey);
        Assert.Equal("health_potion", new ItemTemplate(1, "Health Potion", Icon: " ").IconKey);
    }

    [Fact]
    public void ShippedItems_AllCarryAnIconWithAPictureInSharedIcons()
    {
        var dir = RepoDir("shared", "icons", "items");
        foreach (var item in HearthData.Items)
        {
            Assert.False(string.IsNullOrWhiteSpace(item.Icon), $"{item.TemplateId} '{item.Name}' has no Icon (LocationSync build fills <local id>_<name>)");
            Assert.Matches("^[a-z0-9_]+$", item.Icon);
            Assert.True(File.Exists(Path.Combine(dir, item.Icon + ".png")), $"{item.TemplateId} '{item.Name}': no shared/icons/items/{item.Icon}.png");
        }
    }

    static string RepoDir(params string[] parts)
    {
        var d = new DirectoryInfo(AppContext.BaseDirectory);
        while (d != null && !Directory.Exists(Path.Combine(d.FullName, "shared", "icons"))) d = d.Parent;
        return Path.Combine(new[] { d?.FullName ?? throw new DirectoryNotFoundException("repo root not found above " + AppContext.BaseDirectory) }.Concat(parts).ToArray());
    }
}
