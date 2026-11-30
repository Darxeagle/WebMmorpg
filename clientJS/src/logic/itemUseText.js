// Every player-visible line of using an item, in one place. Pure: the flash line of the hotbar and the Use button read these.
// Port of clientGodot/src/logic/item_use_text.gd.
import { t, tid } from '../i18n/index.js';

/** ItemUseRejected.reason -> the string id of the line. An unknown reason reads as "not usable". */
export const REJECTION_IDS = Object.freeze({
    cooldown: tid('item.use.rejected.cooldown'),
    dead: tid('item.use.rejected.dead'),
    notUsable: tid('item.use.rejected.not_usable'),
    fullHp: tid('item.use.rejected.full_hp'),
});

/** The quick-use key with nothing usable in the bag. */
export const nothingToUseText = () => t('item.use.nothing');

/** The Use button. */
export const useButtonLabel = () => t('item.use.button');

export function rejectionText(reason) {
    return t(Object.hasOwn(REJECTION_IDS, reason) ? REJECTION_IDS[reason] : REJECTION_IDS.notUsable);
}

/** "Health Potion: +50 HP", the report of a use (the amount is the ActorHealed that followed it). */
export function usedText(itemName, amount) {
    return t('item.use.used', { name: itemName, amount });
}

/** The Use button's text: the plain label, or the label with the seconds left while the item's group is cooling down. */
export function buttonText(remainingMs) {
    if (!(remainingMs > 0)) return useButtonLabel();
    return t('item.use.button_cooldown', { seconds: Math.ceil(remainingMs / 1000) });
}
