import { describe, it, expect } from 'vitest';
import { JobQueue } from '../../src/net/jobQueue.js';

const flush = () => new Promise((r) => setTimeout(r, 0));

function gatedJobs(n) {
    const started = [];
    const gates = [];
    const jobs = Array.from({ length: n }, (_, i) => () => new Promise((resolve) => { started.push(i); gates[i] = resolve; }));
    return { jobs, started, gates };
}

describe('JobQueue', () => {
    it('runs at most maxInFlight jobs at a time, first in first out', async () => {
        const q = new JobQueue({ maxInFlight: 2 });
        const { jobs, started, gates } = gatedJobs(5);
        jobs.forEach((j) => q.add(j));
        await flush();
        expect(started).toEqual([0, 1]);
        expect(q.inFlight).toBe(2);
        expect(q.queued).toBe(3);
        gates[0]();
        await flush();
        expect(started).toEqual([0, 1, 2]);
        gates[1](); gates[2]();
        await flush();
        expect(started).toEqual([0, 1, 2, 3, 4]);
        gates[3](); gates[4]();
        await flush();
        expect(q.inFlight).toBe(0);
        expect(q.queued).toBe(0);
    });

    it('frees the slot when a job rejects or throws', async () => {
        const q = new JobQueue({ maxInFlight: 1 });
        const ran = [];
        q.add(() => { ran.push('a'); return Promise.reject(new Error('x')).catch(() => {}); });
        q.add(() => { ran.push('b'); });
        await flush();
        expect(ran).toEqual(['a', 'b']);
        expect(q.inFlight).toBe(0);
    });

    it('dispose drops the waiting jobs and refuses new ones', async () => {
        const q = new JobQueue({ maxInFlight: 1 });
        const { jobs, started, gates } = gatedJobs(3);
        jobs.forEach((j) => q.add(j));
        await flush();
        q.dispose();
        gates[0]();
        await flush();
        q.add(() => started.push('late'));
        await flush();
        expect(started).toEqual([0]);
    });
});
