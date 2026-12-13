import assert from "node:assert/strict";
import { test } from "node:test";
import { bindDraft, draftKey, FirstExchange, OpenTrace, ProjectIntents, projectDraft, writeDraft } from "./projectOpening.ts";

test("the latest selection owns routing, and duplicate opens share only their project's work", async () => {
  const intents = new ProjectIntents();
  const first = intents.begin();
  let resolve!: (value: string) => void;
  const promise = new Promise<string>(finish => { resolve = finish; });
  let calls = 0;
  const a = intents.once("a", () => { calls++; return promise; });
  const duplicate = intents.once("a", () => { throw Error("duplicate launch"); });
  const last = intents.begin();
  assert.equal(await intents.once("b", async () => "B"), "B");
  resolve("A");
  assert.deepEqual(await Promise.all([a,duplicate]), ["A","A"]);
  assert.equal(calls, 1);
  assert.equal(intents.current(first), false);
  assert.equal(intents.current(last), true);
  assert.equal(await intents.once("a", async () => "checked again"), "checked again");
});

test("draft ownership follows host and root, then the exact lead; replacement conversations start clean", () => {
  const a = '["local","/one/Project"]', b = '["local","/two/Project"]';
  writeDraft(draftKey(a), "first draft");
  writeDraft(draftKey(b), "other draft");
  bindDraft(a, "block:a");
  assert.equal(projectDraft(draftKey(a, "block:a")), "first draft");
  assert.equal(projectDraft(draftKey(b)), "other draft");
  assert.equal(projectDraft(draftKey(a, "block:new")), "");
  bindDraft(a, "block:a", "first-thread");
  const original = draftKey(a, "block:a");
  assert.equal(projectDraft(original), "first draft");
  bindDraft(a, "block:a", "replacement-thread");
  assert.equal(projectDraft(draftKey(a, "block:a")), "");
  assert.equal(projectDraft(original), "first draft");
});

test("the first exchange requires the accepted user's row followed by its distinct native assistant reply", () => {
  const trace = new OpenTrace();
  const binding = { project: "/private/folder", effort: "sensitive", block: "block:private", kind: "codex" as const, session: "secret" };
  const exchange = new FirstExchange(trace, binding, "private message", 1);
  const row = (role: "assistant" | "user" | "system", id: string, text: string) => ({ role, id, text, at: null });
  const rows = [row("assistant", "prior", "earlier"), row("assistant", "bootstrap", "started"),
    row("user", "u", "private message"), row("system", "s", "done")];
  trace.mark("selected");
  exchange.accepted();
  assert.equal(exchange.observe(binding, 0, rows), false);
  assert.equal(exchange.observe(binding, 0, rows), false);
  rows.push(row("assistant", "reply", "private response"));
  assert.equal(exchange.observe({ ...binding, session: "other" }, 0, rows), false);
  assert.equal(exchange.observe(binding, 0, rows), true);
  const entries = performance.getEntriesByType("mark").filter(e => e.name.startsWith("effort.project."));
  assert.deepEqual(entries.map(e => e.name), ["effort.project.selected","effort.project.message-accepted","effort.project.assistant-reply"]);
  for (const entry of entries) assert.deepEqual((entry as PerformanceMark).detail, { attempt: trace.attempt });
});
