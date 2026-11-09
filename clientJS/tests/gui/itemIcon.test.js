import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ctx } from '../../src/gui/core/context.js';
import { IconStore, iconFrameId } from '../../src/gui/render/iconStore.js';
import { ItemIcon } from '../../src/gui/render/itemIcon.js';
import { makeEnv } from './helpers.js';

let env;
beforeEach(() => { env = makeEnv(); });
afterEach(() => { ctx.icons = null; env.dispose(); });

const bitmap = { width: 128, height: 128 };
const tick = () => new Promise((r) => setTimeout(r, 0));

/** A renderer fake that records registered textures, and a loader whose answers the test controls per URL. */
function makeStore({ files = {}, origin = '', maxInFlight = 4 } = {}) {
    const registered = new Map();
    const requested = [];
    const renderer = { registerTexture: (id, src, opts) => { registered.set(id, { src, opts }); } };
    const loadImage = async (url) => {
        requested.push(url);
        if (!(url in files)) throw new Error(`HTTP 404 for ${url}`);
        return files[url];
    };
    const store = new IconStore({ renderer, origin, loadImage, maxInFlight });
    return { store, registered, requested };
}

describe('IconStore', () => {
    it('loads /icons/items/<id>.png once, registers it as frame icon:<id> and announces it', async () => {
        const { store, registered, requested } = makeStore({ files: { '/icons/items/iron_sword.png': bitmap } });
        const seen = [];
        store.on('loaded', (k) => seen.push(k));
        let waited = 0;
        expect(store.frameFor('iron_sword')).toBe(null); // not there yet: the load starts
        store.onLoaded('iron_sword', () => { waited++; });
        expect(store.status('iron_sword')).toBe('loading');
        expect(store.frameFor('iron_sword')).toBe(null);
        await tick();
        expect(store.status('iron_sword')).toBe('ready');
        expect(store.frameFor('iron_sword')).toBe(iconFrameId('iron_sword'));
        expect(registered.has('icon:iron_sword')).toBe(true);
        expect(store.bitmap('iron_sword')).toBe(bitmap);
        expect(requested).toEqual(['/icons/items/iron_sword.png']); // asked for once, however many times it is looked up
        expect(seen).toEqual(['iron_sword']);
        expect(waited).toBe(1);
    });

    it('resolves the path against the static origin', async () => {
        const { store, requested } = makeStore({ origin: 'http://static.host/', files: { 'http://static.host/icons/items/a.png': bitmap } });
        store.frameFor('a');
        await tick();
        expect(requested).toEqual(['http://static.host/icons/items/a.png']);
        expect(store.status('a')).toBe('ready');
    });

    it('remembers a missing file for the session and never retries it', async () => {
        const { store, requested } = makeStore();
        store.frameFor('nothing_yet');
        await tick();
        expect(store.status('nothing_yet')).toBe('missing');
        expect(store.frameFor('nothing_yet')).toBe(null);
        expect(requested).toHaveLength(1);
    });

    it('runs at most maxInFlight fetches at a time and ignores an empty key', async () => {
        const files = {};
        for (const k of ['a', 'b', 'c', 'd', 'e']) files[`/icons/items/${k}.png`] = bitmap;
        const { store, requested } = makeStore({ files, maxInFlight: 2 });
        for (const k of ['a', 'b', 'c', 'd', 'e']) store.frameFor(k);
        expect(requested).toHaveLength(2);
        await tick();
        await tick();
        await tick();
        expect(requested).toHaveLength(5);
        expect(store.frameFor('')).toBe(null);
        expect(store.status('')).toBe('none');
    });
});

describe('ItemIcon', () => {
    const sword = { name: 'Iron Sword', icon: 'iron_sword', equipSlot: 'Weapon' };

    it('draws a letter tile in the category colour while there is no picture, never an emoji', () => {
        const icon = new ItemIcon({ item: { name: 'Health Potion', icon: 'health_potion', use: { healHp: 5 } }, size: 40 });
        expect(icon.placeholder).toBe(true);
        expect(icon.tile.visible).toBe(true);
        expect(icon.letter.text).toBe('H');
        expect(icon.tile.style.border).toBe(0x7fbf7f); // consumable: green
        expect(new ItemIcon({ item: sword, size: 40 }).tile.style.border).toBe(0xd08a5a); // weapon: copper
        expect(new ItemIcon({ item: { name: 'Wood Log' }, size: 40 }).tile.style.border).toBe(0xb7ac8f); // material
    });

    it('swaps the tile for the picture when the store has loaded it', async () => {
        const { store } = makeStore({ files: { '/icons/items/iron_sword.png': bitmap } });
        ctx.icons = store;
        const icon = new ItemIcon({ item: sword, size: 40 });
        expect(icon.placeholder).toBe(true);
        await tick();
        expect(icon.placeholder).toBe(false);
        expect(icon.sprite.visible).toBe(true);
        expect(icon.tile.visible).toBe(false);
    });

    it('fills the whole square (no padding) and clips the picture with a rounded mask', async () => {
        const { store } = makeStore({ files: { '/icons/items/iron_sword.png': bitmap } });
        ctx.icons = store;
        const icon = new ItemIcon({ item: sword, size: 40, radius: 5 });
        await tick();
        const sprite = icon.sprite;
        const rec = ctx.registry.frame(iconFrameId('iron_sword'));
        expect(rec.w * sprite.scale.x).toBeGreaterThanOrEqual(40 - 1e-6); // covers the square, not the padded 76 % of it
        expect(rec.h * sprite.scale.y).toBeGreaterThanOrEqual(40 - 1e-6);
        expect(sprite.position.x).toBeLessThanOrEqual(1e-6);
        expect(icon.radius).toBe(5);
        expect(sprite.mask).toBe(icon._mask); // the rounded corner clips the picture
    });

    it('stays a tile for an item without an icon id or whose file does not exist', async () => {
        const { store, requested } = makeStore();
        ctx.icons = store;
        const none = new ItemIcon({ item: { name: 'Mystery' }, size: 40 });
        const gone = new ItemIcon({ item: { name: 'Gone', icon: 'gone' }, size: 40 });
        await tick();
        expect(none.placeholder).toBe(true);
        expect(gone.placeholder).toBe(true);
        expect(requested).toEqual(['/icons/items/gone.png']); // no id, no request
    });

    it('setItem shows another item and stops following the old picture', async () => {
        const { store } = makeStore({ files: { '/icons/items/iron_sword.png': bitmap } });
        ctx.icons = store;
        const icon = new ItemIcon({ item: sword, size: 40 });
        icon.setItem({ name: 'Wood Log' });
        await tick();
        expect(icon.placeholder).toBe(true); // the sword arriving must not repaint the log
        expect(icon.letter.text).toBe('W');
        icon.destroy();
    });
});

