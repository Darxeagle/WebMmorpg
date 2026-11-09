using System.Collections.Concurrent;
using Microsoft.EntityFrameworkCore;

/// <summary>
/// Telegram login settings. The bot token comes from configuration ONLY (never a repo file): <c>dotnet user-secrets set "Telegram:BotToken" "..."</c>
/// in server/src, or the environment variable <c>Telegram__BotToken</c> / <c>WEBRPG_TELEGRAM_BOT_TOKEN</c>. Without one the login endpoint answers 503.
/// <c>ToString</c> is overridden so the token cannot reach a log through the options object.
/// </summary>
public sealed class TelegramOptions
{
    public const int DefaultMaxAgeSeconds = 86400;

    public string? BotToken { get; init; }
    public int MaxAgeSeconds { get; init; } = DefaultMaxAgeSeconds;

    public bool Configured => !string.IsNullOrWhiteSpace(BotToken);
    public TimeSpan MaxAge => TimeSpan.FromSeconds(MaxAgeSeconds > 0 ? MaxAgeSeconds : DefaultMaxAgeSeconds);

    public override string ToString() => $"TelegramOptions(configured={Configured}, maxAgeSeconds={MaxAgeSeconds})";

    public static TelegramOptions From(IConfiguration config)
    {
        var token = Environment.GetEnvironmentVariable("WEBRPG_TELEGRAM_BOT_TOKEN");
        if (string.IsNullOrWhiteSpace(token))
            token = config["Telegram:BotToken"];
        return new TelegramOptions
        {
            BotToken = string.IsNullOrWhiteSpace(token) ? null : token.Trim(),
            MaxAgeSeconds = int.TryParse(config["Telegram:MaxAgeSeconds"], out var s) && s > 0 ? s : DefaultMaxAgeSeconds,
        };
    }
}

public enum TelegramLoginStatus { Ok, NotConfigured, Invalid, Expired }

public sealed record TelegramLoginResult(TelegramLoginStatus Status, Account? Account)
{
    public bool Ok => Status == TelegramLoginStatus.Ok;
}

/// <summary>
/// POST /api/auth/telegram's brain: verifies the Mini App's <c>initData</c> (<see cref="TelegramInitData"/>) and finds or creates the account of that
/// Telegram user, keyed by <see cref="Account.TelegramId"/>. A new account looks like the itch.io / guest synthetic ones: a never-typable
/// <c>tg-{id}@telegram.local</c> email and a random never-checked password. It has no character (the client's create screen makes the first one).
/// Never logs or returns the initData or its hash. Every verified login is also recorded as a bot contact (<see cref="BotContactService"/>).
/// </summary>
public class TelegramLoginService
{
    private readonly TelegramOptions _options;
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly BotContactService _contacts;
    private readonly ILogger<TelegramLoginService> _log;

    private readonly SimpleRateLimiter _limiter = new(RequestsPerMinutePerIp, TimeSpan.FromMinutes(1));

    /// <summary>Login attempts one IP may make per minute (valid or not).</summary>
    public const int RequestsPerMinutePerIp = 30;

    public TelegramLoginService(TelegramOptions options, IServiceScopeFactory scopeFactory, BotContactService contacts, ILogger<TelegramLoginService> log)
    {
        _options = options;
        _scopeFactory = scopeFactory;
        _contacts = contacts;
        _log = log;
    }

    public bool Configured => _options.Configured;

    /// <summary>True when <paramref name="ip"/> is under its per-minute limit (and this attempt is counted).</summary>
    public bool AllowAttempt(string ip, DateTimeOffset now) => _limiter.TryHit(ip, now);

    public async Task<TelegramLoginResult> LoginAsync(string? initData, DateTimeOffset now)
    {
        if (!_options.Configured)
            return new TelegramLoginResult(TelegramLoginStatus.NotConfigured, null);

        var check = TelegramInitData.Validate(initData, _options.BotToken!, now, _options.MaxAge);
        if (!check.Ok)
        {
            // The reason code only: never the data, never the hash.
            _log.LogInformation("Telegram login refused: {Reason}", check.Error);
            return new TelegramLoginResult(
                check.Error is TelegramInitDataError.Expired or TelegramInitDataError.FromTheFuture ? TelegramLoginStatus.Expired : TelegramLoginStatus.Invalid,
                null);
        }

        var account = await FindOrCreateAccountAsync(check.User!);
        try
        {
            await _contacts.RecordLoginAsync(check.User!, account.Id, now);
        }
        catch (Exception e)
        {
            // Bookkeeping for the bot must never cost a player their login. The exception cannot carry the initData (only the parsed user went in).
            _log.LogWarning(e, "Could not record the Telegram login as a bot contact");
        }
        return new TelegramLoginResult(TelegramLoginStatus.Ok, account);
    }

    public async Task<Account> FindOrCreateAccountAsync(TelegramUser user)
    {
        for (int attempt = 0; ; attempt++)
        {
            using var scope = _scopeFactory.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();

            var account = await db.Accounts.SingleOrDefaultAsync(a => a.TelegramId == user.Id);
            if (account != null)
            {
                if (account.TelegramUsername != user.Username) // the handle changes in Telegram; keep ours current
                {
                    account.TelegramUsername = user.Username;
                    await db.SaveChangesAsync();
                }
                return account;
            }

            account = new Account
            {
                Email = $"tg-{user.Id}@telegram.local",
                PasswordHash = PasswordHasher.Hash(Guid.NewGuid().ToString("N")), // never checked, like the itch.io / guest accounts
                CreatedAt = DateTime.UtcNow,
                TelegramId = user.Id,
                TelegramUsername = user.Username,
            };
            db.Accounts.Add(account);
            try
            {
                await db.SaveChangesAsync();
                return account;
            }
            catch (DbUpdateException) when (attempt == 0)
            {
                // Two first logins of the same user raced and the unique TelegramId index refused the second: look again, the winner's row is there.
            }
        }
    }
}

/// <summary>A tiny fixed-window counter per key (an IP): at most <c>limit</c> hits per <c>window</c>. In memory, per process; enough to blunt a guessing loop.</summary>
public sealed class SimpleRateLimiter
{
    private readonly int _limit;
    private readonly TimeSpan _window;
    private readonly ConcurrentDictionary<string, (DateTimeOffset Start, int Count)> _hits = new();
    private int _calls;

    public SimpleRateLimiter(int limit, TimeSpan window)
    {
        _limit = limit;
        _window = window;
    }

    /// <summary>True when this hit is allowed (and counted).</summary>
    public bool TryHit(string key, DateTimeOffset now)
    {
        if (Interlocked.Increment(ref _calls) % 1024 == 0)
            Sweep(now);
        var entry = _hits.AddOrUpdate(key,
            _ => (now, 1),
            (_, old) => now - old.Start >= _window ? (now, 1) : (old.Start, old.Count + 1));
        return entry.Count <= _limit;
    }

    /// <summary>True when <paramref name="key"/> has already used its whole allowance in the current window. Counts nothing: for a caller that records only the failures (see <see cref="TryHit"/>) and wants to refuse a locked-out key up front.</summary>
    public bool IsLimited(string key, DateTimeOffset now) =>
        _hits.TryGetValue(key, out var entry) && now - entry.Start < _window && entry.Count >= _limit;

    private void Sweep(DateTimeOffset now)
    {
        foreach (var kv in _hits)
            if (now - kv.Value.Start >= _window)
                _hits.TryRemove(kv);
    }
}
