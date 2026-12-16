import type { Bridge, Patch } from "../shared/effort.ts";

/**
 * In a browser with no preload (another device, through `tailscale serve` and the dev server's /bridge proxy): the
 * main process's HTTP bridge, with the methods it lists. null when it does not answer.
 */
/**
 * A call's arguments as JSON sends them. An optional argument left out is `undefined`, which JSON writes as null, and the
 * host checks null as a value: the trailing ones are dropped, so `f(a, b, undefined)` arrives as `f(a, b)` as it does over
 * desktop IPC.
 */
export function wireArgs(args: readonly unknown[]): unknown[] {
  let end = args.length;
  while (end > 0 && args[end - 1] === undefined) end--;
  return args.slice(0, end);
}

export async function httpBridge(): Promise<Bridge | null> {
  try {
    // /bridge/info says what the host's bridge does with what it lists (settingsWrites); an older host answers without it.
    type Info = { settingsWrites?: unknown };
    const info: Promise<Info> = fetch("/bridge/info", { signal: AbortSignal.timeout(3000) })
      .then(async (res) => (res.ok ? ((await res.json()) as Info) : {}))
      .catch(() => ({}));
    const r = await fetch("/bridge", { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return null;
    const names: string[] = await r.json(); // the SPA fallback's HTML throws here: no bridge
    const settingsWrites = (await info).settingsWrites === "scoped" ? ("scoped" as const) : undefined;
    const call = (name: string) => async (...args: unknown[]) => {
      const res = await fetch(`/bridge/${name}`, {
        method: "POST",
        headers: { "content-type": "application/json" }, // the server refuses anything else (CSRF)
        body: JSON.stringify(wireArgs(args)),
      });
      const out = await res.json();
      // The host's password changed, or this browser was signed out: the page itself is the sign-in page now.
      if (res.status === 401 && out?.auth) location.reload();
      // The code says what kind of failure it is (not_found, engine_stopped, …), for screens that name the cause.
      if (!res.ok) throw Object.assign(new Error(out?.error ?? `${name}: HTTP ${res.status}`), typeof out?.code === "string" ? { code: out.code } : {});
      return out;
    };
    // One event stream for every subscriber: browsers allow few connections per origin. It carries serve's patches too.
    const subs = new Set<Parameters<Bridge["onChange"]>[0]>();
    const patchSubs = new Set<(p: Patch) => void>();
    let stream: EventSource | null = null;
    // iOS Safari drops the stream while the tab is in the background or the phone is locked, and events missed
    // meanwhile are gone: on a reconnect, and whenever the page comes back into view, refetch what is shown ({}).
    const resync = () => subs.forEach((s) => s({}));
    const open = () => {
      let opened = false;
      stream = Object.assign(new EventSource("/bridge/events"), {
        onmessage: (e: MessageEvent) => {
          const m = JSON.parse(e.data);
          if (m.patch) patchSubs.forEach((s) => s(m.patch));
          else subs.forEach((s) => s(m));
        },
        onopen: () => (opened ? resync() : (opened = true)),
      });
    };
    const visible = () => {
      if (document.visibilityState !== "visible") return;
      if (!stream || stream.readyState === EventSource.CLOSED) open();
      resync();
    };
    const subscribe = <T>(listeners: Set<T>, cb: T) => {
      listeners.add(cb);
      if (!stream) {
        open();
        document.addEventListener("visibilitychange", visible);
      }
      return () => {
        listeners.delete(cb);
        if (!subs.size && !patchSubs.size) {
          stream?.close();
          stream = null;
          document.removeEventListener("visibilitychange", visible);
        }
      };
    };
    return {
      ...Object.fromEntries(names.map((n) => [n, call(n)])),
      ...(settingsWrites ? { settingsWrites } : {}),
      onChange: cb => subscribe(subs, cb),
      onPatch: cb => subscribe(patchSubs, cb),
    } as Bridge;
  } catch {
    return null;
  }
}
