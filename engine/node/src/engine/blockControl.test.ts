import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SEND_GRACE_MS,
  checkoutPart,
  editedIn,
  keyArgs,
  ownBrief,
  reached,
  readonlyChanges,
  replacementBrief,
  sendGuard,
  statusPaths,
  ticketTable,
  typingIn,
} from "./blockControl.ts";
import { withAudience } from "./audience.ts";
import { starter } from "./burst.ts";
import { parse } from "./args.ts";

test("wait: idle, done and ask are reached as the block's state and signals say", () => {
  const now = Date.now(),
    quiet = { working: false, sentAt: null, now };
  assert.equal(reached({ state: "working" }, "idle", quiet), null);
  assert.equal(reached({ state: "idle", now: "all set" }, "idle", quiet), "idle: all set");
  assert.equal(reached({ state: "idle", done: "report.md" }, "idle", quiet), "done: report.md");
  assert.equal(reached({ state: "blocked", question: "approve: rm -rf x" }, "idle", quiet), "asks: approve: rm -rf x");
  assert.equal(reached({ state: "idle" }, "done", quiet), null);
  assert.equal(reached({ state: "idle", done: "r" }, "done", quiet), "done: r");
  assert.equal(reached({ state: "idle", ask: "which db?" }, "ask", quiet), "asks: which db?");
  assert.equal(reached({ state: "idle", done: "r" }, "ask", quiet), null);
  // A fresh send has not started work yet: idle is not an answer until the block worked or the grace passed.
  assert.equal(reached({ state: "idle" }, "idle", { working: false, sentAt: now - 1000, now }), null);
  assert.ok(reached({ state: "idle" }, "idle", { working: true, sentAt: now - 1000, now }));
  assert.ok(reached({ state: "idle" }, "idle", { working: false, sentAt: now - SEND_GRACE_MS - 1, now }));
  // A plain command block has no agent state.
  assert.ok(reached({ state: "" }, "idle", quiet));
});

test("wait, key, send and tickets parse their flags", () => {
  assert.deepEqual({ ...parse("wait", ["x"]) }, { name: "x", until: "idle", timeout: 1800 });
  assert.deepEqual({ ...parse("wait", ["x", "--until", "done", "--timeout", "5"]) }, { name: "x", until: "done", timeout: 5 });
  assert.throws(() => parse("wait", ["x", "--until", "later"]));
  assert.deepEqual(parse("key", ["x", "down", "enter"]).keys, ["down", "enter"]);
  assert.throws(() => parse("key", ["x"]), /missing keys/);
  const s = parse("send", ["x", "hello", "--queue", "--timeout", "3"]);
  assert.equal(s.queue, true);
  assert.equal(s.force, false);
  assert.equal(s.timeout, 3);
  assert.equal(parse("burst", ["--brief", "-", "--replace", "B1"]).brief, "-");
  assert.equal(parse("burst", ["--replace", "B1"]).replace, "B1");
  assert.equal(parse("tickets", ["EFT-1", "--json"]).parent, "EFT-1");
});

test("key names map to Rex's and text is refused", () => {
  // esc is Rex's own name (the app's key bar sends it as is).
  assert.deepEqual(keyArgs(["esc", "Enter", "y", "ctrl+c", "1", "return"]), ["esc", "Enter", "y", "ctrl+c", "1", "enter"]);
  assert.throws(() => keyArgs([]), /name a key/);
  assert.throws(() => keyArgs(["yes please"]), /use send/);
});

test("typed text at the prompt is told from an empty prompt and a styled placeholder", () => {
  const marker = "^[❯›] ?";
  assert.equal(typingIn("output\n❯ \n", marker), false);
  assert.equal(typingIn("output\n❯ half a sentence\n", marker), true);
  assert.equal(typingIn("output\n❯ \x1b[2mTry \"fix lint\"\x1b[0m\n", marker), false);
  assert.equal(typingIn("no prompt here\n", marker), false);
});

test("Claude's prompt, a no-break space after its marker, tells a draft from an empty prompt", () => {
  const marker = "^[❯›] ?";
  assert.equal(typingIn("output\n❯\u00a0half typed\n", marker), true);
  assert.equal(typingIn("output\n❯\u00a0\n", marker), false);
  assert.equal(typingIn("output\n❯\u00a0\x1b[7mT\x1b[0;2mry \"fix lint\"\x1b[0m\n", marker), false);
});

