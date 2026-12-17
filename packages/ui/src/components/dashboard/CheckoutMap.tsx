// The checkout map on the effort dashboard: lanes are checkouts, not commits. A fork hangs under the checkout it came
// from on a solid line, any other checkout under its repository's main checkout on a dashed one (off its base). Each
// lane's tip shows its branch, uncommitted paths, PR and checks, and the agents working there as dots; trouble
// (missing, two writers, orphan) is marked; finished lanes fade and fold. A dot opens its agent's chat; a lane's name
// opens what the host can do with that checkout.
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, CopyIcon, FileDiffIcon, MessageSquareIcon, TriangleAlertIcon } from "lucide-react";
import { useMemo, useState, type CSSProperties } from "react";

import type { EffortHome } from "../../shared/effort";
import type { CheckoutIdentity } from "../../shared/advancedWorkflow";
import { checkoutIdentity, laneActions, type CheckoutAction } from "../../shared/checkoutActions";
import { agentText, laneEffort, mapLanes, mapRows, originText, TROUBLE_LABEL, type Lane, type MapAgent, type MapRow } from "../../shared/checkoutMap";
import { api, useEfforts, useEffortHomes, useLive } from "../../lib/api";
import { burstConfirmationRow } from "../../lib/burstConfirmation";
import { cn } from "../../lib/utils";
import { prStatus } from "../PrStatusIcon.logic";
import { PrStatusIcon } from "../PrStatusIcon";
import { SettingsSection } from "../settings/settingsLayout";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { errorText } from "../../lib/errorText";
import { dot, gutters, homeSource, mapEfforts, type Gutter } from "./CheckoutMap.logic";

const COLUMN = 16; // px per tree level
const x = (column: number) => column * COLUMN + COLUMN / 2;

export type CheckoutProposal = { effort: string; checkout?: string; name: string; detail: string };

export function CheckoutPlanRow({
  name, state, detail, confirmation,
}: { name: string; state: string; detail: string; confirmation?: { effort: string; id: string } }) {
  return (
    <div className="flex min-w-0 items-start gap-2 py-1 text-xs" data-checkout-plan={state.toLowerCase()}
      ref={confirmation ? burstConfirmationRow(confirmation.effort, "queue", confirmation.id) : undefined}
      data-burst-confirmation-row={confirmation ? true : undefined}>
      <span aria-hidden className="mt-1.5 w-6 shrink-0 border-t-2 border-dashed border-muted-foreground" />
      <div className="min-w-0 break-words">
        <span className="font-medium">{name}</span>
        <span className="ms-2 text-muted-foreground">{state}{detail ? ` · ${detail}` : ""}</span>
      </div>
    </div>
  );
}

function TreeGutter({ g, lane }: { g: Gutter; lane: Lane | null }) {
  const line = "absolute border-border";
  return (
    <div aria-hidden className="relative shrink-0 self-stretch" style={{ width: g.width * COLUMN + COLUMN }}>
      {g.rails.map((c) => (
        <span key={c} className={cn(line, "inset-y-0 border-s")} style={{ left: x(c) }} />
      ))}
      {g.elbow ? (
        <>
          <span
            className={cn(line, "top-0 border-s", g.elbow.dashed && "border-dashed")}
            style={{ left: x(g.elbow.column), height: g.elbow.through ? "100%" : "50%" }}
          />
          <span
            className={cn(line, "top-1/2 border-t", g.elbow.dashed && "border-dashed")}
            style={{ left: x(g.elbow.column), width: x(g.node) - x(g.elbow.column) }}
          />
        </>
      ) : null}
      {g.down ? <span className={cn(line, "top-1/2 bottom-0 border-s")} style={{ left: x(g.node) }} /> : null}
      {lane ? (
        <>
          {/* the lane itself, running to its tip */}
          <span className={cn(line, "top-1/2 right-0 border-t-2", lane.finished && "opacity-50")} style={{ left: x(g.node) }} />
          <span
            className={cn(
              "absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 border-2",
              lane.checkout.kind === "main" ? "rounded-[2px]" : "rounded-full",
              lane.checkout.missing ? "border-destructive bg-background" : lane.trouble.length ? "border-warning bg-warning" : lane.finished ? "border-muted-foreground/50 bg-background" : "border-foreground/70 bg-foreground/70",
            )}
            style={{ left: x(g.node) }}
          />
        </>
      ) : null}
    </div>
  );
}

