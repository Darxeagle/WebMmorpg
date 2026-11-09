using System;
using System.Collections.Generic;
using System.IO;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Xunit;

/// <summary>
/// <see cref="JwtService.ReadSecret"/>, the startup guard behind <c>Program.cs</c>: the repo is public and ships a placeholder signing key, so outside Development the server
/// refuses to start without a real one (a missing, short or placeholder key lets anyone who read the repo forge login tokens).
/// </summary>
public class JwtSecretTests
{
    private const string GoodSecret = "0123456789abcdef0123456789abcdef"; // 32 chars, made up for the tests
    private const string OldPlaceholder = "CHANGE_THIS_TO_A_LONG_RANDOM_SECRET_MIN_32_CHARS"; // what the repo shipped before the guard

    private sealed class Env : IHostEnvironment
    {
        public Env(string name) => EnvironmentName = name;
        public string EnvironmentName { get; set; }
        public string ApplicationName { get; set; } = "WebMmorpg.Server";
        public string ContentRootPath { get; set; } = "";
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }

    private static IConfiguration Config(string? secret) =>
        new ConfigurationBuilder().AddInMemoryCollection(secret == null ? new Dictionary<string, string?>() : new() { ["Jwt:Secret"] = secret }).Build();

    [Theory]
    [InlineData("Production")]
    [InlineData("Staging")]
    [InlineData("")] // dotnet run without an environment variable is Production, but an unset name must not open a hole either
    public void Outside_Development_a_good_secret_starts_the_server(string environment)
    {
        Assert.Equal(GoodSecret, JwtService.ReadSecret(Config(GoodSecret), new Env(environment)));
    }

    [Fact]
    public void The_minimum_length_is_inclusive()
    {
        var exact = new string('k', JwtService.MinSecretLength);
        Assert.Equal(exact, JwtService.ReadSecret(Config(exact), new Env(Environments.Production)));
        Assert.Throws<InvalidOperationException>(() => JwtService.ReadSecret(Config(exact[1..]), new Env(Environments.Production)));
    }

    [Theory]
    [InlineData(null, "is missing")]
    [InlineData("", "is missing")]
    [InlineData("   ", "is missing")]
    [InlineData("too-short", "shorter than 32")]
    [InlineData(OldPlaceholder, "placeholder")]
    [InlineData("CHANGE_THIS", "placeholder")]
    [InlineData("change_this_but_in_lower_case_and_long_enough", "placeholder")]
    public void Outside_Development_a_missing_short_or_placeholder_secret_refuses_to_start(string? secret, string reason)
    {
        var error = Assert.Throws<InvalidOperationException>(() => JwtService.ReadSecret(Config(secret), new Env(Environments.Production)));

        Assert.Contains("Jwt:Secret", error.Message);
        Assert.Contains(reason, error.Message);
        Assert.Contains("dotnet user-secrets set Jwt:Secret", error.Message);
        Assert.Contains("Jwt__Secret", error.Message);
        Assert.DoesNotContain(GoodSecret, error.Message);
    }

    [Fact]
    public void A_surrounding_blank_is_not_part_of_the_key()
    {
        Assert.Equal(GoodSecret, JwtService.ReadSecret(Config("  " + GoodSecret + "\n"), new Env(Environments.Production)));
    }

    [Theory]
    [InlineData(GoodSecret)]
    [InlineData(OldPlaceholder)] // development servers may keep the repo's placeholder: it signs nothing anyone can reach
    [InlineData("dev-secret")]
    public void Development_accepts_any_secret(string secret)
    {
        Assert.Equal(secret, JwtService.ReadSecret(Config(secret), new Env(Environments.Development)));
    }

    [Fact]
    public void Development_still_needs_some_secret_because_nothing_can_sign_without_one()
    {
        var error = Assert.Throws<InvalidOperationException>(() => JwtService.ReadSecret(Config(null), new Env(Environments.Development)));

        Assert.Contains("Jwt:Secret is missing", error.Message);
    }

    [Fact]
    public void The_shipped_appsettings_alone_cannot_start_a_production_server_but_the_development_one_can()
    {
        var serverDir = Path.Combine(TestMaps.RepoRoot(), "server", "src");
        var shipped = new ConfigurationBuilder().AddJsonFile(Path.Combine(serverDir, "appsettings.json")).Build();
        var development = new ConfigurationBuilder()
            .AddJsonFile(Path.Combine(serverDir, "appsettings.json"))
            .AddJsonFile(Path.Combine(serverDir, "appsettings.Development.json")).Build();

        Assert.Throws<InvalidOperationException>(() => JwtService.ReadSecret(shipped, new Env(Environments.Production)));
        Assert.False(string.IsNullOrEmpty(JwtService.ReadSecret(development, new Env(Environments.Development))));
    }
}
