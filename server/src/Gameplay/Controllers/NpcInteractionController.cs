using System.Linq;

/// <summary>
/// The single server-side decision behind clicking any peaceful NPC — the same "gameplay policy, no
/// network access" role <see cref="QuestController"/>/<see cref="MerchantController"/>
/// each play for their own slice. The client does not decide off <see cref="NpcParams.Kind"/> which of
/// "TalkToNpc"/"OpenShop" to send: a Merchant-kind NPC that also has a
/// <see cref="QuestTemplate.GiverNpcTemplateId"/> quest (always legal data-wise — nothing stops a
/// Merchant template from being a quest giver too) would otherwise never have that quest reached at all.
/// <see cref="Interact"/> makes the decision here, after seeing the viewer's actual quest state:
/// exactly one available interaction right now (one quest — offerable at its giver, or accepted at its
/// turn-in NPC, see <see cref="QuestController.DialogueQuestsFor"/> — or being a Merchant, or being the station of a player recipe, see <see cref="CraftingController.RecipesAt"/>)
/// skips straight to that one panel; more than one opens a gossip menu to choose from;
/// zero still opens the gossip menu (with an empty option list and whatever greeting is authored, or a
/// plain "nothing to say" fallback client-side) — a click must always produce visible feedback, never a
/// silent no-op.
/// </summary>
public class NpcInteractionController
{
    private readonly GameEventBus _events;
    private readonly InteractMovementController _interact;

    public NpcInteractionController(GameEventBus events, InteractMovementController interact)
    {
        _events = events;
        _interact = interact;
    }

    /// <summary>
    /// Auto-approaches <paramref name="npc"/> (walking into range first if needed, same as every other
    /// peaceful interaction — see <see cref="InteractMovementController"/>), credits any active Talk-quest
    /// objective exactly once regardless of which branch below fires (mirrors <see cref="QuestController.OpenDialogue"/>'s
    /// own credit-then-publish order), then either jumps straight to the one available panel or opens the
    /// gossip menu — see this class's own doc comment for the exact rule. Deliberately a single
    /// <see cref="InteractMovementController.Start"/> call, never nested: <see cref="MerchantController.PurchasableStock"/>
    /// is called directly (<c>internal static</c> for exactly this reason) rather than re-approaching via
    /// <see cref="MerchantController.OpenShop"/>, which would start a second approach on top of this one.
    /// </summary>
    public void Interact(PlayerActor viewer, NpcActor npc) =>
        _interact.Start(viewer, npc, (actor, target) =>
        {
            var v = (PlayerActor)actor;
            var n = (NpcActor)target;

            if (QuestController.CreditTalkObjective(v, n)) _events.Publish(new PlayerQuestsChanged(v));

            var questOptions = QuestController.DialogueQuestsFor(v, n);
            var isMerchant = n.Template.Params.Kind == NpcKind.Merchant;
            var recipes = CraftingController.RecipesAt(n);
            var isStation = recipes.Count > 0;
            var totalOptions = questOptions.Count + (isMerchant ? 1 : 0) + (isStation ? 1 : 0);

            if (totalOptions == 1)
            {
                if (questOptions.Count == 1) { _events.Publish(new NpcDialogueOpened(v, n, questOptions[0].Id)); return; }
                if (isMerchant) { _events.Publish(new MerchantOpened(v, n, MerchantController.PurchasableStock(v, n))); return; }
                _events.Publish(new CraftOpened(v, n, recipes));
                return;
            }

            var options = questOptions
                .Select(q => new GossipOption(GossipOptionKind.Quest, q.Name, q.Id, QuestController.IndicatorFor(v, n, q)))
                .ToList();
            if (isMerchant) options.Add(new GossipOption(GossipOptionKind.Merchant, "Магазин"));
            if (isStation) options.Add(new GossipOption(GossipOptionKind.Craft, "Ремесло"));
            _events.Publish(new NpcGossipOpened(v, n, options, n.Template.Params.GreetingText));
        });
}
