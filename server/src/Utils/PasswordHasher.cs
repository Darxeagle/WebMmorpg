using System;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Cryptography.KeyDerivation;

public static class PasswordHasher
{
    public static string Hash(string password)
    {
        byte[] salt = new byte[128 / 8];
        using (var rng = RandomNumberGenerator.Create())
            rng.GetBytes(salt);
        string hashed = Convert.ToBase64String(KeyDerivation.Pbkdf2(password, salt, KeyDerivationPrf.HMACSHA256, 10000, 256/8));
        return $"{Convert.ToBase64String(salt)}.{hashed}";
    }

    public static bool Verify(string password, string stored)
    {
        try
        {
            var parts = stored.Split('.');
            var salt = Convert.FromBase64String(parts[0]);
            var expected = parts[1];
            var hashed = Convert.ToBase64String(KeyDerivation.Pbkdf2(password, salt, KeyDerivationPrf.HMACSHA256, 10000, 256/8));
            return CryptographicOperations.FixedTimeEquals(Convert.FromBase64String(hashed), Convert.FromBase64String(expected));
        }
        catch
        {
            return false;
        }
    }
}
