import { describe, it, expect } from 'vitest';
import {
    telegramFailureText, connectFailureText, claimDecision, telegramInitDataToUse, directEntryId, defaultControlScheme, safeLocalStorage,
    offlineText,
} from '../../src/app/appFlow.js';

describe('telegramFailureText (app.gd telegram_failure_text)', () => {
    it('maps the statuses', () => {
        expect(telegramFailureText(0)).toBe(offlineText());
        expect(telegramFailureText(503)).toContain('not set up');
        expect(telegramFailureText(401)).toContain('refused');
        expect(telegramFailureText(500, 'boom')).toBe('Telegram login failed (boom). Use email or guest.');
        expect(telegramFailureText(500, '')).toBe('Telegram login failed (error 500). Use email or guest.');
    });
});

describe('connectFailureText', () => {
    it('is friendly for unreachable and verbatim for a rejection', () => {
        expect(connectFailureText('x', true)).toBe(offlineText());
        expect(connectFailureText('Invalid session', false)).toBe('Invalid session');
    });
});

describe('claimDecision', () => {
    it('asks for confirmation only for "switched"', () => {
        const d = claimDecision({ outcome: 'switched', guestCharacterCount: 3 });
        expect(d.confirm).toBe(true);
        expect(d.confirmText).toBe('You have 3 guest characters that will be left behind if you switch accounts. Continue?');
        expect(claimDecision({ outcome: 'switched', guestCharacterCount: 1 }).confirmText).toContain('You have 1 guest character that');
        expect(claimDecision({ outcome: 'merged', guestCharacterCount: 1 }).confirm).toBe(false);
        expect(claimDecision({ outcome: '' }).confirm).toBe(false);
    });
});

describe('telegramInitDataToUse', () => {
    it('is empty when autologin is off', () => {
        expect(telegramInitDataToUse({ telegramAutologin: true }, 'abc')).toBe('abc');
        expect(telegramInitDataToUse({ telegramAutologin: false }, 'abc')).toBe('');
        expect(telegramInitDataToUse({ telegramAutologin: true }, undefined)).toBe('');
    });
});

describe('directEntryId (the bot\'s ?enter=1)', () => {
    const one = [{ id: 7, name: 'Hero', level: 3 }];
    const two = [...one, { id: 8, name: 'Other', level: 1 }];

    it('enters the only character when the flag is up and nothing was entered yet', () => {
        expect(directEntryId({ flag: true, entered: false, characters: one })).toBe(7);
        expect(directEntryId({ flag: true, entered: false, characters: [{ id: '9' }] })).toBe(9); // ids are read like everywhere on the wire
    });

    it('shows the lobby without the flag', () => {
        expect(directEntryId({ flag: false, entered: false, characters: one })).toBe(null);
    });

    it('shows the lobby with no character (create one) or several (choose one)', () => {
        expect(directEntryId({ flag: true, entered: false, characters: [] })).toBe(null);
        expect(directEntryId({ flag: true, entered: false, characters: two })).toBe(null);
    });

    it('ignores the flag once a character was entered in this page life', () => {
        expect(directEntryId({ flag: true, entered: true, characters: one })).toBe(null);
    });

    it('never enters on a malformed list or id', () => {
        expect(directEntryId({ flag: true, entered: false, characters: undefined })).toBe(null);
        expect(directEntryId({ flag: true, entered: false, characters: [{}] })).toBe(null);
        expect(directEntryId({ flag: true, entered: false, characters: [null] })).toBe(null);
    });
});

describe('defaultControlScheme', () => {
    it('is the stick on phones and tablets only', () => {
        expect(defaultControlScheme({ userAgent: 'Mozilla/5.0 (Linux; Android 13)' })).toBe('joystick');
        expect(defaultControlScheme({ userAgent: 'iPhone' })).toBe('joystick');
        expect(defaultControlScheme({ tgPlatform: 'ios' })).toBe('joystick');
        expect(defaultControlScheme({ userAgent: 'Macintosh', maxTouchPoints: 5 })).toBe('joystick');
        expect(defaultControlScheme({ userAgent: 'Windows NT', maxTouchPoints: 10 })).toBe('mouse');
        expect(defaultControlScheme({ userAgent: 'Macintosh', maxTouchPoints: 0 })).toBe('mouse');
    });
});

describe('safeLocalStorage', () => {
    it('never throws', () => {
        const s = safeLocalStorage({ get localStorage() { throw new Error('blocked'); } });
        expect(s.getItem('a')).toBe(null);
        expect(() => s.setItem('a', 'b')).not.toThrow();
    });
});
