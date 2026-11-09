/// <summary>
/// Body of POST /api/auth/telegram: the raw <c>Telegram.WebApp.initData</c> string of the Mini App, exactly as Telegram gave it (the server verifies
/// its signature, see <see cref="TelegramInitData"/>).
/// </summary>
public record TelegramLoginRequest(string? InitData);