/** An agent's dot: shape and words carry its state; working pulses unless motion is reduced; a helper is outlined. */
function AgentDot({ agent, open }: { agent: MapAgent; open: () => void }) {
  const d = dot(agent);
  const shape =
    d.shape === "triangle" ? (
      <path d="M6 1.5 L10.5 10 L1.5 10 Z" fill="currentColor" />
    ) : d.shape === "ring" ? (
      <circle cx="6" cy="6" r="3.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
    ) : d.shape === "check" ? (
      <path d="M2.5 6.5 L5 9 L9.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    ) : (
      <circle cx="6" cy="6" r="4" fill="currentColor" />
    );
  return (
    <button
      type="button"
      onClick={open}
      data-agent={agent.id}
      data-agent-state={agent.state}
      aria-label={`${agent.name} (${agent.effort}): ${d.label}. Open its chat`}
      title={`${agentText(agent)} · ${agent.effort}`}
      className="inline-flex min-h-6 min-w-0 items-center gap-1 rounded-sm px-0.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
    >
      <svg
        viewBox="0 0 12 12"
        aria-hidden
        className={cn("size-3.5 shrink-0 overflow-visible", d.tone, d.pulse && "motion-safe:animate-pulse")}
      >
        {d.outlined ? <circle cx="6" cy="6" r="6.25" fill="none" stroke="currentColor" strokeWidth="1" strokeDasharray="2 1.5" /> : null}
        {shape}
      </svg>
      <span className="max-w-32 truncate text-foreground/85" title={agent.name}>{agent.name}</span>
      <span className={cn("shrink-0 text-muted-foreground", agent.state === "needs-you" && "font-medium text-warning-foreground")}>{d.label.split(",")[0]}</span>
    </button>
  );
}

function Tip({ lane }: { lane: Lane }) {
  const c = lane.checkout;
  const status = lane.pr ? prStatus({ state: lane.pr.state as "open", ci: lane.pr.ci as "pass" | null, merge_ready: lane.pr.merge_ready }) : null;
  const where = c.branch ?? (c.kind === "jj" ? "jj workspace" : c.kind === "folder" ? "folder" : "detached");
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
      {/* The whole branch, which is what gets cut, and the commit it is at (EFT-350). */}
      <span className="max-w-56 truncate font-mono text-foreground/80" title={c.head ? `${where} at ${c.head}` : where}>
        {where}
      </span>
      {c.missing ? null : (
        <span className={cn("tabular-nums", c.changes ? "text-foreground/80" : undefined)}>
          {c.changes == null ? "changes unknown" : c.changes ? `${c.changes} uncommitted` : "clean"}
        </span>
      )}
      {lane.pr && status ? (
        <a
          href={lane.pr.url}
          target="_blank"
          rel="noreferrer"
          className={cn("inline-flex items-center gap-1 font-mono tabular-nums hover:underline", status.color)}
          aria-label={`PR #${lane.pr.n}: ${status.label}`}
          title={status.label}
        >
          <PrStatusIcon status={status} className="size-3.5" />#{lane.pr.n}
          <span className="font-sans">{lane.pr.state !== "open" ? lane.pr.state : lane.pr.ci ? `checks ${lane.pr.ci}` : ""}</span>
        </a>
      ) : null}
    </span>
  );
}

type Pending = { lane: Lane; effort: string; action: CheckoutAction; expected?: CheckoutIdentity } | null;

