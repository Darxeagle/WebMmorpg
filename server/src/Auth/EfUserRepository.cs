using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;

public class EfUserRepository : IUserRepository
{
    private readonly GameDbContext _db;

    public EfUserRepository(GameDbContext db)
    {
        _db = db;
    }

    public async Task<Account> FindByEmailAsync(string email)
    {
        return await _db.Accounts.SingleOrDefaultAsync(a => a.Email == email);
    }

    public async Task<Account> FindByIdAsync(int id)
    {
        return await _db.Accounts.SingleOrDefaultAsync(a => a.Id == id);
    }

    public async Task CreateAsync(Account account)
    {
        _db.Accounts.Add(account);
        await _db.SaveChangesAsync();
    }
}
