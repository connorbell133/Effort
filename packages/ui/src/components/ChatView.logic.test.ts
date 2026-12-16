import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectsOwner, type OwnerQuestion } from "./ChatView.logic.ts";

const plain = { name: "Effort App", host: "local" };
const lead = { name: "Effort-lead-1", host: "local", isProjectLead: true };
const ask = (over: Partial<OwnerQuestion>): OwnerQuestion => ({
  host: "local", effort: "Effort App", requested: "block:a", listedOwner: null,
  portfolio: [plain, lead], portfolioFailed: false, supported: true, ...over,
});

test("a cold link waits for the portfolio before asking who owns the effort (EFT-276)", () => {
  assert.equal(inspectsOwner(ask({ portfolio: null })), false);
});

test("a plain Rex session or an ordinary effort is never asked for its project", () => {
  assert.equal(inspectsOwner(ask({})), false);
  assert.equal(inspectsOwner(ask({ portfolio: [{ name: "Effort App", host: "local", isProjectLead: false }] })), false);
});

test("a Team Lead, or a session the portfolio does not list, is asked", () => {
  assert.equal(inspectsOwner(ask({ effort: lead.name })), true);
  assert.equal(inspectsOwner(ask({ effort: "Not listed" })), true);
});

test("a failed portfolio cannot rule the question out", () => {
  assert.equal(inspectsOwner(ask({ portfolio: null, portfolioFailed: true })), true);
});

test("a known owner, another host, no block or no bridge method asks nothing", () => {
  assert.equal(inspectsOwner(ask({ effort: lead.name, listedOwner: "[\"local\",\"/repo\"]" })), false);
  assert.equal(inspectsOwner(ask({ effort: lead.name, host: "studio" })), false);
  assert.equal(inspectsOwner(ask({ effort: lead.name, requested: null })), false);
  assert.equal(inspectsOwner(ask({ effort: lead.name, supported: false })), false);
});
