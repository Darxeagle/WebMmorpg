using System;

/// <summary>
/// What a hero did while nobody was connected to it: the facts a bot message about the away period may state, and nothing more. One log is one ORPHAN period
/// (see <see cref="PlayerActor.Orphaned"/>): it opens when the hero's last connection closes with Auto-battle on, counts the kills the orphan lands, records why and when its
/// Auto-battle stopped, and is closed (cleared) when a connection next reaches the hero. Immutable: <see cref="PlayerController"/> replaces <see cref="PlayerActor.Away"/> with an
/// updated copy, so the copy an <see cref="AwayLogChanged"/> event carries can be saved off the tick thread as it is. Persisted on the <see cref="Character"/> row by
/// <see cref="PlayerService"/>; every timestamp is UTC.
/// </summary>
/// <param name="SinceUtc">When the hero became an orphan.</param>
/// <param name="StartLevel">The hero's level at that moment.</param>
/// <param name="Kills">Monsters killed by the orphan since <paramref name="SinceUtc"/> (the killing blow is credited, as for quests); counted until the Auto-battle stops.</param>
/// <param name="StopReason">Why the Auto-battle stopped ("died", "timeout", "error" or "found", the <see cref="AutoBattleChanged.Reason"/>); null while it still runs.</param>
/// <param name="StoppedUtc">When it stopped; null while it still runs.</param>
/// <param name="LastLevelUpUtc">When the orphan last gained a level; null if it gained none. A message about a level gained while away is only worth sending while this is recent.</param>
public sealed record AwayLog(DateTime SinceUtc, int StartLevel, int Kills, string? StopReason, DateTime? StoppedUtc, DateTime? LastLevelUpUtc = null);
