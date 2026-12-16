/**
 * One `/bridge/events` stream for the whole browser, not one per tab.
 *
 * A browser allows 6 HTTP/1.1 connections per host, shared by every tab, and the local gateway (http://127.0.0.1:5199)
 * speaks HTTP/1.1. An event stream holds its connection for as long as the page is open, so with a stream per tab, six
 * tabs (or fewer, beside any slow request) left no connection for anything else: every save and load in every tab
 * queued behind them (EFT-287, EFT-295).
 *
 * So the tabs elect one leader with a Web Lock. The leader holds the only stream and relays each event to the other tabs
 * over a BroadcastChannel; when it closes, or its last subscriber leaves, the lock passes to the next tab, which opens the
 * stream and asks every tab to refetch what it shows (events sent during the handover are gone). A visible tab whose
 * leader does not answer within LEADER_REPLY_MS (a suspended background tab, as iOS Safari does) takes the lock.
 * Without Web Locks or BroadcastChannel (an insecure origin), each tab keeps its own stream as before.
 */

export const FEED_NAME = "effort-bridge-events";
/** How long a visible tab waits for the leader to answer before it takes the stream over. */
export const LEADER_REPLY_MS = 1500;

export type EventSourceLike = {
  readyState: number;
  onmessage: ((event: { data: string }) => void) | null;
  onopen: ((event: unknown) => void) | null;
  close(): void;
};
type ChannelLike = {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage(message: unknown): void;
  close(): void;
};
type LocksLike = {
  request(name: string, options: { ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal }, callback: (lock: unknown) => unknown): Promise<unknown>;
};
type DocumentLike = Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;

export type FeedEnv = {
  EventSource: new (url: string) => EventSourceLike;
  locks?: LocksLike;
  BroadcastChannel?: new (name: string) => ChannelLike;
  document: DocumentLike;
};

/** What a tab sends the others: an event's data, "refetch what you show", "are you there?" and its answer. */
type Relay = { data: string } | { resync: true } | { check: string } | { alive: string };

const CLOSED = 2; // EventSource.CLOSED, which Node and test doubles do not define

export function browserFeedEnv(): FeedEnv {
  const nav = (globalThis as { navigator?: { locks?: LocksLike } }).navigator;
  return {
    EventSource: globalThis.EventSource as unknown as FeedEnv["EventSource"],
    locks: nav?.locks,
    BroadcastChannel: globalThis.BroadcastChannel as unknown as FeedEnv["BroadcastChannel"],
    document,
  };
}

/**
 * The events of `url` for this tab: `deliver` gets each event's data, `resync` asks the tab to refetch everything it
 * shows. join() when the tab has a subscriber, leave() when it has none.
 */
