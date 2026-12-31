/**
 * Whether this host's engine can answer, as the HTTP bridge tells a browser (EFT-277, EFT-278).
 *
 * The gateway's SDK client knows the engine's connection state, but a browser only sees what the bridge answers. A
 * read that waits for the engine answers 202 with no body ("not loaded yet, a change event follows"), which is right
 * for the second or so an engine takes to start and wrong for an engine that is not running: the browser then waits
 * for an event that never comes. So the bridge keeps 202 for a short start grace only, and after it answers with a
 * typed 503 that names the cause. Every screen shows that one message, and the Team Lead page names it too.
 */

/** The SDK's view of its link (client-ts ConnectionState). */
export type EngineLink = "disconnected" | "rex-down" | "ready";
/** What the bridge says about this host's engine. */
export type EngineAvailability = "ready" | "starting" | "stopped" | "rex-down";

/** How long a lost or not yet found engine counts as starting. The desktop restarts its engine within a second. */
export const ENGINE_START_GRACE_MS = 5000;

export const HOST_UNAVAILABLE_CODES = [
  "engine_starting", "engine_stopped", "rex_unavailable", "engine_unresponsive", "host_unreachable",
] as const;
export type HostUnavailableCode = typeof HOST_UNAVAILABLE_CODES[number];
/**
 * Why a host could not answer: its engine's state, or for one call, an engine that took the request and never
 * answered (frozen, asleep, overloaded) or another host that could not be reached. Each is a 503 with its code,
 * never a 500, which is left for a request that failed on a host that answered (EFT-302).
 */
export type UnavailableCause = Exclude<EngineAvailability, "ready"> | "unresponsive" | "unreachable";

const messages: Record<UnavailableCause, { code: HostUnavailableCode; message: string }> = {
  starting: { code: "engine_starting", message: "The Effort engine on this host is starting. Try again in a moment." },
  stopped: {
    code: "engine_stopped",
    message: "The Effort engine on this host is not running. Open the Effort app on this host, or run `rex-effort serve --install` to keep it running, then retry.",
  },
  "rex-down": { code: "rex_unavailable", message: "The Effort engine on this host can't reach Rex. Open Rex on this host, then retry." },
  unresponsive: {
    code: "engine_unresponsive",
    message: "The Effort engine on this host did not answer in time: it may be busy or asleep. If you asked for a change, check the Board before retrying.",
  },
  unreachable: { code: "host_unreachable", message: "That host is not reachable. Check that it is on and Effort is running there, then retry." },
};

/** A call this host can't answer because its engine (or Rex behind it) is not there. HTTP answers it 503 with `code`. */
export class HostUnavailable extends Error {
  readonly code: HostUnavailableCode;
  readonly availability: UnavailableCause;
  /** message: a more specific reason than the state's own text (a desktop that could not start its engine says why). */
  constructor(availability: UnavailableCause, options?: ErrorOptions & { message?: string }) {
    super(options?.message ?? messages[availability].message, options);
    this.name = "HostUnavailable";
    this.code = messages[availability].code;
    this.availability = availability;
  }
}

export const isHostUnavailable = (error: unknown): error is HostUnavailable =>
  error instanceof HostUnavailable || (error as { name?: unknown } | null)?.name === "HostUnavailable"
    && HOST_UNAVAILABLE_CODES.includes((error as { code?: unknown }).code as HostUnavailableCode);

/** The SDK refused a call because no engine (or no Rex) was there to send it to. Nothing was dispatched. */
export function engineUnreachable(error: unknown): boolean {
  for (let e = error, depth = 0; e && typeof e === "object" && depth < 5; e = (e as { cause?: unknown }).cause, depth++)
    if ((e as { name?: unknown }).name === "EngineError" && (e as { code?: unknown }).code === "unavailable_before_dispatch") return true;
  return false;
}

/** The SDK dispatched a call and the engine never answered it: no reply in time, or its link dropped first. */
export function engineSilent(error: unknown): boolean {
  for (let e = error, depth = 0; e && typeof e === "object" && depth < 5; e = (e as { cause?: unknown }).cause, depth++)
    if ((e as { name?: unknown }).name === "EngineError"
      && ["timeout_after_dispatch", "disconnected_after_dispatch"].includes((e as { code?: string }).code ?? "")) return true;
  return false;
}

export interface EngineWatch {
  availability(): EngineAvailability;
  stop(): void;
}

/**
 * Tracks `link()` and answers EngineAvailability: "starting" from creation and from each loss until `graceMs` pass,
 * then "stopped" (no engine) or "rex-down" (an engine without Rex). `settled` runs when a grace ends without the
 * engine, so the bridge can tell browsers to read again and get the cause instead of waiting.
 */
export function watchEngine(options: {
  link: () => EngineLink;
  subscribe: (listener: (link: EngineLink) => void) => () => void;
  settled: () => void;
  graceMs?: number;
  now?: () => number;
}): EngineWatch {
  const { link, settled, graceMs = ENGINE_START_GRACE_MS, now = Date.now } = options;
  let lostAt = now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { timer = undefined; if (link() !== "ready") settled(); }, graceMs);
    timer.unref?.();
  };
  let last = link();
  if (last !== "ready") arm();
  const off = options.subscribe(next => {
    if (next === last) return;
    const lost = last === "ready";
    last = next;
    if (next === "ready") {
      clearTimeout(timer);
      timer = undefined;
    } else if (lost) {
      lostAt = now();
      arm();
    } else if (!timer) settled(); // stopped ⇄ rex-down after the grace: browsers read the new cause
  });
  return {
    availability() {
      const state = link();
      if (state === "ready") return "ready";
      if (now() - lostAt < graceMs) return "starting";
      return state === "rex-down" ? "rex-down" : "stopped";
    },
    stop() {
      clearTimeout(timer);
      off();
    },
  };
}

/** What a read of this host's data answers while the engine is not ready: wait during the grace, else the cause. */
export function unavailableRead<P>(availability: EngineAvailability, pending: P): P {
  if (availability === "ready" || availability === "starting") return pending;
  throw new HostUnavailable(availability);
}

/** The SDK's own refusal text says nothing about the cause; any other refusal text is kept. */
const GENERIC_REFUSAL = "Engine unavailable";

/** A call that failed because the engine was not there, named by its cause; any other failure as it was. */
export function namedUnavailable(error: unknown, availability: EngineAvailability): unknown {
  // The engine took the request and gave no answer: the host, not the request, failed.
  if (engineSilent(error)) return new HostUnavailable("unresponsive", { cause: error });
  if (!engineUnreachable(error) || availability === "ready") return error;
  const said = error instanceof Error ? error.message : "";
  return new HostUnavailable(availability, { cause: error, ...(said && said !== GENERIC_REFUSAL && { message: said }) });
}
