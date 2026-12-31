import assert from "node:assert/strict";
import { test } from "node:test";
import type { LeadBinding } from "../shared/projectOpen.ts";
import { beginDelivery, deliveryRecorded, finishDelivery, readDelivery, refusedUnsent, type LeadDelivery } from "./leadDelivery.ts";

test("only the engine's refusals before it types are told from an unconfirmed delivery", () => {
  assert.ok(refusedUnsent(Error("Error invoking remote method 'send': Error: Lead has unsent text at its prompt (someone is typing there). Nothing was sent. Send or clear that text in its terminal, then send again.")));
  assert.ok(refusedUnsent(Error("The Team Lead conversation changed. Reconnect before sending.")));
  assert.equal(refusedUnsent(Error("The host could not confirm delivery. Check the block before sending the message again.")), false);
});

test("reopening before native acknowledgement retains the exact submission and never replays or guesses from text", () => {
  const disk = new Map<string, string>();
  const openWindow = () => ({
    getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => disk.set(k, v),
    removeItem: (k: string) => disk.delete(k),
  });
  const binding: LeadBinding = { project: "project", effort: "effort", block: "block:1", kind: "codex", session: "original" };
  const text = "An intentionally repeated prefix in two long submissions. First";
  const first: LeadDelivery = { key: "original submission", text, at: 0, state: "checking", binding, after: 1 };
  beginDelivery(openWindow(), first);
  const reopened = openWindow();
  const held = readDelivery(reopened, binding)!;
  assert.deepEqual(held, first);
  assert.equal(readDelivery(reopened, { ...binding, session: "other" }), null);
  assert.equal(readDelivery(reopened, { ...binding, project: "other" }), null);
  const row = (text: string, id: string) => ({ id, role: "user" as const, text, at: null });
  const chat = { binding, start: 0, messages: [row(text, "before"), row(text, "someone-else")] };
  assert.equal(deliveryRecorded(held, chat), false, "an identical row does not acknowledge a lost submission");
  const second = { ...first, key: "later submission", after: 2 };
  assert.throws(() => beginDelivery(reopened, second), /previous delivery/);
  finishDelivery(reopened, held, "clear"); // explicitly cleared after inspecting history
  beginDelivery(reopened, second);
  finishDelivery(reopened, held, "sent"); // a late result for the original submission
  assert.equal(readDelivery(reopened, binding)?.state, "checking");
  finishDelivery(reopened, second, "sent");
  const accepted = readDelivery(openWindow(), binding)!;
  assert.equal(deliveryRecorded(accepted, chat), false);
  chat.messages.push(row(text.replace("First", "Second"), "same-prefix"));
  assert.equal(deliveryRecorded(accepted, chat), false);
  chat.messages.push(row(text, "new"));
  assert.equal(deliveryRecorded(accepted, { ...chat, binding: { ...binding, session: "other" } }), false);
  assert.equal(deliveryRecorded(accepted, chat), true);
  finishDelivery(reopened, second, "clear");
  assert.equal(disk.size, 0);
});
