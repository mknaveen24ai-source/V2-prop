export class AccountCommandSerializer {
  readonly #tails = new Map<string, Promise<void>>();

  run<Result>(accountId: string, operation: () => Promise<Result>): Promise<Result> {
    const previous = this.#tails.get(accountId) ?? Promise.resolve();
    const result = previous.then(operation, operation);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.#tails.set(accountId, tail);
    void tail.finally(() => {
      if (this.#tails.get(accountId) === tail) this.#tails.delete(accountId);
    });
    return result;
  }
}
