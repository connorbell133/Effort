// The owner supplies checkout policy, collisions and queued work. Only table presentation lives here.
interface CheckoutRow {
  path: string;
  kind: string;
  branch: string | null;
  base: string | null;
  writer: string | null;
  writers: number;
  areas?: Record<string, string[]>;
  helpers: string[];
  changes: number | null;
  missing: boolean;
  pr: { n: number; state: string } | null;
  orphan: boolean;
  by_effort?: boolean;
  fork?: string | null;
  merged_forks?: unknown[];
  overlap?: boolean;
  collisions?: unknown[];
  outside?: unknown[];
  queued?: string[];
}

export function checkoutLine(c: CheckoutRow, home = process.env.HOME) {
  const path = home && c.path.startsWith(home + "/") ? "~" + c.path.slice(home.length) : c.path || "-";
  const areas = Object.entries(c.areas ?? {});
  const writers = areas.length ? areas.map(([name, files]) => files.length ? name + " (" + files.join(",") + ")" : name)
    : c.writer ? [c.writer] : [];
  const who = [
    writers.length && (writers.length > 1 ? "writers " : "writer ") + writers.join(", "),
    c.helpers.length && "helpers " + c.helpers.join(","),
  ].filter(Boolean).join("; ");
  const state = [
    c.missing ? "MISSING" : c.changes == null ? "?" : c.changes ? c.changes + " changed" : "clean",
    c.pr && `#${c.pr.n} ${c.pr.state}`,
    c.orphan && "orphan",
    c.kind !== "main" && !c.by_effort && "not made by Effort",
    c.fork && "fork " + c.fork,
    c.merged_forks?.length && c.merged_forks.length + " merged back",
    (c.overlap || (c.writers > 1 && areas.length !== c.writers)) && "TWO WRITERS",
    c.collisions?.length && c.collisions.length + " changed twice",
    c.outside?.length && c.outside.length + " outside an area",
    c.queued?.length && "queued " + c.queued.join(","),
  ].filter(Boolean).join(", ");
  return [path.padEnd(48), c.kind.padEnd(8), (c.branch || "(detached)").slice(0, 32).padEnd(32),
    ("from " + (c.base || "-")).slice(0, 24).padEnd(24), state.padEnd(24), who || "-"].join(" ");
}

export function assertCheckoutList(rows: unknown): asserts rows is CheckoutRow[] {
  if (!Array.isArray(rows) || !rows.every(c => typeof c?.path === "string" && typeof c.kind === "string" &&
      Array.isArray(c.helpers) && Number.isInteger(c.writers))) {
    throw Error("Invalid checkout list from the Effort engine.");
  }
}
