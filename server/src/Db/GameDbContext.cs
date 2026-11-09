using Microsoft.EntityFrameworkCore;

public partial class GameDbContext : DbContext
{
    public GameDbContext(DbContextOptions<GameDbContext> opts) : base(opts) { }
    public DbSet<Account> Accounts { get; set; }
    public DbSet<Character> Characters { get; set; }
    public DbSet<CharacterItem> CharacterItems { get; set; }
    public DbSet<CharacterQuest> CharacterQuests { get; set; }
    public DbSet<CharacterSkill> CharacterSkills { get; set; }
    public DbSet<CharacterMilestone> CharacterMilestones { get; set; }
    public DbSet<TelegramContact> TelegramContacts { get; set; }
    public DbSet<BotEvent> BotEvents { get; set; }

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);
        modelBuilder.Entity<Account>().HasIndex(a => a.TelegramId).IsUnique();
        modelBuilder.Entity<CharacterMilestone>().HasIndex(m => new { m.CharacterId, m.Kind, m.RefId }).IsUnique();
        modelBuilder.Entity<TelegramContact>().HasKey(c => c.TelegramId);
        modelBuilder.Entity<TelegramContact>().Property(c => c.TelegramId).ValueGeneratedNever();
        modelBuilder.Entity<TelegramContact>().HasIndex(c => c.AccountId).IsUnique(); // Postgres allows many NULLs: contacts that never logged in
        modelBuilder.Entity<TelegramContact>().Property(c => c.LastBotMessageUtc).IsConcurrencyToken(); // a reservation changes it, so the second of two racing reservations is refused
        modelBuilder.Entity<BotEvent>().HasIndex(e => e.AtUtc);
        modelBuilder.Entity<BotEvent>().HasIndex(e => new { e.TelegramId, e.AtUtc });
    }
}