test("Codex's styled prompt tells a draft from an empty prompt and a styled placeholder", () => {
  const marker = "^[❯›] ?";
  const prompt = "output\n\x1b[0m\x1b[1m›\x1b[0m";
  assert.equal(typingIn(prompt + " half typed", marker), true);
  assert.equal(typingIn(prompt + " half typed\n\n\x1b[0m\x1b[2m  gpt-5 · ~/app\x1b[0m\n", marker), true);
  assert.equal(typingIn(prompt + " \n", marker), false);
  assert.equal(typingIn(prompt + " \x1b[2mAsk Codex to do anything\x1b[0m\n", marker), false);
  assert.equal(typingIn(prompt + "\x1b[2m Ask Codex to do anything\x1b[0m\n", marker), false);
  // A dialog's selected row is styled from its marker on: nobody typed it.
  assert.equal(typingIn("output\n\x1b[0m\x1b[36m› 1. Yes, proceed\x1b[0m\n", marker), false);
  // A hyperlink or window title around the prompt is not text.
  assert.equal(typingIn("output\n\x1b]0;codex\x07\x1b[1m›\x1b[0m \x1b]8;;http://x\x1b\\half\x1b]8;;\x1b\\\n", marker), true);
  // A pattern written against the raw bytes still works.
  assert.equal(typingIn(prompt + " half typed", "^\\x1b\\[0m\\x1b\\[1m›\\x1b\\[0m ?"), true);
});

test("text the harness colours is a draft; only dim text is a placeholder", () => {
  const marker = "^[❯›] ?";
  for (const prompt of ["output\n❯\u00a0", "output\n\x1b[0m\x1b[1m›\x1b[0m "]) {
    for (const sgr of ["1", "36", "94", "38;5;153", "38;2;177;185;249", "38:2::177:185:249", "48;2;2;2;2", "2;22"])
      assert.equal(typingIn(`${prompt}\x1b[${sgr}m/review\x1b[0m the change\n`, marker), true, sgr);
    for (const sgr of ["2", "0;2", "2;37", "38;5;244;2"])
      assert.equal(typingIn(`${prompt}\x1b[${sgr}mAsk anything\x1b[0m\n`, marker), false, sgr);
    // The cursor sits on the first character of a draft, or is all there is of it.
    assert.equal(typingIn(prompt + "\x1b[7mh\x1b[0malf typed\n", marker), true);
    assert.equal(typingIn(prompt + "\x1b[7mh\x1b[0m\n", marker), true);
  }
  // A selected row in its marker's colour, redrawn after the marker.
  assert.equal(typingIn("output\n\x1b[1;36m› \x1b[0m\x1b[36m1. Yes, proceed\x1b[0m\n", marker), false);
});

test("send refuses over typed text, --queue waits for it to clear, --force sends anyway", async () => {
  const b = { id: "block:1", name: "w" };
  await assert.rejects(sendGuard(b, "", {}, () => true), /unsent text.*--queue.*--force/);
  await assert.rejects(withAudience("app", () => sendGuard(b, "", {}, () => true)), (error: Error) =>
    /unsent text.*Nothing was sent\./.test(error.message) && !error.message.includes("--"));
  await sendGuard(b, "", { force: true }, () => true);
  await sendGuard(b, "", {}, () => false);
  let n = 0;
  await sendGuard(b, "", { queue: true, timeout: 5 }, () => n++ < 2, 1);
  assert.equal(n, 3);
  await assert.rejects(sendGuard(b, "", { queue: true, timeout: 0 }, () => true, 1), (e: any) => e.exitCode === 124);
});

