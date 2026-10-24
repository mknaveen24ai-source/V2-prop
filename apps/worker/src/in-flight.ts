/**
 * R-03: remembers the jobs a Worker class has running so `stop()` can wait for them. A tracked
 * promise is forgotten once it settles; `drain()` never rejects, whatever the jobs did.
 */
export class InFlightTracker {
  readonly #active = new Set<Promise<unknown>>();

  get size(): number {
    return this.#active.size;
  }

  track<T>(operation: Promise<T>): Promise<T> {
    this.#active.add(operation);
    const forget = (): void => {
      this.#active.delete(operation);
    };
    operation.then(forget, forget);
    return operation;
  }

  /** Resolves once every job that was running (or starts while draining) has settled. */
  async drain(): Promise<void> {
    while (this.#active.size > 0) {
      await Promise.allSettled([...this.#active]);
    }
  }
}
