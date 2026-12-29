import { randomUUID } from 'node:crypto';

// MCP clients abort slow tool calls, so work runs as a job: a call waits a short
// while and, if the job is still running, returns its id for check_job.
export class Jobs {
  #jobs = new Map();

  start(kind, label, run) {
    const job = { id: randomUUID().slice(0, 8), kind, label, state: 'running', started: Date.now() };
    job.done = run().then(
      (result) => Object.assign(job, { state: 'completed', result, ended: Date.now() }),
      (error) => Object.assign(job, { state: 'failed', error: error.message, ended: Date.now() }),
    );
    this.#jobs.set(job.id, job);
    for (const [id, old] of this.#jobs) {
      if (this.#jobs.size <= 50) break;
      if (old.state !== 'running') this.#jobs.delete(id);
    }
    return job;
  }

  get(id) {
    return this.#jobs.get(id);
  }

  list() {
    return [...this.#jobs.values()];
  }

  async wait(job, ms) {
    let timer;
    await Promise.race([job.done, new Promise((r) => (timer = setTimeout(r, ms)))]);
    clearTimeout(timer);
    return job;
  }
}
