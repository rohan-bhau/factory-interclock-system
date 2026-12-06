// Serializes all state-mutating work per junction while allowing independent junctions to run concurrently.
export class JunctionActorManager {
  private readonly tails = new Map<string, Promise<unknown>>();
  private readonly pendingCounts = new Map<string, number>();

  enqueue<T>(junctionId: string, task: () => Promise<T>): Promise<T> {
    const currentCount = this.pendingCounts.get(junctionId) ?? 0;
    this.pendingCounts.set(junctionId, currentCount + 1);

    const previous = this.tails.get(junctionId) ?? Promise.resolve();

    const runPromise = previous
      .catch(() => undefined)
      .then(() => task());

    const tail = runPromise
      .catch(() => undefined)
      .finally(() => {
        const remaining = (this.pendingCounts.get(junctionId) ?? 1) - 1;
        if (remaining <= 0) {
          this.pendingCounts.delete(junctionId);
          if (this.tails.get(junctionId) === tail) {
            this.tails.delete(junctionId);
          }
        } else {
          this.pendingCounts.set(junctionId, remaining);
        }
      });

    this.tails.set(junctionId, tail);
    return runPromise;
  }

  getQueueDepth(junctionId: string): number {
    return this.pendingCounts.get(junctionId) ?? 0;
  }
}
