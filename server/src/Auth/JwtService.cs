using System;
using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using Microsoft.IdentityModel.Tokens;
using System.Text;

// accessToken never expires — revocation happens solely via the session store
// (deleting the session on logout), not via JWT lifetime.
public class JwtService
{
    /// <summary>A shorter secret is refused outside Development (same bar as <see cref="BotOptions.MinSecretLength"/>).</summary>
    public const int MinSecretLength = 32;

    /// <summary>The repo's appsettings.json carries a public placeholder starting with this; it must never sign a token outside Development.</summary>
    public const string PlaceholderPrefix = "CHANGE_THIS";

    private readonly string _secret;

    /// <summary>
    /// The signing key from configuration (<c>dotnet user-secrets set Jwt:Secret "..."</c> in server/src, or the environment variable <c>Jwt__Secret</c>), the one place
    /// that decides whether the server may start with it: a missing key never does, and outside Development neither does a short or placeholder one (the repo is public,
    /// so anyone could forge tokens with the placeholder). The returned value is the one both the token issuer and the bearer validation must use.
    /// </summary>
    public static string ReadSecret(IConfiguration config, IHostEnvironment environment)
    {
        var secret = config["Jwt:Secret"]?.Trim();
        var problem = string.IsNullOrEmpty(secret) ? "is missing"
            : environment.IsDevelopment() ? null
            : secret.StartsWith(PlaceholderPrefix, StringComparison.OrdinalIgnoreCase) ? "is still the placeholder from the repo's appsettings.json"
            : secret.Length < MinSecretLength ? $"is shorter than {MinSecretLength} characters"
            : null;
        if (problem != null)
            throw new InvalidOperationException(
                $"Jwt:Secret {problem}; the server will not sign login tokens with it in the {environment.EnvironmentName} environment. " +
                $"Set a random value of at least {MinSecretLength} characters: `dotnet user-secrets set Jwt:Secret <value>` in server/src, or the environment variable Jwt__Secret.");
        return secret!;
    }

    public JwtService(string secret)
    {
        _secret = secret;
    }

    public string GenerateAccessToken(int accountId)
    {
        var tokenHandler = new JwtSecurityTokenHandler();
        var key = Encoding.ASCII.GetBytes(_secret);
        var tokenDescriptor = new SecurityTokenDescriptor
        {
            Subject = new ClaimsIdentity(new[] {
                new Claim("sub", accountId.ToString())
            }),
            SigningCredentials = new SigningCredentials(new SymmetricSecurityKey(key), SecurityAlgorithms.HmacSha256Signature)
        };
        var token = tokenHandler.CreateToken(tokenDescriptor);
        return tokenHandler.WriteToken(token);
    }

    public ClaimsPrincipal ValidateToken(string token)
    {
        var tokenHandler = new JwtSecurityTokenHandler();
        tokenHandler.InboundClaimTypeMap.Clear(); // keep "sub" as "sub"
        var key = Encoding.ASCII.GetBytes(_secret);
        var parameters = new TokenValidationParameters
        {
            ValidateIssuer = false,
            ValidateAudience = false,
            ValidateIssuerSigningKey = true,
            IssuerSigningKey = new SymmetricSecurityKey(key),
            ValidateLifetime = false,
            RequireExpirationTime = false
        };
        return tokenHandler.ValidateToken(token, parameters, out _);
    }
}
