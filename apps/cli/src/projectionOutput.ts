import type { BoardDetails, CheckoutTreeRow, PortfolioPrograms, ProjectionTicket } from "@effort/client-ts";

export function portfolioLines(rows: PortfolioPrograms[]) {
  return rows.map(({ session, counts }) => session + ": " + Object.keys(counts).sort().map(state => state + " " + counts[state]).join(" "));
}

/** A fixed-width column: cut with an ellipsis when too long, padded when short. Columns are joined with a space. */
export const cell = (text: string, width: number) =>
  text.length > width ? text.slice(0, width - 1) + "…" : text.padEnd(width);

/** The block's status as the app shows it; Rex's raw state only from an engine that does not send one. */
export const blockStatusText = (b: BoardDetails["blocks"][number]) =>
  b.status ? b.status.replace("-", " ") : b.state || "-";

export function blockLines({ asks, done, blocks }: BoardDetails) {
  const asking = new Set(asks), reported = new Set(done);
  return blocks.filter(b => b.role !== "cockpit").map(b => {
    const p = b.prs[0], judged = b.decision;
    const mark = asking.has(b.id) ? "ASK" : reported.has(b.id) && !judged ? "DONE" : judged || (b.unfinished ? "LEFT" : "-");
    const what = b.tickets.join(",") || b.task || "-";
    const extra = [...b.ports.map(port => ":" + port), ...b.holds, b.shared.length ? "shared" : ""].filter(Boolean).join(" ") || "-";
    const pr = p ? p.repo.split("/")[1] + "#" + p.n : "-";
    const description = mark === "DONE" ? b.done : mark === "LEFT" ? b.unfinished : judged ? b.verdict?.text || b.done || b.now : b.now;
    return [
      b.name.padEnd(22), b.role.padEnd(12), blockStatusText(b).padEnd(10), mark.padEnd(5),
      what.slice(0, 28).padEnd(28), pr.padEnd(14), extra.slice(0, 30).padEnd(30), description.slice(0, 90),
    ].join(" ");
  });
}

export function ticketLines(rows: ProjectionTicket[]) {
  return rows.map(t => [
    String(t.id).padEnd(12), (t.state || "-").slice(0, 12).padEnd(12), (t.burst || "-").slice(0, 22).padEnd(22),
    (t.prs.length ? t.prs.map(u => "#" + u.split("/").at(-1)).join(",") : "-").padEnd(10), String(t.title).slice(0, 80),
  ].join(" "));
}

const marks = { working: "●", "needs-you": "▲", unfinished: "!", idle: "○", done: "✓" } as const;
const statuses = { ...Object.fromEntries(Object.keys(marks).map(state => [state, state])), "needs-you": "needs you" };
const troubleLabels = { missing: "MISSING", "two-writers": "TWO WRITERS", orphan: "ORPHAN" } as const;

type CheckoutTree = Extract<CheckoutTreeRow, { kind: "checkout" }>;

export function checkoutAgentText(agent: CheckoutTree["agents"][number]) {
  return `${marks[agent.state]} ${agent.role === "helper" ? `(${agent.name})` : agent.name} ${statuses[agent.state]}`;
}

export function checkoutLine(row: CheckoutTreeRow, includeAgents = true) {
  const prefix = row.depth ? row.rails.slice(1).map(on => on ? "│  " : "   ").join("") + (row.last ? "└─ " : "├─ ") : "";
  if (row.kind === "fold") return `${prefix}… ${row.count} finished`;
  const kind = row.checkoutKind === "jj" ? "jj workspace" : row.checkoutKind === "folder" ? "folder" : "worktree";
  const origin = row.origin === "fork" ? `forked from ${row.parent}` : row.checkoutKind === "main" ? "main checkout" : row.base ? `off ${row.base}` : kind;
  const branch = row.branch ?? (row.checkoutKind === "jj" || row.checkoutKind === "folder" ? kind : "detached");
  const changes = row.missing ? null : row.changes == null ? "changes unknown" : row.changes ? `${row.changes} uncommitted` : "clean";
  const pr = row.pr && `#${row.pr.n} ${row.pr.state}${row.pr.ci ? ` · checks ${row.pr.ci}` : ""}${row.pr.merge_ready ? " · ready" : ""}`;
  const agents = includeAgents ? row.agents.map(checkoutAgentText) : [];
  const parts = [
    row.name + (row.host === "local" ? "" : "@" + row.host), origin, [branch, changes, pr].filter(Boolean).join(", "),
    ...row.trouble.map(t => troubleLabels[t]), ...agents,
  ];
  return prefix + parts.join("  ") + (row.finished ? "  (finished)" : "");
}

/** The plain-text board; `colored` adds terminal colour codes, so only output bound for a terminal asks for it. */
export function boardText(d: BoardDetails, now = Date.now(), colored = false) {
  const color = (s: string, c: string) => (c && colored ? `\x1b[${c}m${s}\x1b[0m` : s);
  const title = (s: string, c: string) => "\n" + color("▌ " + s, "1;" + c);
  const byId = new Map(d.blocks.map(b => [b.id, b]));
  const out = [
    color(" " + d.session + " ", "1;97;45") + " " + color(new Date(d.revision.observedAt).toTimeString().slice(0, 8), "2"),
    title(`INBOX (${d.merge.length + d.asks.length})`, "93"),
  ];
  for (const p of d.merge) out.push("  " + color("MERGE  ", "1;32") + p.url + "  " + p.tickets.join(","));
  for (const id of d.asks) {
    const b = byId.get(id);
    if (b) out.push("  " + color("ASK    ", "1;33") + color(cell(b.name, 20), "1") + " " + b.question.slice(0, 100));
  }
  out.push(title("PROGRESS", "94"));
  for (const p of d.progress) {
    out.push(`  ${cell(p.id, 10)} ${p.children.filter(c => c.stage === "done").length}/${p.children.length}  ${p.title.slice(0, 60)}`);
  }
  out.push(title("BLOCKS", "96"));
  for (const id of d.agents) {
    const b = byId.get(id);
    if (!b) continue;
    const min = b.since ? Math.floor((now - Date.parse(b.since)) / 60_000) : NaN;
    const age = !Number.isFinite(min) ? "-" : min < 60 ? min + "m" : min < 1440
      ? Math.floor(min / 60) + "h" + String(min % 60).padStart(2, "0") : Math.floor(min / 1440) + "d";
    const status = blockStatusText(b);
    out.push("  " + [color(cell(b.folder, 12), "2"), color(cell(b.name, 22), "1"),
      color(cell(status, 10), status === "working" ? "1;38;2;255;79;216" : ""),
      color(age.padStart(5), !Number.isFinite(min) || min < 15 ? "2" : min < 120 ? "33" : "31")].join(" "));
  }
  if (d.checkouts.length) {
    out.push(title("CHECKOUTS", "92"));
    for (const row of d.checkoutTree) out.push("  " + checkoutLine(row));
  }
  return out.join("\n");
}
