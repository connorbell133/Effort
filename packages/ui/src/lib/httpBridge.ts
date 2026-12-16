import type { Bridge, Patch } from "../shared/effort.ts";
import { showBridgeStatus, type BridgeStatus } from "./bridgeStatus.ts";
import { browserFeedEnv, eventFeed, type FeedEnv } from "./eventFeed.ts";

export type { BridgeStatus } from "./bridgeStatus.ts";

/** Waits between discovery attempts while the host does not answer. */
export const DISCOVERY_RETRY_MS = [1000, 2000, 4000, 8000, 15000];

/** Sample data is shown only on purpose: a page opened with `?sample`. Never as a fallback for a host that did not answer. */
export const sampleRequested = (): boolean =>
  typeof location !== "undefined" && new URLSearchParams(location.search).has("sample");

type Found = { names: string[]; settingsWrites?: "scoped"; localOnly?: readonly string[] } | { absent: true } | { error: string };

/**
 * One look at the page's origin. Only an answer can say there is no bridge here (a 404, or the SPA fallback's HTML):
 * no answer, a slow one or a server error says only that the host is not answering yet.
 */
async function discover(): Promise<Found> {
  // /bridge/info says what the host's bridge does with what it lists (settingsWrites, localOnly); an older host answers without it.
  const info: Promise<{ settingsWrites?: unknown; localOnly?: unknown }> = fetch("/bridge/info")
    .then(async (res) => (res.ok ? await res.json() : {}))
    .catch(() => ({}));
  let res: Response;
  try {
    res = await fetch("/bridge");
  } catch (e) {
    return { error: `The Effort host did not answer: ${(e as Error)?.message ?? e}` };
  }
  if (res.status === 401) return { error: "This host asks for its bridge password. Reload the page to sign in." };
  if (res.status >= 500 || res.status === 408 || res.status === 429) return { error: `The Effort host answered HTTP ${res.status}.` };
  if (!res.ok) return { absent: true };
  let names: unknown;
  try {
    names = await res.json(); // the SPA fallback's HTML throws here: no bridge
  } catch {
    return { absent: true };
  }
  if (!Array.isArray(names)) return { absent: true };
  const localOnly = localOnlyFrom((await info).localOnly);
  return { names, ...((await info).settingsWrites === "scoped" ? { settingsWrites: "scoped" as const } : {}), ...(localOnly ? { localOnly } : {}) };
}

/** /bridge/info's `localOnly`: method names, or nothing from a bridge that does not say. */
export const localOnlyFrom = (value: unknown): readonly string[] | undefined =>
  Array.isArray(value) ? value.filter((m): m is string => typeof m === "string") : undefined;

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

/**
 * In a browser with no preload (another device, through `tailscale serve` and the dev server's /bridge proxy): the
 * host's HTTP bridge, with the methods it lists. It keeps trying while the host does not answer, and says so through
 * `onStatus`. null only when the page has no bridge at all, or `?sample` asked for sample data instead.
 */
export async function httpBridge(onStatus: (status: BridgeStatus) => void = showBridgeStatus, feedEnv?: () => FeedEnv): Promise<Bridge | null> {
  if (sampleRequested()) return null;
  let found: Found;
  for (let attempt = 0; ; attempt++) {
    onStatus({ state: "connecting" });
    found = await discover();
    if (!("error" in found)) break;
    const wait = DISCOVERY_RETRY_MS[Math.min(attempt, DISCOVERY_RETRY_MS.length - 1)]!;
    const { error } = found;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, wait);
      onStatus({ state: "unreachable", error, retryInMs: wait, retry: () => { clearTimeout(timer); resolve(); } });
    });
  }
  if ("absent" in found) {
    onStatus({ state: "absent" });
    return null;
  }
  onStatus({ state: "connected" });
  const { names, settingsWrites, localOnly } = found;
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
  // One event stream for the whole browser (eventFeed.ts): every tab and subscriber shares it. It carries serve's patches too.
  const subs = new Set<Parameters<Bridge["onChange"]>[0]>();
  const patchSubs = new Set<(p: Patch) => void>();
  let feed: ReturnType<typeof eventFeed> | null = null;
  const events = () => feed ??= eventFeed(
    "/bridge/events",
    (data) => {
      const m = JSON.parse(data);
      if (m.patch) patchSubs.forEach((s) => s(m.patch));
      else subs.forEach((s) => s(m));
    },
    // Events may have been missed (a reconnect, another tab's stream handed over, a page back in view): refetch ({}).
    () => subs.forEach((s) => s({})),
    (feedEnv ?? browserFeedEnv)(),
  );
  const subscribe = <T>(listeners: Set<T>, cb: T) => {
    listeners.add(cb);
    events().join();
    return () => {
      listeners.delete(cb);
      if (!subs.size && !patchSubs.size) events().leave();
    };
  };
  return {
    ...Object.fromEntries(names.map((n) => [n, call(n)])),
    ...(settingsWrites ? { settingsWrites } : {}),
    ...(localOnly ? { localOnly } : {}),
    onChange: cb => subscribe(subs, cb),
    onPatch: cb => subscribe(patchSubs, cb),
  } as Bridge;
}
