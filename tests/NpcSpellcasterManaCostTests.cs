using System.Threading.Tasks;
using Xunit;

/// <summary>
/// BUGS.md ("An NPC assigned a mana-costing skill can never actually cast it — NPCs never get MaxMp above 0"):
/// <see cref="NpcParams.SkillTemplateId"/> can point at ANY <see cref="SkillCastTemplate"/> row — nothing
/// restricts it to the six <c>ManaCost:0</c> "Monster"-class rows <c>npcs.json</c> happens to use today (see
/// <see cref="NpcSkillTests"/>'s own roster) — but <see cref="ActorBase.Mana"/> is default-constructed
/// (<c>Mp=0, MaxMp=0</c>) for every NPC and never touched afterward (<see cref="NpcController.CreateNpc"/>
/// doesn't set it, and <see cref="ManaRegenController.Sweep"/> only ever iterates
/// <see cref="EntityRegistry.Players"/>, never <see cref="EntityRegistry.Npcs"/>). <see cref="SkillsController.BeginCast"/>'s
/// mana gate (<c>caster.Mana.Mp &lt; ct.ManaCost</c>) applies uniformly to every caster, player or NPC — so an
/// NPC assigned any skill with <c>ManaCost &gt; 0</c> (e.g. reusing one of the game's own real mage skills,
/// <c>fireball</c>/<c>frost_nova</c>/<c>arcane_missiles</c>/<c>arcane_barrier</c>/<c>blink</c>, TemplateIds 6-10 —
/// an entirely natural thing to reuse for a "spellcaster" monster, given the catalog already exists) can never
/// pass that gate, ever: 0 &lt; any positive ManaCost is always true, and nothing ever raises the NPC's MaxMp
/// above 0 to let it accumulate any. <see cref="AttackBehavior.AttemptSkill"/> retries every
/// <c>SkillAttemptIntervalMs</c> (250ms) for the whole fight, so the practical symptom is a monster that
/// silently never uses its own assigned special ability — no <see cref="CastStarted"/> ever fires for it, just
/// a <see cref="CastInterrupted"/> reason <c>"no_mana"</c> every attempt, forever — while its plain auto-attack
/// (ManaCost 0) keeps working normally, so nothing about the fight looks obviously broken from a player's side
/// beyond "this boss/monster never does its special thing."
///
/// Fully latent in shipped content today: every one of <c>npcs.json</c>'s real <see cref="NpcParams.SkillTemplateId"/>
/// values is either 0 or one of the six Monster-class rows (101-106), all authored <c>ManaCost: 0</c> — confirmed
/// via a full-file grep. This is a landmine for the first NPC ever assigned a mana-costing skill, not an
/// active failure in live content, the same shape as several other of this session's already-filed
/// currently-latent findings (BuffZone's routing gap, RemoveBuff's non-unique-stacking gap, InventoryController's
/// missing MaxStack enforcement).
/// </summary>
public class NpcSpellcasterManaCostTests
{
    private const int KeltirTemplateId = 1; // CanWander:false, won't move/perturb the repro
    private const int FireballTemplateId = 6; // real player skill, ManaCost:20 — stands in for "any NPC assigned a mana-costing skill"

    [Fact(Skip = "BUG: NPCs never get MaxMp above 0 (ManaRegenController only sweeps Players, NpcController.CreateNpc never sets it), so SkillsController.BeginCast's mana gate rejects any ManaCost>0 skill for every NPC caster, permanently. See BUGS.md.")]
    public async Task NpcCaster_AssignedAManaCostingSkill_CanNeverCastIt_EvenThoughItsPlainAutoAttackStillWorks()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);

        var keltir = bundle.Npcs.Spawn(GameData.GetNpc(KeltirTemplateId), new Position(player.Position.X, player.Position.Y - 10, 0));
        Assert.Equal(0, keltir.Mana.MaxMp); // confirms the precondition: this NPC has no mana pool at all

        CastStarted started = null;
        CastInterrupted interrupted = null;
        bundle.Events.Subscribe<CastStarted>(e => started = e);
        bundle.Events.Subscribe<CastInterrupted>(e => interrupted = e);

        bundle.SkillCtl.StartCast(keltir, FireballTemplateId, player.Id, null);

        // Expected (if NPCs could ever cast a mana-costing skill): the cast should begin like any other
        // in-range, off-cooldown skill (fireball is a plain SingleTarget skillshot with Range:0 gating on
        // approach-then-cast, no special caster requirements otherwise).
        Assert.NotNull(started);
        Assert.Null(interrupted);
    }
}
