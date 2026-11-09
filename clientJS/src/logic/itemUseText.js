// Every player-visible line of using an item, in one place (Russian: the owner's choice for the first hour, onboarding DECISIONS.md Q1).
// Pure: the flash line of the hotbar and the Use button read these. Port of clientGodot/src/logic/item_use_text.gd.

/** ItemUseRejected.reason -> the line. An unknown reason reads as "not usable". */
export const REJECTION_TEXTS = Object.freeze({
    cooldown: 'Рано: зелье ещё не готово',
    dead: 'Нельзя: вы мертвы',
    notUsable: 'Это нельзя использовать',
    fullHp: 'Здоровье уже полное',
});

/** The quick-use key with nothing usable in the bag. */
export const NOTHING_TO_USE = 'Нечего использовать';

/** The Use button. */
export const BUTTON_LABEL = 'Использовать';

export function rejectionText(reason) {
    return Object.hasOwn(REJECTION_TEXTS, reason) ? REJECTION_TEXTS[reason] : REJECTION_TEXTS.notUsable;
}

/** "Health Potion: +50 HP", the report of a use (the amount is the ActorHealed that followed it). */
export function usedText(itemName, amount) {
    return `${itemName}: +${amount} HP`;
}

/** The Use button's text: the plain label, or the label with the seconds left while the item's group is cooling down. */
export function buttonText(remainingMs) {
    if (!(remainingMs > 0)) return BUTTON_LABEL;
    return `${BUTTON_LABEL} (${Math.ceil(remainingMs / 1000)} с)`;
}
