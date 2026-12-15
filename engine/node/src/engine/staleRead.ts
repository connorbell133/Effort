/**
 * A keyed read that answers from its last result while it reads again, if that result is at most `maxAgeMs` old. A
 * plain session's Board has no Live loop to keep it observed, so every `board` used to run a whole collect (git, gh,
 * Linear): seconds before a dashboard showed anything. With this, a read soon after another returns the last snapshot
 * at once and starts one shared read; that read publishes its changes as Board patches, which the clients apply. An
 * older result is not served: the caller waits for the fresh read, so a one-shot reader (CLI `inbox`, `board --json`)
 * is never further behind than a Live effort's own recompute interval.
 *
 * A read that fails forgets the key, so the next caller waits for a fresh read and sees its error.
 */
export function staleWhileReading<T>(now: () => number = Date.now) {
  const last = new Map<string, { value: T; at: number }>();
  const reading = new Map<string, Promise<T>>();
  return (key: string, read: () => Promise<T>, maxAgeMs: number): Promise<T> => {
    let pending = reading.get(key);
    if (!pending) {
      const started = now();
      pending = read()
        .then((value) => (last.set(key, { value, at: started }), value), (error) => { last.delete(key); throw error; })
        .finally(() => reading.delete(key));
      reading.set(key, pending);
    }
    const cached = last.get(key);
    if (!cached || now() - cached.at > maxAgeMs) return pending;
    pending.catch(() => {}); // nobody awaits this read: its failure only forgets the key
    return Promise.resolve(cached.value);
  };
}