/** Confirms a lane action (and asks a fork's name), then runs it through the bridge: the CLI's refusal is the error. */
function ActionDialog({ pending, close }: { pending: Pending; close: () => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const a = pending?.action;
  const run = async () => {
    if (!pending || !api.checkoutAction) return;
    setBusy(true);
    try {
      const out = await api.checkoutAction(pending.effort, pending.action.id, pending.lane.checkout.path,
        a?.needsName ? name.trim() : undefined, pending.expected);
      toastManager.add({ type: "success", title: `${pending.action.label.replace("…", "")}: ${pending.lane.name}`, description: out || undefined });
      setName("");
      close();
    } catch (e) {
      toastManager.add({ type: "error", title: `Could not ${pending.action.id} ${pending.lane.name}`, description: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!pending} onOpenChange={(o) => !o && close()}>
      <DialogPopup>
        <form className="contents" onSubmit={(e) => { e.preventDefault(); void run(); }}>
          <DialogHeader>
            <DialogTitle>{a ? `${a.label.replace("…", "")} ${pending!.lane.name}` : ""}</DialogTitle>
            <DialogDescription>
              {a?.description}
            </DialogDescription>
          </DialogHeader>
          {a?.needsName ? (
            <DialogPanel>
              <div className="grid gap-1.5">
                <Label htmlFor="checkout-action-name">Name</Label>
                <Input id="checkout-action-name" size="sm" value={name} onChange={(e) => setName(e.currentTarget.value)} autoFocus />
              </div>
            </DialogPanel>
          ) : null}
          <DialogFooter>
            <DialogClose render={<Button variant="ghost" />}>Cancel</DialogClose>
            <Button type="submit" variant={a?.destructive ? "destructive" : "default"} disabled={busy || (a?.needsName && !name.trim())}>
              {a?.label.replace("…", "")}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function LaneMenu({ lane, home, available, openChat, act }: {
  lane: Lane;
  home: EffortHome;
  available: string[];
  openChat: (a: MapAgent, changes?: boolean) => void;
  act: (p: NonNullable<Pending>) => void;
}) {
  const writer = lane.agents.find((a) => a.role === "writer");
  const actions = laneActions(lane.checkout, available);
  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            data-lane-name={lane.name}
            className="inline-flex min-h-6 min-w-0 items-center gap-1 rounded-sm text-sm font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          />
        }
      >
        <span className="truncate font-mono" title={lane.name}>{lane.name}</span>
        {lane.host !== "local" ? <span className="text-xs font-normal text-muted-foreground">@{lane.host}</span> : null}
      </MenuTrigger>
      <MenuPopup align="start" side="bottom">
        {writer ? (
          <>
            <MenuItem onClick={() => openChat(writer)}>
              <MessageSquareIcon />
              Open {writer.name}'s chat
            </MenuItem>
            <MenuItem onClick={() => openChat(writer, true)}>
              <FileDiffIcon />
              Show changes
            </MenuItem>
          </>
        ) : null}
        <MenuItem
          onClick={() =>
            void navigator.clipboard.writeText(lane.checkout.path).then(
              () => toastManager.add({ type: "success", title: "Copied the checkout's path" }),
              (e) => toastManager.add({ type: "error", title: "Could not copy", description: errorText(e) }),
            )
          }
        >
          <CopyIcon />
          Copy path
        </MenuItem>
        {actions.length ? <MenuSeparator /> : null}
        {actions.map((a) => (
          <MenuItem key={a.id} variant={a.destructive ? "destructive" : "default"} onClick={() => act({ lane, effort: laneEffort(lane, home.name, a), action: a })}>
            {a.label}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

export function CheckoutMapSection({ home, proposal }: { home: EffortHome; proposal?: CheckoutProposal | null }) {
  const navigate = useNavigate();
  const efforts = useEfforts();
  const names = mapEfforts(home.name, home.host, efforts);
  const homes = useEffortHomes(names);
  const [scope, setScope] = useState<"project" | "effort">("project");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState<Pending>(null);
  const offered = useLive(api.checkoutActions ? home.name : null, () => api.checkoutActions!(home.name), { onFocus: true, keep: `checkoutActions\n${home.name}` }) ?? [];
  // Nothing to run on a host that is away; the Board shown is its last one.
  const available = efforts?.some((e) => e.name === home.name && e.host === home.host && e.away) ? [] : offered;
  const lanes = useMemo(() => mapLanes(homes.flatMap((h) => (h ? [homeSource(h)] : []))), [homes]);
  const byKey = useMemo(() => new Map(lanes.map((l) => [l.key, l])), [lanes]);
  const project = names.length > 1;
  const visibleHomes = project && scope === "project" ? homes : [home];
  const queued = visibleHomes.flatMap((effort) => (effort?.queue ?? []).map((entry) => ({ effort: effort!.name, entry })));
  const rows: MapRow[] = mapRows(lanes, { effort: project && scope === "effort" ? home.name : null, expanded });
  const listedPaths = new Set(rows.flatMap((row) => row.kind === "lane" ? [row.lane.checkout.path] : []));
  const proposed = proposal?.effort === home.name ? proposal : null;
  const queueRow = ({ effort, entry }: (typeof queued)[number]) => (
    <CheckoutPlanRow
      key={JSON.stringify([effort, entry.name])}
      name={entry.name}
      state={entry.status === "starting" ? "Starting" : entry.status === "failed" ? "Failed to start" : "Queued"}
      detail={`after ${entry.after_name}${project ? ` in ${effort}` : ""}${entry.error ? ` · ${entry.error}` : ""}`}
      confirmation={entry.identity ? { effort, id: entry.identity } : undefined}
    />
  );
  const g = gutters(rows);
  const openChat = (a: MapAgent, changes = false) =>
    void navigate({ to: "/$host/$effort/$block", params: { host: a.host, effort: a.effort, block: a.id }, ...(changes ? { search: { panel: "changes" } } : {}) });
  const beginAction = (selection: NonNullable<Pending>) => {
    const selectedHome = selection.effort === home.name ? home : homes.find((h) => h?.name === selection.effort);
    const checkout = selectedHome?.checkouts?.find(c => c.path === selection.lane.checkout.path);
    setPending({ ...selection, expected: checkout && checkoutIdentity(checkout) });
  };
  const toggle = (key: string) =>
    setExpanded((s) => {
      const next = new Set(s);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  if (!home.checkouts) return null; // an older CLI: no checkouts in its board
  return (
    <SettingsSection
      title="Checkouts"
      description={
        project
          ? `Every checkout of this project's ${names.length} efforts. A fork hangs under the checkout it came from; a dashed line is off a base. A dot opens its agent's chat; a checkout's name, what you can do with it.`
          : "Every checkout of this effort. A fork hangs under the checkout it came from; a dashed line is off a base. A dot opens its agent's chat; a checkout's name, what you can do with it."
      }
      titleAction={
        project ? (
          <div role="group" aria-label="Checkouts shown" className="flex rounded-md border p-0.5">
            <Button size="xs" variant={scope === "project" ? "secondary" : "ghost-muted"} aria-pressed={scope === "project"} onClick={() => setScope("project")}>
              Project
            </Button>
            <Button size="xs" variant={scope === "effort" ? "secondary" : "ghost-muted"} aria-pressed={scope === "effort"} onClick={() => setScope("effort")}>
              This effort
            </Button>
          </div>
        ) : null
      }
    >
      <div role="list" aria-label="Checkout map" data-checkout-map className="py-1">
        {rows.length === 0 ? <p className="px-4 py-3 text-sm text-muted-foreground">No checkouts yet.</p> : null}
        {rows.map((row, i) => {
          if (row.kind === "fold")
            return (
              <div key={row.key} role="listitem" className="flex min-h-8 items-stretch px-3 sm:px-4">
                <TreeGutter g={g[i]!} lane={null} />
                <button
                  type="button"
                  aria-expanded={row.open}
                  onClick={() => toggle(row.parentKey)}
                  className="inline-flex items-center gap-1 self-center rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ChevronRightIcon className={cn("size-3.5 motion-safe:transition-transform", row.open && "rotate-90")} />
                  {row.count} finished {row.count === 1 ? "checkout" : "checkouts"} {row.open ? "· fold" : ""}
                </button>
              </div>
            );
          const l = row.lane;
          return (
            <div
              key={row.key}
              role="listitem"
              data-lane={l.checkout.path}
              data-finished={l.finished || undefined}
              style={{ "--depth": row.depth } as CSSProperties}
              className={cn("flex min-h-11 items-stretch px-3 sm:px-4", l.finished && "opacity-55")}
            >
              <TreeGutter g={g[i]!} lane={l} />
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1 py-1.5">
                <div className="flex min-w-0 flex-col sm:w-44 sm:shrink-0">
                  <LaneMenu lane={l} home={home} available={available} openChat={openChat} act={beginAction} />
                  <span className="truncate text-xs text-muted-foreground" title={`${originText(l, byKey)}${l.finished ? " · finished" : ""}`}>
                    {originText(l, byKey)}
                    {l.finished ? " · finished" : ""}
                  </span>
                </div>
                <Tip lane={l} />
                {l.trouble.length ? (
                  <span className="flex items-center gap-1">
                    {l.trouble.map((t) => (
                      <Badge key={t} size="sm" variant={t === "missing" || t === "two-writers" ? "error" : "warning"} data-trouble={t}>
                        <TriangleAlertIcon aria-hidden className="size-3" />
                        {TROUBLE_LABEL[t]}
                      </Badge>
                    ))}
                  </span>
                ) : null}
                {l.agents.length ? (
                  <span className="ms-auto flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5" aria-label={`Agents in ${l.name}`}>
                    {l.agents.map((a) => (
                      <AgentDot key={a.id} agent={a} open={() => openChat(a)} />
                    ))}
                  </span>
                ) : null}
                {queued.some(({ entry }) => entry.checkout === l.checkout.path) ? (
                  <div className="w-full ps-2">{queued.filter(({ entry }) => entry.checkout === l.checkout.path).map(queueRow)}</div>
                ) : null}
                {proposed?.checkout === l.checkout.path ? (
                  <div className="w-full ps-2"><CheckoutPlanRow name={proposed.name} state="Proposed" detail={proposed.detail} /></div>
                ) : null}
              </div>
            </div>
          );
        })}
        {queued.filter(({ entry }) => !entry.checkout || !listedPaths.has(entry.checkout)).map((item) => (
          <div key={JSON.stringify([item.effort, item.entry.name])} role="listitem" className="px-4">{queueRow(item)}</div>
        ))}
        {proposed && (!proposed.checkout || !listedPaths.has(proposed.checkout)) ? (
          <div role="listitem" className="px-4"><CheckoutPlanRow name={proposed.name} state="Proposed" detail={proposed.detail} /></div>
        ) : null}
      </div>
      <ActionDialog pending={pending} close={() => setPending(null)} />
    </SettingsSection>
  );
}
