// The hotbar keys, in ONE place (as in Godot's hotbar_controller.gd): a key is a SLOT, counted among the DISPLAYED skills
// (HotbarModel.displayedSkills; a hidden skill takes no key, a locked slot keeps its own): '1'-'9' then '0' for the 10th. The label on a
// slot comes from the same table, so the label "3" is always what the key 3 presses.

/** The key characters in slot order: slot 0 -> '1' ... slot 8 -> '9', slot 9 -> '0'. */
export const HOTBAR_KEYS = Object.freeze(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']);

/**
 * The slot (0-based) a keyboard key presses, or -1 when it is not a hotbar key. Takes a KeyboardEvent `key` ('1'..'0', numpad digits
 * report the same) or `code` ('Digit1', 'Numpad0').
 */
export function slotForKey(key) {
    const m = /^(?:Digit|Numpad)?(\d)$/.exec(String(key ?? ''));
    return m ? HOTBAR_KEYS.indexOf(m[1]) : -1;
}

/** The key label of slot `index` (0-based): '1'..'9', '0'; '' past the tenth. */
export function keyLabelAt(index) {
    return Number.isInteger(index) && index >= 0 && index < HOTBAR_KEYS.length ? HOTBAR_KEYS[index] : '';
}
