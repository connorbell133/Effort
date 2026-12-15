/**
 * The last value of each named load, for a screen that mounts again: closing Settings goes back to the page that
 * opened it, which shows these at once while it loads afresh. The oldest name goes first past `max`.
 */
export function keptValues(max = 64) {
  const values = new Map<string, unknown>();
  return {
    has: (name: string) => values.has(name),
    get: <T>(name: string) => values.get(name) as T,
    set(name: string, value: unknown) {
      values.delete(name);
      values.set(name, value);
      if (values.size > max) values.delete(values.keys().next().value!);
    },
  };
}
