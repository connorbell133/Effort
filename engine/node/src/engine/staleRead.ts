/**
 * A keyed read that answers from its last result while it reads again. A plain session's Board has no Live loop to
 * keep it observed, so every `board` used to run a whole collect (git, gh, Linear): seconds before a dashboard showed
 * anything. With this, only the first read of a key waits. Later reads return the last snapshot at once and start one
 * shared read; that read publishes its changes as Board patches, which the clients already apply.
 *
 * A read that fails forgets the key, so the next caller waits for a fresh read and sees its error.
 */
export function staleWhileReading<T>() {
  const last = new Map<string, T>();
  const reading = new Map<string, Promise<T>>();
  return (key: string, read: () => Promise<T>): Promise<T> => {
    let pending = reading.get(key);
    if (!pending) {
      pending = read()
        .then((value) => (last.set(key, value), value), (error) => { last.delete(key); throw error; })
        .finally(() => reading.delete(key));
      reading.set(key, pending);
    }
    if (!last.has(key)) return pending;
    pending.catch(() => {}); // nobody awaits this read: its failure only forgets the key
    return Promise.resolve(last.get(key)!);
  };
}