test("read-only: alone everything since start counts, shared only what its own transcript edited", () => {
  assert.deepEqual(statusPaths(" M a.ts\0?? new.md\0R  b.ts\0old-b.ts\0"), ["a.ts", "new.md", "b.ts"]);
  const transcript = [
    JSON.stringify({ message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: "/r/src/x.ts" } }] } }),
    JSON.stringify({ message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "/r/src/read.ts" } }] } }),
    JSON.stringify({ payload: { arguments: "*** Begin Patch\n*** Update File: /r/y.ts\n@@\n" } }),
    "torn {",
  ].join("\n");
  assert.deepEqual(editedIn(transcript).sort(), ["/r/src/x.ts", "/r/y.ts"]);
  const base = { top: "/r", baseline: { dirty: ["was.ts"] } };
  assert.deepEqual(readonlyChanges({ ...base, dirty: ["was.ts"], alone: true, edited: null }), []);
  assert.deepEqual(readonlyChanges({ ...base, dirty: ["was.ts", "new.ts"], alone: true, edited: null }), ["new.ts"]);
  // A path already changed when it started is someone else's work, even if its transcript tried to edit it.
  assert.deepEqual(readonlyChanges({ ...base, dirty: ["was.ts"], alone: false, edited: ["/r/was.ts"] }), []);
  assert.deepEqual(readonlyChanges({ ...base, dirty: ["was.ts"], alone: true, edited: ["/r/was.ts"] }), []);
  // Shared with a writer: the writer's new.ts is not the helper's; its own edit of src/x.ts is.
  assert.deepEqual(
    readonlyChanges({ ...base, dirty: ["new.ts", "src/x.ts"], alone: false, edited: editedIn(transcript) }),
    ["src/x.ts"],
  );
  assert.deepEqual(readonlyChanges({ ...base, dirty: ["new.ts"], alone: false, edited: null }), []);
  // Status lists every untracked file by itself, so a file it wrote in a new directory is named.
  assert.deepEqual(readonlyChanges({ ...base, dirty: ["notes/a.md", "new.ts"], alone: false, edited: ["/r/notes/a.md"] }), ["notes/a.md"]);
  // A relative patch path is relative to the block's directory, which may be below the top level.
  assert.deepEqual(readonlyChanges({ ...base, cwd: "/r/app", dirty: ["app/y.ts", "y.ts"], alone: false, edited: ["y.ts"] }), ["app/y.ts"]);
  assert.equal(starter.profiles.researcher.readonly, true);
  assert.match(starter.texts.readonly_changed, /\{paths\}/);
  assert.match(starter.texts.readonly_changed, /never checkout, restore, reset/);
});

test("a replacement brief carries the old brief without its footer, the report's path, the branch and what is left", () => {
  const old = "# Fix login\n\nDo it.\n\n---\n## rex-effort conventions (added by burst)\nfooter text\n";
  assert.equal(ownBrief(old), "# Fix login\n\nDo it.");
  assert.equal(ownBrief("no footer\n"), "no footer");
  const text = replacementBrief(starter.texts, {
    old: "DEMO-1",
    brief: ownBrief(old),
    report: "/s/reports/DEMO-1.md",
    branch: "demo-1",
    checkout: "/w/app-demo-1",
    left: ["open the pull request"],
    prs: [],
  });
  for (const part of ["DEMO-1", "Do it.", "/s/reports/DEMO-1.md", "demo-1", "/w/app-demo-1", "open the pull request"])
    assert.ok(text.includes(part), part);
  assert.ok(!text.includes("footer text"));
  assert.ok(!/\{\w+\}/.test(text), "every placeholder filled");
});

test("tickets: subtickets of a parent with status, PRs and the burst on each", () => {
  const rows = [
    { id: "EFT-1", title: "parent", state: "", parent: null, prs: [] },
    { id: "EFT-2", title: "a", state: "doing", parent: "EFT-1", prs: ["https://github.com/o/r/pull/7"] },
    { id: "EFT-3", title: "b", state: "todo", parent: "EFT-1", prs: [] },
    { id: "EFT-9", title: "other", state: "todo", parent: "EFT-8", prs: [] },
  ];
  const blocks = [
    { role: "agent", name: "EFT-2", tickets: [] },
    { role: "orchestrator", name: "Orchestrator", tickets: ["EFT-3"] },
  ];
  const t = ticketTable(rows, blocks, "eft-1");
  assert.deepEqual(t.map((r) => [r.id, r.state, r.burst, r.prs.length]), [["EFT-2", "doing", "EFT-2", 1], ["EFT-3", "todo", null, 0]]);
  assert.equal(ticketTable(rows, blocks).length, 4);
});

test("burst --replace: the successor takes over its predecessor's part of the checkout", () => {
  // The writer replaced while helpers stay: the successor is the writer, not one more helper.
  assert.deepEqual(checkoutPart(["helper"], { shared: false }, false), { sharing: [], refuse: false });
  // A helper replaced while the writer works there: the successor is a helper, without --shared.
  assert.deepEqual(checkoutPart(["writer"], { shared: true }, false), { sharing: ["writer"], refuse: false });
  // No replacement: one writer per checkout.
  assert.deepEqual(checkoutPart(["writer"], undefined, false), { sharing: ["writer"], refuse: true });
  assert.deepEqual(checkoutPart(["writer"], undefined, true), { sharing: ["writer"], refuse: false });
  assert.deepEqual(checkoutPart([], undefined, false), { sharing: [], refuse: false });
});
