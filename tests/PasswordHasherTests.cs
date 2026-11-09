using Xunit;

public class PasswordHasherTests
{
    [Fact]
    public void HashAndVerify_ShouldWork()
    {
        var pass = "SecretPassword!";
        var hash = PasswordHasher.Hash(pass);
        Assert.True(PasswordHasher.Verify(pass, hash));
        Assert.False(PasswordHasher.Verify("wrong", hash));
    }
}
