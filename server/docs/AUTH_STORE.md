# AUTH_STORE

This document describes the abstraction and implementations for account storage and refresh tokens.

Interfaces
- IUserRepository
  - FindByEmailAsync(string email): Task<Account>
  - CreateAsync(Account account): Task

- IRefreshTokenStore
  - StoreAsync(int accountId, string refreshToken, string sessionId)
  - GetAsync(string refreshToken) => returns (accountId, sessionId) or null
  - RemoveAsync(string refreshToken)

Implementations
- EfUserRepository : IUserRepository
  - Uses GameDbContext to query the Accounts DB table.

- EfRefreshTokenStore : IRefreshTokenStore
  - Stores SHA256 hash of refresh tokens in RefreshTokens table.

Seeding
- To create a test account, use the SeedUser console helper (server/tools/SeedUser.cs) to generate a hashed password and SQL.

Switching implementations
- Replace registration in Program.cs to bind different implementations (e.g., Redis-based refresh store) without changing controllers.
