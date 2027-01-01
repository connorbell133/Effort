// The gallery's sidebar, on the sample story: the storefront project with the Checkout redesign effort open.
import { useState } from "react";

import { Section } from "./GalleryParts";
import { EffortsZone, Sidebar, SidebarGroup } from "./Sidebar";
import { FooterBar, HealthLine, SetupGuide } from "./SidebarFooter";
import type { SidebarRow } from "./Sidebar.logic";

const row = (name: string, over: Partial<SidebarRow> = {}): SidebarRow => ({ id: name, kind: "burst", status: "running", name, pullRequest: null, harness: null, unread: false, ...over });

const LEAD = { row: row("Team lead", { kind: "lead", status: "waiting" }), rows: [row("dependency-bump", { pullRequest: "open" }), row("flaky-tests")] };
const EFFORTS = [
  {
    row: row("Checkout redesign", { kind: "effort", status: "asks" }),
    closedNote: "gift-cards is asking",
    rows: [
      row("gift-cards", { status: "asks", harness: "claude", ask: { question: "Refund to store credit now, or wait for the payments API?", reply: true } }),
      row("payment-form", { status: "asks", note: "Ready to merge", pullRequest: "ready", harness: "claude" }),
      row("promo-codes", { status: "failed", note: "3 tests failing", pullRequest: "failed", harness: "codex" }),
      row("cart-summary", { pullRequest: "open", harness: "claude" }),
      row("gift-cards-tests", { owner: "gift-cards", harness: "codex" }),
    ],
    finished: [row("order-emails", { status: "idle", pullRequest: "merged", harness: "claude" })],
    shells: [row("pnpm dev", { kind: "shell", owner: "cart-summary", port: ":5173" }), row("pnpm test --watch", { kind: "shell", status: "failed" })],
  },
  { row: row("Onboarding emails", { kind: "effort", status: "asks" }), closedNote: "Ship behind a flag, or wait?", rows: [row("welcome-series")] },
  { row: row("Mobile nav", { kind: "effort" }), rows: [row("drawer", { pullRequest: "open" })] },
  { row: row("Search filters", { kind: "effort", status: "idle" }), rows: [] },
];
const PROJECTS = [
  { key: "storefront", name: "storefront", note: "4 need you  ·  1 failed" },
  { key: "docs-site", name: "docs-site", note: "1 needs you" },
  { key: "billing", name: "billing" },
];

export function GallerySidebar() {
  const [project, setProject] = useState("storefront");
  const [open, setOpen] = useState<string | null>("Checkout redesign");
  const [leadOpen, setLeadOpen] = useState(true);
  const [selected, setSelected] = useState<string | null>("cart-summary");
  const [search, setSearch] = useState("");
  const [topLevel, setTopLevel] = useState(false);
  const [stopped, setStopped] = useState(true);
  const [sent, setSent] = useState("");
  const query = search.trim().toLowerCase();
  const shown = (rows: readonly SidebarRow[] = []) => rows.filter((r) => r.name.toLowerCase().includes(query) && !(topLevel && r.owner && !r.ask));
  const actions = (r: SidebarRow) =>
    r.kind === "burst" || r.kind === "shell"
      ? [{ label: "Open in Rex", onClick: () => {} }, { label: "Copy block id", onClick: () => {} }, "divider" as const, { label: r.kind === "shell" ? "Stop…" : "Retire…", danger: true, onClick: () => {} }]
      : [{ label: "Open in Rex", onClick: () => {} }];
  return (
    <Section title="Sidebar" note="Sample data. Click a row to select it; an effort row also opens it and closes the last one. Try the search, the filter and the project picker.">
      <div className="flex flex-wrap items-start gap-5">
        <Sidebar
          framed
          project={project}
          projects={PROJECTS}
          onProject={setProject}
          summary={PROJECTS.find((p) => p.key === project)?.note}
          elsewhere={project !== "docs-site"}
          search={search}
          onSearch={setSearch}
          footer={
            <>
              {stopped ? <HealthLine label="Engine stopped" action={{ label: "Start it", onClick: () => setStopped(false) }} /> : null}
              <SetupGuide done={2} total={3} onOpen={() => {}} />
              <FooterBar onProject={() => {}} onSettings={() => {}} />
            </>
          }
        >
          {query && !shown([LEAD.row, ...LEAD.rows]).length ? null : <SidebarGroup row={LEAD.row} revealed={!!query} open={leadOpen || !!query} onToggle={() => setLeadOpen((o) => !o)} onOpen={(r) => setSelected(r.id)} selected={selected} rows={shown(LEAD.rows)} actions={actions} />}
          <EffortsZone topLevel={topLevel} onTopLevel={setTopLevel} onNewEffort={() => {}} />
          {EFFORTS.map((e) => {
            const isOpen = open === e.row.name || !!query;
            // As on real data: a search drops an effort with nothing found in it.
            if (query && !shown([e.row, ...e.rows, ...(e.finished ?? []), ...(e.shells ?? [])]).length) return null;
            return (
              <SidebarGroup
                key={e.row.name}
                row={{ ...e.row, note: isOpen ? undefined : e.closedNote }}
                open={isOpen}
                onToggle={() => setOpen(isOpen ? null : e.row.name)}
                onOpen={(r) => {
                  setSelected(r.id);
                  if (r.kind === "effort") setOpen(r.name);
                }}
                selected={selected}
                rows={shown(e.rows)}
                finished={shown(e.finished)}
                shells={shown(e.shells)}
                revealed={!!query}
                actions={actions}
                onReply={(r, text) => setSent(`${r.name}: ${text}`)}
              />
            );
          })}
        </Sidebar>
        <p className="text-fact text-quiet">{sent ? `Sent to ${sent}` : "No reply sent yet"}</p>
      </div>
    </Section>
  );
}
