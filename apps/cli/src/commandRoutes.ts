import type { commandMetadata } from "./commandMetadata.ts";

type OwnerPolicy = "local" | "existing" | "bootstrap";
type Handler = "offline" | "tui" | "init" | "configuration" | "delivery" | "cleanup" | "snapshot" |
  "terminal" | "review" | "queue" | "kickoff" | "burst" | "signal" | "checkout" | "project" | "touch";
type Route = { owner: OwnerPolicy; handler: Handler };

const local = { owner: "local", handler: "offline" } as const;
const snapshot = { owner: "existing", handler: "snapshot" } as const;
const configuration = { owner: "existing", handler: "configuration" } as const;
const project = { owner: "existing", handler: "project" } as const;
const checkout = { owner: "bootstrap", handler: "checkout" } as const;
const cleanup = { owner: "bootstrap", handler: "cleanup" } as const;
const delivery = { owner: "bootstrap", handler: "delivery" } as const;
const signal = { owner: "bootstrap", handler: "signal" } as const;
const review = { owner: "bootstrap", handler: "review" } as const;

/** Default discovery policy for each command. Explicit local modes are selected before owner discovery. */
export const commandRoutes = {
  abandon: checkout,
  accept: review,
  archive: cleanup,
  archived: snapshot,
  ask: signal,
  blocks: snapshot,
  board: snapshot,
  burst: { owner: "bootstrap", handler: "burst" },
  capture: { owner: "existing", handler: "terminal" },
  "catch-up": checkout,
  changed: checkout,
  checkouts: snapshot,
  checkpoint: checkout,
  checks: delivery,
  close: cleanup,
  config: local,
  detach: checkout,
  doctor: local,
  done: signal,
  fork: checkout,
  handoff: snapshot,
  hold: checkout,
  holds: checkout,
  inbox: snapshot,
  init: { owner: "existing", handler: "init" },
  key: { owner: "bootstrap", handler: "terminal" },
  kickoff: { owner: "bootstrap", handler: "kickoff" },
  live: local,
  "merge-back": checkout,
  new: local,
  note: project,
  open: local,
  place: checkout,
  port: checkout,
  portfolio: snapshot,
  pr: delivery,
  profiles: configuration,
  "project-config": project,
  "project-lead": configuration,
  prompt: configuration,
  proof: delivery,
  queue: { owner: "bootstrap", handler: "queue" },
  record: delivery,
  "record-blocked": delivery,
  recorded: delivery,
  "recorder-add": local,
  reject: review,
  release: checkout,
  reopen: cleanup,
  retire: cleanup,
  scorecard: local,
  send: signal,
  serve: local,
  service: checkout,
  settings: configuration,
  supervise: local,
  sweep: cleanup,
  switch: checkout,
  tickets: snapshot,
  touched: { owner: "existing", handler: "touch" },
  transcript: local,
  tui: { owner: "bootstrap", handler: "tui" },
  wait: signal,
  writer: checkout,
} as const satisfies Record<keyof typeof commandMetadata, Route>;
