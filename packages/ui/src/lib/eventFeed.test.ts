import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { eventFeed, LEADER_REPLY_MS, type EventSourceLike, type FeedEnv } from "./eventFeed.ts";

/** A browser's tabs, in one process: Node's Web Locks and BroadcastChannel are shared the way a browser's are per origin. */
function browser(t: TestContext) {
  const streams: Stream[] = [];
  class Stream implements EventSourceLike {
    readyState = 1;
    onmessage: ((event: { data: string }) => void) | null = null;
    onopen: ((event: unknown) => void) | null = null;
    readonly tab: string;
    constructor(_url: string, tab: string) { this.tab = tab; streams.push(this); }
    close() { this.readyState = 2; }
    emit(data: unknown) { this.onmessage?.({ data: JSON.stringify(data) }); }
  }
  const open = () => streams.filter(s => s.readyState !== 2);
  type Tab = { name: string; feed: ReturnType<typeof eventFeed>; got: unknown[]; readonly resyncs: number; show: () => void };
  const tabs: Tab[] = [];
  /** A tab; `deaf` drops what other tabs post to it, as a suspended background tab answers nothing. */
  const tab = (name: string, options: { shared?: boolean; deaf?: () => boolean; visible?: boolean } = {}): Tab => {
    const document = Object.assign(new EventTarget(), { visibilityState: (options.visible ? "visible" : "hidden") as DocumentVisibilityState });
    class Channel extends BroadcastChannel {
      set onmessage(cb: ((event: MessageEvent) => void) | null) {
        super.onmessage = cb && ((event: MessageEvent) => { if (!options.deaf?.()) cb(event); });
      }
    }
    const env: FeedEnv = {
      EventSource: class extends Stream { constructor(url: string) { super(url, name); } },
      document: document as unknown as FeedEnv["document"],
      ...(options.shared === false ? {} : { locks: navigator.locks, BroadcastChannel: Channel as unknown as FeedEnv["BroadcastChannel"] }),
    };
    const got: unknown[] = [];
    let resyncs = 0;
    const feed = eventFeed("/bridge/events", data => got.push(JSON.parse(data)), () => resyncs++, env);
    const show = () => {
      document.visibilityState = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    };
    const it = { name, feed, got, get resyncs() { return resyncs; }, show };
    tabs.push(it);
    return it;
  };
  t.after(() => tabs.forEach(x => x.feed.leave()));
  return { tab, streams, open };
}

const until = async (ok: () => boolean, what: string) => {
  const deadline = Date.now() + 5000;
  while (!ok()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await delay(5);
  }
};

test("three tabs share one event stream, and every tab gets every event (EFT-287)", async (t) => {
  const b = browser(t);
  const tabs = ["a", "b", "c"].map(name => b.tab(name));
  for (const x of tabs) x.feed.join();
  await until(() => b.open().length === 1, "a stream");
  await delay(50); // the other tabs are waiting in line, not opening their own
  // On main each tab opened its own: three of the browser's six connections to the host, held for good.
  assert.equal(b.open().length, 1);
  assert.equal(b.streams.length, 1);
  b.open()[0]!.emit({ effort: "Demo" });
  await until(() => tabs.every(x => x.got.length === 1), "every tab's event");
  for (const x of tabs) assert.deepEqual(x.got, [{ effort: "Demo" }]);
  // The first stream in the browser missed nothing: no tab refetches.
  assert.deepEqual(tabs.map(x => x.resyncs), [0, 0, 0]);
});

test("when the leading tab closes, another tab opens the stream and every tab refetches what it missed", async (t) => {
  const b = browser(t);
  const [a, c, d] = ["a", "c", "d"].map(name => b.tab(name));
  a!.feed.join();
  await until(() => b.open().length === 1, "a's stream");
  c!.feed.join();
  d!.feed.join();
  await delay(20);
  a!.feed.leave();
  await until(() => b.open().length === 1 && b.open()[0]!.tab !== "a", "a new leader's stream");
  const next = b.open()[0]!;
  next.onopen?.({});
  await until(() => c!.resyncs === 1 && d!.resyncs === 1, "both tabs refetch");
  next.emit({ effort: "After" });
  await until(() => c!.got.length === 1 && d!.got.length === 1, "events after the handover");
  assert.equal(b.streams.filter(s => s.readyState !== 2).length, 1);
  // The last tab out closes the last stream.
  c!.feed.leave();
  d!.feed.leave();
  await until(() => b.open().length === 0, "no stream left");
});

test("a visible tab whose leader is suspended takes the stream over", async (t) => {
  const b = browser(t);
  let suspended = false;
  const a = b.tab("a", { deaf: () => suspended });
  const c = b.tab("c");
  a.feed.join();
  await until(() => b.open().length === 1, "a's stream");
  c.feed.join();
  await delay(20);
  suspended = true;
  c.show();
  await until(() => b.open().some(s => s.tab === "c"), "c's stream");
  await until(() => b.open().length === 1, "a's stream closed");
  assert.equal(c.feed.leading, true);
  assert.equal(a.feed.leading, false);
  // A leader that answers keeps the stream.
  suspended = false;
  a.show();
  await delay(LEADER_REPLY_MS + 200);
  assert.deepEqual(b.open().map(s => s.tab), ["c"]);
});

test("without Web Locks (an insecure origin) each tab keeps a stream of its own, as before", async (t) => {
  const b = browser(t);
  const a = b.tab("a", { shared: false });
  const c = b.tab("c", { shared: false });
  a.feed.join();
  c.feed.join();
  assert.equal(b.open().length, 2);
  a.feed.leave();
  assert.equal(b.open().length, 1);
});

test("a tab that opens in view takes the stream from a suspended leader without a visibility change", async (t) => {
  const b = browser(t);
  const a = b.tab("a", { deaf: () => true });
  a.feed.join();
  await until(() => b.open().length === 1, "a's stream");
  const c = b.tab("c", { visible: true });
  c.feed.join();
  await until(() => c.feed.leading, "c's stream");
  await until(() => b.open().length === 1, "a's stream closed");
  assert.deepEqual(b.open().map(s => s.tab), ["c"]);
});

test("a tab that opens in view leaves an answering leader alone", async (t) => {
  const b = browser(t);
  const a = b.tab("a");
  a.feed.join();
  await until(() => b.open().length === 1, "a's stream");
  const c = b.tab("c", { visible: true });
  c.feed.join();
  await delay(LEADER_REPLY_MS + 200);
  assert.deepEqual(b.open().map(s => s.tab), ["a"]);
});
