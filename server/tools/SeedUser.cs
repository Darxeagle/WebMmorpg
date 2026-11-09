using System;

// Small helper to produce SQL INSERT for a test account with hashed password.
// Usage: dotnet script SeedUser.cs "test@example.com" "password123"

if (args.Length < 2)
{
    Console.WriteLine("Usage: SeedUser <email> <password>");
    return 1;
}

var email = args[0];
var password = args[1];
var hashed = PasswordHasher.Hash(password);

Console.WriteLine("-- Run the following SQL in your DB to create test account:");
Console.WriteLine($"INSERT INTO \"Accounts\" (\"Email\", \"PasswordHash\", \"CreatedAt\") VALUES ('{email}', '{hashed}', now());");
return 0;
