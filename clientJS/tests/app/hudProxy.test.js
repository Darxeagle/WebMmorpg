import { describe, it, expect } from 'vitest';
import { Emitter } from '../../src/core/emitter.js';
import { createHudProxy } from '../../src/app/hudProxy.js';

function fakeGuiHud() {
    const calls = [];
    return {
        calls,
        events: new Emitter(),
        banner: { show: (t) => calls.push(['banner.show', t]), hide: () => calls.push(['banner.hide']) },
        setActive: (b) => calls.push(['setActive', b]),
        showNotice: (t) => calls.push(['showNotice', t]),
        flash: (t) => calls.push(['flash', t]),
    };
}

describe('createHudProxy', () => {
    it('remembers the active flag and the notice and applies them when the gui HUD attaches', () => {
        const proxy = createHudProxy();
        proxy.setActive(true);
        proxy.showNotice('Entering...');
        expect(proxy.isActive()).toBe(true);
        expect(proxy.hasGui()).toBe(false);
        const gui = fakeGuiHud();
        proxy.attach(gui);
        expect(proxy.hasGui()).toBe(true);
        expect(gui.calls).toEqual([['setActive', true], ['showNotice', 'Entering...']]);
        proxy.setActive(false);
        proxy.flash('Not enough mana');
        expect(gui.calls.slice(2)).toEqual([['setActive', false], ['flash', 'Not enough mana']]);
    });

    it('re-emits the HUD events that app.js handles, and stops after detach', () => {
        const proxy = createHudProxy();
        const gui = fakeGuiHud();
        proxy.attach(gui);
        const seen = [];
        for (const name of ['logout', 'switch_character', 'link_account', 'openWindow']) proxy.events.on(name, (...a) => seen.push([name, ...a]));
        gui.events.emit('logout');
        gui.events.emit('switch_character');
        gui.events.emit('link_account');
        gui.events.emit('openWindow', 'inventory');
        expect(seen).toEqual([['logout'], ['switch_character'], ['link_account'], ['openWindow', 'inventory']]);
        proxy.detach(gui);
        expect(proxy.hasGui()).toBe(false);
        gui.events.emit('logout');
        expect(seen.length).toBe(4);
    });

    it('the banner goes to the canvas only while a gui HUD is attached', () => {
        const proxy = createHudProxy();
        expect(proxy.showBanner()).toBe(false);
        expect(proxy.hideBanner()).toBe(false);
        const gui = fakeGuiHud();
        proxy.attach(gui);
        expect(proxy.showBanner('Offline')).toBe(true);
        expect(proxy.hideBanner()).toBe(true);
        expect(gui.calls.filter((c) => c[0].startsWith('banner'))).toEqual([['banner.show', 'Offline'], ['banner.hide']]);
    });

    it('detaching a HUD that is not the attached one changes nothing; attaching another replaces the first', () => {
        const proxy = createHudProxy();
        const a = fakeGuiHud();
        const b = fakeGuiHud();
        proxy.attach(a);
        proxy.detach(b);
        expect(proxy.hasGui()).toBe(true);
        proxy.attach(b);
        const seen = [];
        proxy.events.on('logout', () => seen.push('x'));
        a.events.emit('logout');
        expect(seen).toEqual([]);
        b.events.emit('logout');
        expect(seen).toEqual(['x']);
    });
});
