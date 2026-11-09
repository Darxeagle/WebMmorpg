using System.Threading.Tasks;

/// <summary>
/// Thin network-facing wrapper around <see cref="MerchantController"/>, the same role
/// <see cref="InventoryService"/>/<see cref="LootService"/> play for their controllers: resolves the live
/// actors for the given ids via <see cref="EntityRegistry"/> and issues the command against them.
/// One-way like every other mutating Service here: enqueues onto <see cref="GameLoop"/> and returns
/// immediately — the client finds out what happened via the usual <see cref="GameEventBus"/> broadcast
/// ("ShopOpen"/"GoldUpdate"), not a synchronous reply.
/// </summary>
public class MerchantService
{
    private readonly MerchantController _merchant;
    private readonly EntityRegistry _entities;
    private readonly GameLoop _loop;

    public MerchantService(MerchantController merchant, EntityRegistry entities, GameLoop loop)
    {
        _merchant = merchant;
        _entities = entities;
        _loop = loop;
    }

    public Task OpenShopAsync(int characterId, int merchantId)
    {
        _loop.Enqueue(() =>
        {
            var buyer = _entities.GetPlayer(characterId);
            var merchant = _entities.GetNpc(merchantId);
            if (buyer != null && merchant != null && merchant.Template.Params.Kind == NpcKind.Merchant)
                _merchant.OpenShop(buyer, merchant);
        });
        return Task.CompletedTask;
    }

    public Task BuyItemAsync(int characterId, int merchantId, int templateId, int count)
    {
        _loop.Enqueue(() =>
        {
            var buyer = _entities.GetPlayer(characterId);
            var merchant = _entities.GetNpc(merchantId);
            if (buyer != null && merchant != null && merchant.Template.Params.Kind == NpcKind.Merchant)
                _merchant.TryBuy(buyer, merchant, templateId, count);
        });
        return Task.CompletedTask;
    }

    public Task SellItemAsync(int characterId, int merchantId, int itemInstanceId, int count)
    {
        _loop.Enqueue(() =>
        {
            var seller = _entities.GetPlayer(characterId);
            var merchant = _entities.GetNpc(merchantId);
            if (seller != null && merchant != null && merchant.Template.Params.Kind == NpcKind.Merchant)
                _merchant.TrySell(seller, merchant, itemInstanceId, count);
        });
        return Task.CompletedTask;
    }
}
