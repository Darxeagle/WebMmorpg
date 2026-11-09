using System.Text.Json.Serialization;

/// <summary>Just the fields AuthController.Itch needs from https://api.itch.io/profile's response body — the
/// itch.io API returns a lot more (display_name, cover_url, gamer/developer flags, etc.) that nothing here reads.</summary>
public record ItchProfileResponse([property: JsonPropertyName("user")] ItchProfileUser User);

public record ItchProfileUser(
    [property: JsonPropertyName("id")] long Id,
    [property: JsonPropertyName("username")] string Username);
