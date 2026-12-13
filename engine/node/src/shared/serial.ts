/**
 * Wraps `load` so it never runs twice at once. A call while one is in flight only marks it dirty;
 * when the run finishes, one more run follows (however many calls came in meanwhile).
 * The returned promise settles when the caller's call has been served.
 */
export function serial(load: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let dirty = false;
  return () => {
    if (running) {
      dirty = true;
      return running;
    }
    running = (async () => {
      do {
        dirty = false;
        try {
          await load();
        } catch (e) {
          console.error(e);
        }
      } while (dirty);
      running = null;
    })();
    return running;
  };
}
