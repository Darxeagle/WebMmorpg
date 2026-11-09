public interface IEntity
{
    int Id { get; set; }
    EntityType Type { get; }
    bool Destroyed { get; set; }
    Position Position { get; set; }
    string MapId { get; set; }
}

public static class EntityExtensions
{
    public static bool IsActor(this IEntity entity) => entity.Type == EntityType.player || entity.Type == EntityType.npc;
    
    public static IActor AsActor(this IEntity entity)
    {
        return (IActor)entity;
    }
    
    public static PlayerActor AsPlayer(this IEntity entity)
    {
        return (PlayerActor)entity;
    }
    
    public static NpcActor AsNpc(this IEntity entity)
    {
        return (NpcActor)entity;

    }

    public static bool IsDead(this IActor entity)
    {
        return entity.Health.Hp <= 0;
    }
}