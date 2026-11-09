// The onboarding hints, as data: what each one says (Russian, the owner's choice for the first hour) and WHEN it may show. Pure, no state:
// app/hintDirector.js reads this table and decides. Port of hint_catalog.gd; the texts are copied verbatim.
//
// A row:
//   id        the stored name (the "seen" list in localStorage): never rename one, a renamed hint shows again
//   when      the condition that makes it worth showing right now - a key of HintDirector's CONDITIONS, or a station window's `<kind>_open`
//   text      one short line, imperative. A string, or { mouse, joystick } when the two control schemes act differently (right-click vs tap
//             twice; stick vs click-to-walk); a scheme the object lacks reads as "mouse"
//   priority  the higher shows first when several wait (ties: catalog order)
//   ttl       seconds on screen when nothing dismisses it earlier
//   after     ids that must have been seen before this one may show (optional)
//   dismiss   events (HintDirector's EVENTS) that mean "the player did it": they end this hint early when it is showing, and count it as
//             learned (seen) when it was not shown yet (optional)
//
// Adding a hint = one row here + (for a new `when`) one entry in HintDirector's CONDITIONS and its method.
// The texts name only what the client really has: the buttons are labelled in English (Buy, Sell, Equip, Craft; the Use button is
// «Использовать») and Q uses an item (not named on the joystick scheme), the right mouse button acts and the left selects, the joystick
// scheme taps twice (select, then act) and steers by stick or WASD.

export const HINT_ROWS = Object.freeze([
    { id: 'hp_low', when: 'hp_low', priority: 120, ttl: 8,
        text: 'Мало здоровья! Отойдите от врагов и переведите дух.' },
    { id: 'first_move', when: 'not_moved_yet', priority: 110, ttl: 15, dismiss: ['moved'],
        text: {
            mouse: 'Кликните правой кнопкой мыши по земле, чтобы идти.',
            joystick: 'Идите джойстиком слева внизу или клавишами WASD.',
        } },
    // Above the level-up line: a level that opens a skill raises both, and the skill is what the player can act on.
    { id: 'skill_learned', when: 'skill_learned', priority: 105, ttl: 10,
        text: {
            mouse: 'Навык открыт! Нажмите на него на панели или клавишу с его номером.',
            joystick: 'Навык открыт! Нажмите на него на панели внизу.',
        } },
    { id: 'level_up', when: 'level_up', priority: 100, ttl: 6,
        text: 'Новый уровень! Вы стали сильнее.' },
    { id: 'quest_ready', when: 'quest_ready', priority: 90, ttl: 12, dismiss: ['quest_dialogue_opened'],
        text: 'Задание выполнено! Вернитесь к NPC со знаком ? и сдайте его.' },
    { id: 'quest_giver_near', when: 'quest_giver_near', priority: 85, ttl: 12, after: ['first_move'], dismiss: ['quest_dialogue_opened'],
        text: {
            mouse: 'Кликните правой кнопкой по NPC с золотым знаком !, чтобы взять задание.',
            joystick: 'Нажмите на NPC с золотым знаком ! дважды, чтобы взять задание.',
        } },
    { id: 'quest_accepted', when: 'quest_accepted', priority: 80, ttl: 8,
        text: 'Задание принято: его цель видна в списке справа.' },
    { id: 'shop_opened', when: 'shop_open', priority: 70, ttl: 10, dismiss: ['shop_closed'],
        text: 'В лавке нажимайте Buy, чтобы купить, и Sell, чтобы продать.' },
    { id: 'craft_opened', when: 'craft_open', priority: 69, ttl: 10, dismiss: ['craft_closed'],
        text: 'В мастерской нажмите Craft у рецепта: нужные материалы должны лежать в сумке.' },
    { id: 'equipable_in_bag', when: 'equipable_in_bag', priority: 65, ttl: 12, after: ['first_move'], dismiss: ['item_equipped'],
        text: 'В сумке есть снаряжение: откройте её, выберите вещь и нажмите Equip.' },
    { id: 'usable_in_bag', when: 'usable_in_bag', priority: 64, ttl: 12, after: ['first_move'], dismiss: ['item_used'],
        text: {
            mouse: 'В сумке есть зелье: откройте её и нажмите «Использовать», или нажмите Q.',
            joystick: 'В сумке есть зелье: откройте её и нажмите «Использовать».',
        } },
    { id: 'monster_near', when: 'monster_near', priority: 60, ttl: 10, after: ['first_move'], dismiss: ['target_selected'],
        text: {
            mouse: 'Кликните левой кнопкой по монстру, чтобы выбрать его.',
            joystick: 'Нажмите на монстра, чтобы выбрать его.',
        } },
    { id: 'hostile_selected', when: 'hostile_selected', priority: 55, ttl: 10, after: ['monster_near'], dismiss: ['attack_started'],
        text: {
            mouse: 'Кликните правой кнопкой по выбранному монстру, чтобы атаковать.',
            joystick: 'Нажмите на выбранного монстра ещё раз, чтобы атаковать.',
        } },
    { id: 'loot_near', when: 'loot_near', priority: 50, ttl: 10, after: ['first_move'], dismiss: ['item_gained'],
        text: {
            mouse: 'Кликните правой кнопкой по добыче на земле, чтобы поднять её.',
            joystick: 'Нажмите на добычу дважды, чтобы поднять её.',
        } },
]);

export const DEFAULT_TTL = 10;

/** Every row's id, in catalog order. */
export function hintIds(rows = HINT_ROWS) {
    return rows.map((row) => row.id);
}

/** The line to show for `row` under control scheme `scheme` ('mouse' | 'joystick'). */
export function textFor(row, scheme) {
    const text = row.text ?? '';
    if (text !== null && typeof text === 'object') return String(text[scheme] ?? text.mouse ?? '');
    return String(text);
}

/** Seconds the row stays on screen when nothing dismisses it earlier. */
export function ttlOf(row) {
    return Number(row.ttl ?? DEFAULT_TTL);
}

export function priorityOf(row) {
    return Number(row.priority ?? 0);
}
