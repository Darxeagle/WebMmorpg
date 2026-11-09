import { describe, it, expect } from 'vitest';
import { isMobileDevice, detectMobile } from '../../src/core/device.js';

describe('isMobileDevice', () => {
    it('phones and tablets by user agent, a touch laptop stays a PC', () => {
        expect(isMobileDevice({ userAgent: 'Mozilla/5.0 (Linux; Android 13)' })).toBe(true);
        expect(isMobileDevice({ userAgent: 'iPhone' })).toBe(true);
        expect(isMobileDevice({ userAgent: 'Macintosh', maxTouchPoints: 5 })).toBe(true); // iPadOS in desktop mode
        expect(isMobileDevice({ userAgent: 'Macintosh', maxTouchPoints: 0 })).toBe(false);
        expect(isMobileDevice({ userAgent: 'Windows NT', maxTouchPoints: 10 })).toBe(false);
    });

    it('Telegram names its platform and that wins over the user agent', () => {
        expect(isMobileDevice({ tgPlatform: 'android' })).toBe(true);
        expect(isMobileDevice({ tgPlatform: 'android_x' })).toBe(true);
        expect(isMobileDevice({ tgPlatform: 'ios' })).toBe(true);
        for (const p of ['tdesktop', 'macos', 'weba', 'webk', 'webz', 'unigram']) expect(isMobileDevice({ tgPlatform: p })).toBe(false);
        expect(isMobileDevice({ tgPlatform: 'tdesktop', userAgent: 'Android' })).toBe(false);
        expect(isMobileDevice({ tgPlatform: 'unknown', userAgent: 'iPhone' })).toBe(true); // an unknown platform falls back to the user agent
    });

    it('?phone=1 / ?phone=0 force the answer', () => {
        expect(isMobileDevice({ userAgent: 'Windows NT', phoneParam: '1' })).toBe(true);
        expect(isMobileDevice({ tgPlatform: 'ios', phoneParam: '0' })).toBe(false);
    });
});

describe('detectMobile', () => {
    it('reads the window, the Telegram platform and the query; never throws', () => {
        expect(detectMobile({ navigator: { userAgent: 'Android' } })).toBe(true);
        expect(detectMobile({ navigator: { userAgent: 'Windows NT' }, Telegram: { WebApp: { platform: 'ios' } } })).toBe(true);
        expect(detectMobile({ navigator: { userAgent: 'Windows NT' } }, { phone: '1' })).toBe(true);
        expect(detectMobile({ navigator: { userAgent: 'Android' } }, { phone: '0' })).toBe(false);
        expect(detectMobile(undefined)).toBe(false);
        expect(detectMobile(null, null)).toBe(false);
    });
});
