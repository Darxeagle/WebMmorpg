// The onboarding hints, as data: what each one says (string ids, see locales/ui.csv) and WHEN it may show. Pure, no state:
// app/hintDirector.js reads this table and decides. Port of hint_catalog.gd; the texts are copied verbatim.
//
// A row:
//   id        the stored name (the "seen" list in localStorage): never rename one, a renamed hint shows again
//   when      the condition that makes it worth showing right now - a key of HintDirector's CONDITIONS, or a station window's `<kind>_open`
//   text      the string id of one short line, imperative (tid('hint.x')). An id, or { mouse, joystick } when the two control schemes act differently
//             (right-click vs tap twice; stick vs click-to-walk); a scheme the object lacks reads as "mouse"
//   params    optional { placeholder: id }: the text names a button as {buy}; the button's own label (its id here) fills it, so a hint always says what the
//             button says, in every language
//   priority  the higher shows first when several wait (ties: catalog order)
//   ttl       seconds on screen when nothing dismisses it earlier
//   after     ids that must have been seen before this one may show (optional)
//   dismiss   events (HintDirector's EVENTS) that mean "the player did it": they end this hint early when it is showing, and count it as
//             learned (seen) when it was not shown yet (optional)
//
// Adding a hint = one row here + (for a new `when`) one entry in HintDirector's CONDITIONS and its method.
// The texts name only what the client really has: the buttons by their own labels (Buy, Sell, Equip, Craft, Use) and Q uses an item (not named
// on the joystick scheme), the right mouse button acts and the left selects, the joystick scheme taps twice (select, then act) and steers by
// stick or WASD.

import { t, tid } from '../i18n/index.js';

export const HINT_ROWS = Object.freeze([
    { id: 'hp_low', when: 'hp_low', priority: 120, ttl: 8,
        text: tid('hint.hp_low') },
    { id: 'first_move', when: 'not_moved_yet', priority: 110, ttl: 15, dismiss: ['moved'],
        text: {
            mouse: tid('hint.first_move.mouse'),
            joystick: tid('hint.first_move.joystick'),
        } },
    // Above the level-up line: a level that opens a skill raises both, and the skill is what the player can act on.
    { id: 'skill_learned', when: 'skill_learned', priority: 105, ttl: 10,
        text: {
            mouse: tid('hint.skill_learned.mouse'),
            joystick: tid('hint.skill_learned.joystick'),
        } },
    { id: 'level_up', when: 'level_up', priority: 100, ttl: 6,
        text: tid('hint.level_up') },
    { id: 'quest_ready', when: 'quest_ready', priority: 90, ttl: 12, dismiss: ['quest_dialogue_opened'],
        text: tid('hint.quest_ready') },
    { id: 'quest_giver_near', when: 'quest_giver_near', priority: 85, ttl: 12, after: ['first_move'], dismiss: ['quest_dialogue_opened'],
        text: {
            mouse: tid('hint.quest_giver_near.mouse'),
            joystick: tid('hint.quest_giver_near.joystick'),
        } },
    { id: 'quest_accepted', when: 'quest_accepted', priority: 80, ttl: 8,
        text: tid('hint.quest_accepted') },
    { id: 'shop_opened', when: 'shop_open', priority: 70, ttl: 10, dismiss: ['shop_closed'],
        text: tid('hint.shop_opened'), params: { buy: tid('window.shop.buy'), sell: tid('window.shop.sell') } },
    { id: 'craft_opened', when: 'craft_open', priority: 69, ttl: 10, dismiss: ['craft_closed'],
        text: tid('hint.craft_opened'), params: { craft: tid('window.craft.craft') } },
    { id: 'equipable_in_bag', when: 'equipable_in_bag', priority: 65, ttl: 12, after: ['first_move'], dismiss: ['item_equipped'],
        text: tid('hint.equipable_in_bag'), params: { equip: tid('inventory.equip') } },
    { id: 'usable_in_bag', when: 'usable_in_bag', priority: 64, ttl: 12, after: ['first_move'], dismiss: ['item_used'],
        text: {
            mouse: tid('hint.usable_in_bag.mouse'),
            joystick: tid('hint.usable_in_bag.joystick'),
        }, params: { use: tid('item.use.button') } },
    { id: 'monster_near', when: 'monster_near', priority: 60, ttl: 10, after: ['first_move'], dismiss: ['target_selected'],
        text: {
            mouse: tid('hint.monster_near.mouse'),
            joystick: tid('hint.monster_near.joystick'),
        } },
    { id: 'hostile_selected', when: 'hostile_selected', priority: 55, ttl: 10, after: ['monster_near'], dismiss: ['attack_started'],
        text: {
            mouse: tid('hint.hostile_selected.mouse'),
            joystick: tid('hint.hostile_selected.joystick'),
        } },
    { id: 'loot_near', when: 'loot_near', priority: 50, ttl: 10, after: ['first_move'], dismiss: ['item_gained'],
        text: {
            mouse: tid('hint.loot_near.mouse'),
            joystick: tid('hint.loot_near.joystick'),
        } },
]);

export const DEFAULT_TTL = 10;

/** Every row's id, in catalog order. */
export function hintIds(rows = HINT_ROWS) {
    return rows.map((row) => row.id);
}

/** The line to show for `row` under control scheme `scheme` ('mouse' | 'joystick'), in the current language. */
export function textFor(row, scheme) {
    const text = row.text ?? '';
    const id = text !== null && typeof text === 'object' ? String(text[scheme] ?? text.mouse ?? '') : String(text);
    if (id === '') return '';
    const params = {};
    for (const [name, paramId] of Object.entries(row.params ?? {})) params[name] = t(paramId);
    return t(id, params);
}

/** Seconds the row stays on screen when nothing dismisses it earlier. */
export function ttlOf(row) {
    return Number(row.ttl ?? DEFAULT_TTL);
}

export function priorityOf(row) {
    return Number(row.priority ?? 0);
}
