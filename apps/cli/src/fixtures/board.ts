import type { Board, BoardQueueEntry } from "@effort/client-ts";

export const observedAt = "2026-01-01T00:00:00Z";

export function boardFixture(name: string): Board {
  return { name, session: "session:fixture", host: "local", orchestrator: null,
    blocks: [], inbox: [], prs: [], tickets: [], at: observedAt };
}

export function queueFixture(entry: Pick<BoardQueueEntry, "name" | "after" | "identity">): BoardQueueEntry {
  return { position: 1, after_name: "Prior", status: "queued", error: null, task: "",
    profile: null, checkout: null, at: observedAt, ...entry };
}
