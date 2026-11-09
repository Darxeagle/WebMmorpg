using System.Text.Json;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Self-directed bug hunt: <see cref="SkillshotController"/> (untouched by the concurrent regular-attack/
/// skill-cast refactor elsewhere in this working tree — not modified in this session's <c>git status</c>)
/// combines two independent features that were each clearly tested alone but never together: a PIERCING
/// shot (<see cref="SkillCastParams.DestroysOnHit"/>:false — the shot survives its first hit and keeps
/// traveling/can hit more targets) and a SPLASH shot (<see cref="SkillCastParams.Radius"/>&gt;0, resolved
/// by <see cref="SkillsController.ResolveImpact"/> — every direct hit also fans out to nearby enemies).
/// Every skill authored in <c>server/src/Data/config/skill_casts.json</c> today has <c>DestroysOnHit:true</c>
/// (confirmed via a full-file grep — 18/18 rows), so this specific combination is currently unreachable
/// through real content and this suite has no coverage of it either way. Uses the same synthetic
/// temp-config-dir overlay technique <see cref="SkillCastTests"/> already established (e.g.
/// <c>HomingSkillshot_StillLandsOnATarget_ThatMovesOffTheOriginalFlightLineAfterLaunch</c>) to author a
/// <c>DestroysOnHit:false</c> variant of the real <c>fireball</c> skill (which already carries a real
/// <c>Radius:70</c> splash) rather than needing an entirely synthetic skill definition.
/// </summary>
[Collection("MapData tests")] // calls the process-wide GameData.Load itself: must not overlap another class's TestServices.Build()
public class SkillshotSplashDoubleHitTests
{
    private const string KnownBug = "BUGS.md: 'A piercing (DestroysOnHit:false) splash skillshot double-hits...' — remove Skip once SkillsController.ResolveImpact/SkillshotController dedupe splash hits against the shot's own AlreadyHitIds.";

    private const int Fireball = 6;

    private static readonly NpcTemplate Dummy = new(
        TemplateId: 901, Name: "SkillTestDummy",
        Stats: new Stats { Health = 1000, AttackDamage = 1 });

    /// <summary>
    /// <see cref="SkillshotController.Step"/>'s non-<see cref="SkillCastParams.DestroysOnHit"/> branch calls
    /// <c>OnImpact</c> once per candidate found in the SAME step's direct-hitbox scan
    /// (<c>foreach (var candidate in found) s.OnImpact(s.Pos, candidate)</c>) — and each of those calls
    /// independently routes through <see cref="SkillsController.ResolveImpact"/>, which (since fireball
    /// authors <c>Radius:70</c>) ALSO splash-scans and re-hits every other enemy within that radius, deduped
    /// only against the single primary passed into THAT ONE call
    /// (<c>var hitIds = primaryOrNull != null ? new HashSet&lt;int&gt; { primaryOrNull.Id } : ...</c>) — never
    /// against <see cref="SkillshotController"/>'s own shot-lifetime <c>AlreadyHitIds</c> set, and never
    /// against any other candidate's splash from the same step. Two targets standing within both the shot's
    /// own hitbox radius of each other (so both land in the same step's <c>found</c> list) and each other's
    /// splash radius therefore each get hit TWICE — once as the direct primary of their own
    /// <c>ResolveImpact</c> call, once again as the other's splash victim — instead of once each.
    /// </summary>
    [Fact(Skip = KnownBug)]
    public async Task PiercingSplashSkillshot_TwoTargetsHitInTheSameStep_EachTakesDamageTwice_InsteadOfOnce()
    {
        var realConfigDir = System.IO.Path.Combine(System.AppContext.BaseDirectory, "Data", "config");
        var tempConfigDir = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "webrpg_test_piercing_splash_" + System.Guid.NewGuid().ToString("N"));
        System.IO.Directory.CreateDirectory(tempConfigDir);
        try
        {
            foreach (var file in System.IO.Directory.EnumerateFiles(realConfigDir, "*.json"))
                System.IO.File.Copy(file, System.IO.Path.Combine(tempConfigDir, System.IO.Path.GetFileName(file)), overwrite: true);

            var jsonOptions = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
            var castsPath = System.IO.Path.Combine(tempConfigDir, "skill_casts.json");
            var casts = JsonSerializer.Deserialize<System.Collections.Generic.List<SkillCastTemplate>>(System.IO.File.ReadAllText(castsPath), jsonOptions);
            // Only flip DestroysOnHit — fireball's own Radius:70 splash and everything else stays authored/real.
            var augmented = casts.ConvertAll(t =>
                t.SkillId == "fireball" ? t with { Params = t.Params with { DestroysOnHit = false } } : t);
            System.IO.File.WriteAllText(castsPath, JsonSerializer.Serialize(augmented, new JsonSerializerOptions { WriteIndented = true }));

            using var bundle = TestServices.Build(); // loads the real config dir first...
            GameData.Load(tempConfigDir); // ...then overlays it with the DestroysOnHit:false-augmented copy

            await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
            // Both dummies well within SkillConfig.SkillshotHitboxRadius (30) of each other AND of the
            // shot's own straight-line path from the caster toward the primary target — so both land in the
            // very first Step() that reaches this area's `found` list — and well within fireball's own
            // Radius:70 splash of each other.
            var dummyA = bundle.Npcs.Spawn(Dummy, new Position(400, 500, 0));
            var dummyB = bundle.Npcs.Spawn(Dummy, new Position(410, 500, 0)); // 10 units from A

            await bundle.Skills.HandleCastStartAsync(1, Fireball, dummyA.Id, null);
            bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1200, 33)); // past CastTimeMs — shot launches
            bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(600, 33)); // comfortably past the ~500ms flight to (400,500) at 400/sec

            // 40 + 80*AP/100, AP=50 (baseline) -> 80 for ONE hit. Both dummies should take exactly one hit's
            // worth of damage — A as the shot's direct primary, B purely via A's splash (B is 10 units from
            // A, inside fireball's Radius:70, but never itself the shot's own direct-hitbox primary target).
            Assert.Equal(1000 - 80, dummyA.Health.Hp);
            Assert.Equal(1000 - 80, dummyB.Health.Hp);
        }
        finally
        {
            GameData.Load(realConfigDir);
            System.IO.Directory.Delete(tempConfigDir, recursive: true);
        }
    }
}