export function eventFeed(url: string, deliver: (data: string) => void, resync: () => void, env: FeedEnv) {
  const shared = !!env.locks && !!env.BroadcastChannel;
  let stream: EventSourceLike | null = null;
  let channel: ChannelLike | null = null;
  /** Set while this tab holds the lock: ends its hold. */
  let release: (() => void) | null = null;
  let session: AbortController | null = null;
  let pendingCheck: { id: string; timer: ReturnType<typeof setTimeout> } | null = null;

  const post = (message: Relay) => channel?.postMessage(message);
  const everyone = () => {
    resync();
    post({ resync: true });
  };
  /** Opens the stream; `missed` when other tabs may have lost events since the last stream. */
  const open = (missed: boolean) => {
    stream?.close();
    let opened = false;
    const source = new env.EventSource(url);
    source.onmessage = (event) => {
      deliver(event.data);
      post({ data: event.data });
    };
    // A reconnect (the browser retries a dropped stream on its own) can have missed events: refetch.
    source.onopen = () => {
      if (opened || missed) everyone();
      opened = true;
    };
    stream = source;
  };
  const closeStream = () => {
    stream?.close();
    stream = null;
  };

  /** Holds the lock, and the stream with it, until leave() or another tab takes it. */
  const lead = (signal: AbortSignal, missed: boolean) => (lock: unknown) => {
    if (!lock || signal.aborted) return undefined;
    return new Promise<void>((resolve) => {
      release = () => {
        release = null;
        closeStream();
        resolve();
      };
      open(missed);
    });
  };
  /** The lock was taken from this tab (or the wait was cancelled): stop relaying, and wait in line unless leaving. */
  const lost = (signal: AbortSignal) => () => {
    if (release) release();
    if (!signal.aborted) follow(signal, true);
  };
  /** This tab's place in line, so a takeover can leave the line instead of waiting there a second time. */
  let waiting: AbortController | null = null;
  const follow = (signal: AbortSignal, missed: boolean) => {
    const place = new AbortController();
    waiting = place;
    env.locks!.request(FEED_NAME, { signal: AbortSignal.any([signal, place.signal]) }, lead(signal, missed))
      .then(undefined, () => { if (!place.signal.aborted) lost(signal)(); });
  };
  const takeOver = (signal: AbortSignal) => {
    waiting?.abort();
    waiting = null;
    env.locks!.request(FEED_NAME, { steal: true }, lead(signal, true)).then(undefined, lost(signal));
  };

  const onRelay = (event: { data: unknown }) => {
    const m = event.data as Relay;
    if (!m || typeof m !== "object") return;
    if ("data" in m) deliver(m.data);
    else if ("resync" in m) resync();
    else if ("check" in m) {
      if (!release) return;
      if (!stream || stream.readyState === CLOSED) open(true);
      post({ alive: m.check });
    } else if ("alive" in m && pendingCheck?.id === m.alive) {
      clearTimeout(pendingCheck.timer);
      pendingCheck = null;
    }
  };

  const visible = () => {
    if (env.document.visibilityState !== "visible") return;
    resync(); // iOS Safari drops a background tab's stream, and the events missed meanwhile are gone
    if (!shared) {
      if (!stream || stream.readyState === CLOSED) open(false);
      return;
    }
    if (release) {
      if (!stream || stream.readyState === CLOSED) open(true);
      return;
    }
    checkLeader();
  };
  /** A visible follower asks the leader. No answer means it is suspended, so this tab, which can run, takes the stream. */
  const checkLeader = () => {
    if (pendingCheck || !session || release) return;
    const signal = session.signal;
    const id = Math.random().toString(36).slice(2);
    pendingCheck = {
      id,
      timer: setTimeout(() => {
        pendingCheck = null;
        if (!signal.aborted && !release) takeOver(signal);
      }, LEADER_REPLY_MS),
    };
    post({ check: id });
  };

  return {
    /** Whether this tab holds the stream: the leader, or a tab on its own. */
    get leading() { return !!stream; },
    join() {
      if (session) return;
      session = new AbortController();
      env.document.addEventListener("visibilitychange", visible);
      if (!shared) return open(false);
      channel = new env.BroadcastChannel!(FEED_NAME);
      channel.onmessage = onRelay;
      const signal = session.signal;
      let queued = false;
      // Free: this tab leads, and no tab had a stream to miss events from. Taken: wait in line, and refetch on taking over.
      env.locks!.request(FEED_NAME, { ifAvailable: true }, (lock) => {
        if (lock) return lead(signal, false)(lock);
        queued = true;
        return undefined;
      }).then(() => {
        if (!queued || signal.aborted) return;
        follow(signal, true);
        // A tab opened in view gets no visibilitychange: check now that the tab in front of it can still relay.
        if (env.document.visibilityState === "visible") checkLeader();
      }, lost(signal));
    },
    leave() {
      if (!session) return;
      session.abort();
      session = null;
      if (pendingCheck) clearTimeout(pendingCheck.timer);
      pendingCheck = null;
      env.document.removeEventListener("visibilitychange", visible);
      if (release) release();
      else closeStream();
      channel?.close();
      channel = null;
    },
  };
}
