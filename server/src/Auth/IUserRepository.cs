using System.Threading.Tasks;

public interface IUserRepository
{
    Task<Account> FindByEmailAsync(string email);
    Task<Account> FindByIdAsync(int id);
    Task CreateAsync(Account account);
}
