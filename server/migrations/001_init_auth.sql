-- 001_init_auth.sql
-- Creates initial tables required for authentication: accounts, characters, refresh_tokens

CREATE TABLE IF NOT EXISTS "Accounts" (
  "Id" SERIAL PRIMARY KEY,
  "Email" TEXT NOT NULL UNIQUE,
  "PasswordHash" TEXT NOT NULL,
  "CreatedAt" TIMESTAMP WITHOUT TIME ZONE DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "Characters" (
  "Id" SERIAL PRIMARY KEY,
  "AccountId" INTEGER NOT NULL REFERENCES "Accounts"("Id") ON DELETE CASCADE,
  "Name" TEXT NOT NULL,
  "Level" INTEGER DEFAULT 1,
  "X" INTEGER DEFAULT 0,
  "Y" INTEGER DEFAULT 0,
  "Z" INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS "RefreshTokens" (
  "Id" SERIAL PRIMARY KEY,
  "TokenHash" TEXT NOT NULL UNIQUE,
  "AccountId" INTEGER NOT NULL REFERENCES "Accounts"("Id") ON DELETE CASCADE,
  "SessionId" TEXT NOT NULL,
  "ExpiresAt" TIMESTAMP WITHOUT TIME ZONE NOT NULL
);
