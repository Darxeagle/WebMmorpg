import { describe, it, expect } from 'vitest';
import { WorldView } from '../../src/world/worldSpace.js';
import { pickEntity, hitsRect, PICK_MIN_CSS } from '../../src/world/picker.js';

// A 560x420 window has uiScale 1; zoom 1 -> 1 CSS px per world px, the focus at (1000, 1000) is the screen centre (280, 210).
function view(zoom = 1, w = 560, h = 420) {
    const v = new WorldView();
    v.resize(w, h);
    v.set(1000, 1000, zoom);
    return v;
}

const thing = (kind, id, x, y, over = {}) => ({ kind, id, x, y, pickX: -15, pickW: 30, pickH: 72, ...over });
const pick = (v, lists, sx, sy) => pickEntity(v, lists, sx, sy, { kind: '', id: null });

describe('pickEntity', () => {
    it('hits inside the sprite rect and misses outside it plus the 10 UI px pad', () => {
        const v = view();
        const npc = thing('npc', -1, 1000, 1000); // feet at screen (280, 210), sprite 30 wide, 72 tall
        expect(pick(v, [[npc], [], [], []], 280, 210 - 40).id).toBe(-1);
        expect(pick(v, [[npc], [], [], []], 280 + 15 + 9, 210 - 40).id).toBe(-1); // inside the pad
        expect(pick(v, [[npc], [], [], []], 280 + 15 + 11, 210 - 40).kind).toBe('');
        expect(pick(v, [[npc], [], [], []], 280, 210 + 9).id).toBe(-1); // the pad also reaches below the feet
        expect(pick(v, [[npc], [], [], []], 280, 210 + 11).kind).toBe('');
        expect(pick(v, [[npc], [], [], []], 280, 210 - 72 - 9).id).toBe(-1);
        expect(pick(v, [[npc], [], [], []], 280, 210 - 72 - 11).kind).toBe('');
    });

    it('gives a tiny target the 32 UI px minimum, and a 36 CSS px floor on a small uiScale', () => {
        const v = view();
        const tiny = thing('item', 5, 1000, 1000, { pickX: -2, pickW: 4, pickH: 4 });
        // grown by 10 each side -> 24 wide, then widened to the 36 CSS px floor around the centre: +-18 from the centre column
        expect(pick(v, [[], [], [tiny], []], 280 + 17, 210 - 2).id).toBe(5);
        expect(pick(v, [[], [], [tiny], []], 280 + 19, 210 - 2).kind).toBe('');
        // A phone-sized window: uiScale 0.5, so 32 UI px is 16 CSS px; the floor makes the box 36 CSS px.
        const phone = view(1, 280, 210);
        expect(phone.uiScale).toBeCloseTo(0.5);
        expect(hitsRect(phone, 1000, 1000, -2, 4, 4, 140 + 17, 105 - 2)).toBe(true);
        expect(hitsRect(phone, 1000, 1000, -2, 4, 4, 140 + 19, 105 - 2)).toBe(false);
        expect(PICK_MIN_CSS).toBe(36);
    });

    it('the largest feet y wins (drawn on top)', () => {
        const v = view();
        const back = thing('npc', -1, 1000, 1000);
        const front = thing('player', 7, 1000, 1010);
        expect(pick(v, [[back], [front], [], []], 280, 210 - 20).id).toBe(7);
        expect(pick(v, [[back], [front], [], []], 280, 210 - 20).kind).toBe('player');
    });

    it('breaks an exact tie by kind: NPC > player > item > node', () => {
        const v = view();
        const lists = [[thing('npc', -1, 1000, 1000)], [thing('player', 2, 1000, 1000)], [thing('item', 3, 1000, 1000)], [thing('node', 4, 1000, 1000)]];
        expect(pick(v, lists, 280, 190).kind).toBe('npc');
        expect(pick(v, [[], lists[1], lists[2], lists[3]], 280, 190).kind).toBe('player');
        expect(pick(v, [[], [], lists[2], lists[3]], 280, 190).kind).toBe('item');
        expect(pick(v, [[], [], [], lists[3]], 280, 190).kind).toBe('node');
    });

    it('never picks an unpickable view (the local player, shots)', () => {
        const v = view();
        const self = thing('player', 1, 1000, 1000, { pickable: false });
        expect(pick(v, [[], [self], [], []], 280, 190).kind).toBe('');
    });

    it('follows the zoom: at zoom 0.5 the sprite is half as big on screen but the pad stays 10 UI px', () => {
        const v = view(0.5);
        const npc = thing('npc', -1, 1000, 1000);
        expect(pick(v, [[npc], [], [], []], 280 + 7.5 + 9, 210 - 18).id).toBe(-1);
        expect(pick(v, [[npc], [], [], []], 280 + 7.5 + 11, 210 - 18).kind).toBe('');
    });
});
