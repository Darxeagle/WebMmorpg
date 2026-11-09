using System;
using System.Linq;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

/// <summary>
/// Outcome of <see cref="GuestAccountService.ResolveClaimAsync"/>. <see cref="Outcome"/> is null when
/// there was nothing to resolve (see that method's own doc comment for every no-op case), otherwise
/// "merged" or "switched". <see cref="GuestCharacterCount"/> is the guest account's character count at
/// resolution time either way — for "merged" it's how many rows were just reassigned, for "switched" it's
/// how many would be left behind if the client goes on to actually use this session.
/// </summary>
public record GuestClaimResult(string Outcome, int GuestCharacterCount)
{
    public static readonly GuestClaimResult None = new(null, 0);
}

/// <summary>
/// Owns guest-account creation (POST /api/auth/guest) and the merge-or-switch decision behind claiming a
/// guest's characters into a real account from Login/Register/Itch (see
/// AuthController.IssueSessionWithGuestClaimAsync, the one shared caller of <see cref="ResolveClaimAsync"/>).
/// Same DI/DbContext-scope shape as <see cref="CharacterService"/> (an <see cref="IServiceScopeFactory"/>
/// in, a fresh scope per call for direct EF writes) and reuses <see cref="CharacterService.ListCharactersAsync"/>
/// for every "how many characters does this account have" check instead of a second, parallel counting
/// query (see CLAUDE.md's reuse mandate).
/// </summary>
public class GuestAccountService
{
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly CharacterService _characters;

    public GuestAccountService(IServiceScopeFactory scopeFactory, CharacterService characters)
    {
        _scopeFactory = scopeFactory;
        _characters = characters;
    }

    /// <summary>
    /// Mints a brand-new guest <see cref="Account"/> — synthetic email (mirrors the itch.io
    /// <c>itch-{id}@itch.local</c> convention exactly), a random never-checked password (mirrors Itch's own
    /// pattern too). Always creates fresh: no idempotency/resume-by-key, since a returning guest reuses its
    /// already-stored session token client-side and never calls this a second time for the same guest
    /// identity — this method is ONLY ever invoked for a brand-new guest with zero stored credentials.
    /// </summary>
    public async Task<Account> CreateGuestAccountAsync()
    {
        using var scope = _scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();

        var account = new Account
        {
            Email = $"guest-{Guid.NewGuid():N}@guest.local",
            PasswordHash = PasswordHasher.Hash(Guid.NewGuid().ToString("N")), // never checked — same as Itch's synthetic accounts
            CreatedAt = DateTime.UtcNow,
            IsGuest = true
        };
        db.Accounts.Add(account);
        await db.SaveChangesAsync();
        return account;
    }

    /// <summary>
    /// The shared merge-or-switch decision core behind claiming <paramref name="guestAccount"/>'s
    /// characters into <paramref name="targetAccount"/>. Never throws/rejects on a bad input — every
    /// unusable combination just returns <see cref="GuestClaimResult.None"/> so a claim side-channel
    /// failure never blocks the underlying login/register/itch attempt it's riding along with:
    /// <list type="bullet">
    /// <item><paramref name="guestAccount"/> is null (didn't resolve), or is the same account as
    /// <paramref name="targetAccount"/>, or isn't actually a guest account, or has already been merged
    /// (<see cref="Account.MergedIntoAccountId"/> set — "spent", can't be claimed again)</item>
    /// <item>the guest account has zero characters — nothing to claim</item>
    /// </list>
    /// Otherwise: if <paramref name="targetAccount"/> currently has zero characters, this MERGES — every
    /// one of the guest's <see cref="Character"/> rows gets reassigned to <paramref name="targetAccount"/>
    /// and the guest account is marked spent, both in one save. A guest account can never have accumulated
    /// more than <c>CharacterService.MaxCharactersPerAccount</c> (7) characters in the first place — every
    /// one of its characters was created through that same capped <see cref="CharacterService.CreateCharacterAsync"/>
    /// — so merging into an empty target can never itself exceed the cap; no extra cap-enforcement needed
    /// here. If the target already has characters of its own, this SWITCHES instead — no DB writes at all,
    /// just reports how many guest characters would be left behind. Whether to actually commit to the
    /// claimed session over the guest one is a client-side confirm-dialog decision for a later round.
    /// </summary>
    public async Task<GuestClaimResult> ResolveClaimAsync(Account guestAccount, Account targetAccount)
    {
        if (guestAccount == null || targetAccount == null) return GuestClaimResult.None;
        if (guestAccount.Id == targetAccount.Id) return GuestClaimResult.None;
        if (!guestAccount.IsGuest) return GuestClaimResult.None;
        if (guestAccount.MergedIntoAccountId != null) return GuestClaimResult.None;

        var guestChars = await _characters.ListCharactersAsync(guestAccount.Id);
        if (guestChars.Count == 0) return GuestClaimResult.None;

        var targetChars = await _characters.ListCharactersAsync(targetAccount.Id);
        if (targetChars.Count > 0)
            return new GuestClaimResult("switched", guestChars.Count); // no DB changes — client decides later whether to use this session

        using var scope = _scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();

        var rows = await db.Characters.Where(c => c.AccountId == guestAccount.Id).ToListAsync();
        foreach (var row in rows)
            row.AccountId = targetAccount.Id;

        var guestRow = await db.Accounts.SingleAsync(a => a.Id == guestAccount.Id);
        guestRow.MergedIntoAccountId = targetAccount.Id;

        await db.SaveChangesAsync();

        return new GuestClaimResult("merged", guestChars.Count);
    }
}
