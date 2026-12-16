import assert from "node:assert/strict";
import { test } from "node:test";
import type { ArchivedBlock, Block } from "../shared/effort";
import { archivedAsBlock, startedBy } from "./blocks.ts";

const live = (id: string, name: string, role: Block["role"] = "agent") => ({ id, name, role }) as Block;
const closed = (id: string, name: string, role: ArchivedBlock["role"], extra: Partial<ArchivedBlock> = {}): ArchivedBlock => ({
  id, name, role, profile: role === "agent" ? "backend" : null, task: "", cwd: "/repo", transcript: null, screen: null,
  report: null, prs: [], branch: null, closed_at: "2026-12-15T23:00:00Z", ...extra,
});

test("a live burst's breadcrumb names its parent burst, else the orchestrator", () => {
  const blocks = [live("orch", "Orchestrator", "orchestrator"), live("a", "api-fix")];
  assert.deepEqual(startedBy({ parent: "a" }, blocks, "orch", null), { title: "api-fix", id: "a" });
  assert.deepEqual(startedBy({ parent: null }, blocks, "orch", null), { title: "Orchestrator", id: "orch" });
});

test("after Archive a closed burst still names the block that started it, as it was named", () => {
  const archived = [
    closed("orch", "Orchestrator", "orchestrator"),
    closed("a", "api-fix", "agent"),
    closed("b", "api-tests", "agent", { parent: "a" }),
  ];
  // No live blocks and no live orchestrator once the effort is archived.
  assert.deepEqual(startedBy(archivedAsBlock(archived[2]!), [], null, archived), { title: "api-fix", id: "a" });
  assert.deepEqual(startedBy(archivedAsBlock(archived[1]!), [], null, archived), { title: "Orchestrator", id: "orch" });
  // A switched parent is archived under its successor's predecessor link.
  const switched = [closed("a2", "api-fix", "agent", { predecessor: "a" })];
  assert.deepEqual(startedBy({ parent: "a" }, [], null, switched).id, "a2");
});

test("with nothing known about the orchestrator the breadcrumb says Orchestrator and opens the dashboard", () => {
  assert.deepEqual(startedBy({ parent: null }, [], null, []), { title: "Orchestrator", id: null });
});
