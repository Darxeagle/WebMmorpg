// JobQueue: runs async jobs first-in-first-out with at most `maxInFlight` of them running at a time. The shared half of the image loaders
// (world/art.js ArtStore for the token art, gui/render/iconStore.js IconStore for the item icons): they decide WHAT to fetch and what a result
// means (retry, missing, waiters); this decides WHEN, so a screen full of new things cannot open dozens of requests at once.
//
//   const jobs = new JobQueue({ maxInFlight: 3 });
//   jobs.add(() => fetchBitmap(url).then(done, failed));   a job is a function that returns a promise (or a value); it is called as soon as a slot is free
//   jobs.inFlight / jobs.queued                            the jobs running / still waiting
//   jobs.clear()                                           drops the waiting jobs (the running ones finish); after dispose() nothing new starts
// A job that rejects is the caller's to handle (put the try/catch or the rejection handler inside the job); the queue only frees the slot.

export class JobQueue {
    constructor({ maxInFlight = 4 } = {}) {
        this.maxInFlight = maxInFlight;
        this._queue = [];
        this._inFlight = 0;
        this._disposed = false;
    }

    get inFlight() { return this._inFlight; }
    get queued() { return this._queue.length; }

    add(job) {
        if (this._disposed) return;
        this._queue.push(job);
        this._pump();
    }

    clear() {
        this._queue.length = 0;
    }

    dispose() {
        this._disposed = true;
        this.clear();
    }

    _pump() {
        while (!this._disposed && this._inFlight < this.maxInFlight && this._queue.length > 0) {
            const job = this._queue.shift();
            this._inFlight++;
            // The job starts right away (synchronously inside add()); one that throws is a rejection, not a crash of the caller.
            let running;
            try {
                running = Promise.resolve(job());
            } catch (err) {
                running = Promise.reject(err);
            }
            running.finally(() => {
                this._inFlight--;
                this._pump();
            });
        }
    }
}
