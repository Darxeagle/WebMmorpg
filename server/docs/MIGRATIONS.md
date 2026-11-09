MIGRATIONS & APPLYING DB SCHEMA

This repository contains a raw SQL migration for the initial auth tables located at:
  server/migrations/001_init_auth.sql

It creates the following tables:
  - Accounts
  - Characters
  - RefreshTokens

Apply using psql:
  psql "postgresql://username:password@localhost:5432/webrpg" -f server/migrations/001_init_auth.sql

Or, if you prefer EF Core migrations:
  - Ensure you have a .csproj in server/src (WebRpg.Server.csproj is provided)
  - Install dotnet-ef tool: dotnet tool install --global dotnet-ef
  - From server/src run:
      dotnet ef migrations add InitAuth
      dotnet ef database update

Notes:
- The provided SQL is simple and intended for quick local setup.
- For production, review types, add indexes and constraints as required.
