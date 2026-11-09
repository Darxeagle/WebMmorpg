/// <summary>
/// Everything about a <see cref="SkillCastTemplate"/> beyond its identity/economy columns (Id/Name/Class/
/// ManaCost/CastTimeMs/CooldownMs/Range) — targeting flags, projectile numbers, and <see cref="CastShape"/>
/// plus the movement-shape numbers (<see cref="MeleeStandoff"/>/<see cref="DashSpeed"/>) a handful of
/// shapes need — see <see cref="SkillsController.Resolve"/>'s dispatch on <see cref="CastShape"/> for
/// exactly which shape reads which field. What USED to also live here — Knockback/Root/Teleport — are now
/// authored as real <c>Effect</c>s in the skill's own <c>skills.json</c> trigger tree instead (see
/// <see cref="EffectsController"/>), since those are per-target EFFECTS, not properties of the cast's own
/// shape; this record only describes HOW the caster reaches its resolution point, never WHAT happens once
/// it does. One flat record with per-field defaults, the same "everything else" role <see cref="NpcParams"/>/
/// <see cref="PoiSpawnerParams"/>/<see cref="TriggerParams"/> already play for their own tables — kept out of
/// dedicated <see cref="SkillCastTemplate"/> columns since a given field only matters for some skills (a plain
/// instant-hit single-target skill's row needs none of them). Parsed once, at Sheet-read time (<c>GameDataSync</c>'s
/// <c>ReadSkillCasts</c>) — <see cref="SkillCastTemplate.Params"/> holds this type directly, never a raw JSON
/// string. <paramref name="IsGroundTargeted"/> and <paramref name="RequiresTarget"/> are not mutually exclusive
/// with "false, false" (see <c>rallying_cry</c>/<c>arcane_barrier</c> — a pure self-cast, no target and no
/// ground point at all).
/// </summary>
/// <param name="CastShape">
/// How the caster reaches its resolution point — see that enum's own doc comment for why it's still safe
/// as a real C# enum despite <c>TriggerSubType</c>'s landmine. Defaults to <see cref="global::CastShape.SingleTarget"/>
/// — every plain instant-hit skill (and a pure self-buff, when there's no target at all) needs no other
/// value, so no existing Sheet row has to author anything. See <see cref="SkillsController.Resolve"/>'s
/// dispatch for the full set of shapes and exactly what each one does.
/// </param>
/// <param name="DestroysOnHit">
/// Whether a traveling <see cref="IsProjectile"/> skillshot (see <see cref="SkillshotController"/>) explodes/
/// disappears on its first impact. True (the default, so no existing Sheet row needs to author it) covers
/// today's only two projectile skills, <c>fireball</c> and <c>arcane_missiles</c> — the shot resolves once
/// against whichever valid enemy it first finds inside its hitbox radius and stops. A future piercing/cloud-
/// style skill (e.g. a "poison cloud" that keeps flying through multiple enemies) would author
/// <c>"destroysOnHit":false</c> on its own Sheet row instead — <see cref="SkillshotController.Launch"/>'s
/// <c>Step</c> loop already supports that path (hit every candidate found each step, keep flying until
/// <c>MaxTravel</c>), it's just nothing authored today exercises it.
/// </param>
/// <param name="EffectColor">
/// CSS hex color (e.g. <c>"#ff4500"</c>) for this skill's impact/explosion flash — see <see cref="SkillEffectShown"/>.
/// Null (the default — no existing Sheet row needs to author it) means "no burst visual for this skill at
/// all", not "use some fallback color": <see cref="SkillsController"/>'s three publish sites (skillshot
/// impact, <c>frost_nova</c>'s ground AoE, <c>whirlwind_slash</c>'s self-centered AoE) only publish
/// <see cref="SkillEffectShown"/> when this is non-null/non-empty, so every skill that hasn't opted in yet
/// renders exactly as it always has.
/// </param>
/// <param name="EffectDurationMs">
/// How long <see cref="EffectColor"/>'s burst visual takes to expand/fade out client-side once it lands —
/// only meaningful when <see cref="EffectColor"/> is actually authored. Defaults to 300ms (a snappy flash),
/// same "harmless default on an unauthored field" treatment every other numeric field on this record gets.
/// </param>
/// <param name="IsSkillshot">
/// Which of <see cref="SkillshotController"/>'s two flight models an <see cref="IsProjectile"/> shot uses.
/// True (the default — no existing Sheet row needs to author it, so <c>fireball</c>/<c>arcane_missiles</c>/
/// <c>venom_sting</c> keep behaving exactly as they always have) is today's DODGEABLE model: direction is
/// locked at launch toward wherever the target was at that instant and never recomputed, so a target that
/// moves off the flight line afterward is a genuine miss. False is the new HOMING model: the shot
/// continuously re-aims toward the target's LIVE position every step, like <see cref="ProjectileController"/>'s
/// ranged-auto-attack shots — guaranteed to eventually connect unless the target dies/despawns mid-flight
/// (immediate fizzle, mirroring <see cref="ProjectileController.Step"/>'s own dead-target guard) or the shot
/// exceeds its own <c>MaxTravel</c> (this skill's own <see cref="SkillCastTemplate.Range"/>, same
/// kiting-safety-cap role the dodgeable case already gives it). Only meaningful when
/// <see cref="IsProjectile"/> is true.
/// </param>
/// <param name="ProjectileRadius">
/// Draw radius (px) of the flying shot itself — see <see cref="SkillshotController"/>'s launch event and
/// <c>CanvasView._drawSkillshots</c> client-side. Defaults to 6, matching today's hardcoded client circle
/// exactly, so no existing Sheet row needs to author it. Distinct from <see cref="Radius"/> (the SPLASH
/// radius fanned out around the impact point) and from <see cref="EffectColor"/>'s impact/explosion burst —
/// this is the FLYING dot itself, before it lands.
/// </param>
/// <param name="ProjectileColor">
/// CSS fill color of the flying shot itself. Defaults to <c>"#ff6b35"</c>, matching today's hardcoded
/// client color exactly, so no existing Sheet row needs to author it.
/// </param>
/// <param name="ProjectileOutlineColor">
/// CSS stroke color drawn around the flying shot's own fill, or null (the default — no existing Sheet row
/// needs to author it) for no outline at all, matching today's client behavior exactly.
/// </param>
/// <param name="CastFromPlace">
/// Whether this skill skips <see cref="SkillsController.Step"/>'s shared approach phase and always resolves
/// instantly from wherever the caster is currently standing, instead of walking toward its aim point until
/// within <see cref="SkillCastTemplate.Range"/> first. False (the default — no existing Sheet row needs to
/// author it) is what every ordinary skill wants: <c>Range</c> is a minimum-proximity gate, so a click/
/// target farther away triggers a walk-then-cast. <c>blink</c> authors <c>true</c> — its own <c>Range</c>
/// means "how far this teleport can reach", not "how close I must already be", so walking toward the
/// clicked point first would defeat the point of a mobility skill. This is a Step-time (approach) concern,
/// deliberately separate from <see cref="CastShape"/> (a Resolve-time concern) — blink's own <c>Resolve</c>
/// behavior needs no special shape at all (see <see cref="CastShape"/>'s own doc comment), only its
/// approach phase does.
/// </param>
/// <param name="Distance">
/// <see cref="global::CastShape.DashAndTouch"/>'s own total dash-travel distance — 0 (the default) means
/// "not fixed": the dash instead travels exactly far enough to close to <see cref="MeleeStandoff"/> short of
/// the target's position at cast-start (distance-to-target minus MeleeStandoff, the same "reach melee range
/// and stop" reading MeleeStandoff has for <see cref="global::CastShape.Charge"/>), clamped at 0 so an
/// already-closer-than-MeleeStandoff target never produces a negative travel distance. A nonzero value
/// authors a real boar/wolf-style FIXED-length charge instead (<c>gore_charge</c>'s own 300) — MeleeStandoff
/// is then unused for this shape entirely, since the whole point of a fixed-distance dash is that it keeps
/// going the same length regardless of exactly how far away the target was.
/// </param>
/// <param name="UnlockLevel">
/// When a PLAYER learns this skill (see <see cref="SkillBookController"/>): 0 (the default — no existing Sheet row
/// needs to author it) = known from the start; N &gt; 0 = learned automatically on reaching level N; -1 = never
/// learned by level, only by a grant (a quest's <see cref="QuestTemplate.RewardSkillTemplateId"/>). Only players are
/// gated — an NPC/monster caster and the <c>Combat</c> auto-attack templates ignore it entirely.
/// </param>
public record SkillCastParams(
    CastShape CastShape = CastShape.SingleTarget,
    bool IsGroundTargeted = false,
    bool RequiresTarget = false,
    bool IsProjectile = false,
    double ProjectileSpeed = 0,
    double Radius = 0,
    double MeleeStandoff = 0,
    double DashSpeed = 0,
    bool DestroysOnHit = true,
    string EffectColor = null,
    long EffectDurationMs = 300,
    bool IsSkillshot = true,
    double ProjectileRadius = 6,
    string ProjectileColor = "#ff6b35",
    string ProjectileOutlineColor = null,
    bool CastFromPlace = false,
    double Distance = 0,
    int UnlockLevel = 0);
