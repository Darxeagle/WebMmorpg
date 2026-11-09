import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createQuestTracker } from '../../../src/gui/hud/questTracker.js';
import { REPEATABLE_TAG } from '../../../src/logic/questObjectiveText.js';
import { makeHudEnv } from './hudEnv.js';

let env;
beforeEach(() => { env = makeHudEnv(); });
afterEach(() => env.dispose());

describe('quest tracker repeatable tag', () => {
    const quest = (id, name, extra = {}) => ({ questId: id, name, state: 'Active', progress: 0, target: 3, objectiveKind: 'Kill', objectiveTargetName: 'Wolf', ...extra });

    it('a repeatable quest shows the tag under its name; a plain one does not, and an entry reused for a plain quest hides it', () => {
        const tracker = createQuestTracker({ state: env.state });
        env.state.quest.setLog({ quests: [quest(1, 'Bounty', { repeatable: true }), quest(2, 'Plain')] });
        expect(tracker.entries.map((e) => e.qtag.visible)).toEqual([true, false]);
        expect(tracker.entries[0].qtag.text).toBe(REPEATABLE_TAG);
        env.state.quest.setLog({ quests: [quest(2, 'Plain')] });
        expect(tracker.entries[0].qtag.visible).toBe(false);
        tracker.dispose();
    });
});
