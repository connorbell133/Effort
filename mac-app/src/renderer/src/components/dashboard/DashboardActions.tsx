// The dashboard's session actions: the header buttons (burst, doctor, sweep, retire) and the burst form. Each runs
// through the bridge's EffortActions; a method the bridge does not have yet leaves its button disabled.
import { BrushCleaningIcon, EllipsisIcon, PowerIcon, StethoscopeIcon, ZapIcon, ArchiveIcon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { burstResultLine } from "../../../../shared/burstResult";
import type { BurstCreateReceipt, EffortActions, EffortHome, Profile } from "../../../../shared/effort";
import { api, useLive, useLiveState } from "~/lib/api";
import { burstRequests, subscribeBurstRequests, withBurstRequestLock } from "~/lib/burstRecovery";
import { SkillChoices } from "../skills/SkillChoices";
import { runLabel, skillPlan } from "../skills/skillChoices.logic";
import { upkeepPlan, type PlanSection } from "./dashboard.logic";
import { CheckoutPlanRow, type CheckoutProposal } from "./CheckoutMap";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

export const NOT_IN_BRIDGE = "The app's bridge cannot do this yet";
export const has = (m: keyof EffortActions) => typeof api[m] === "function";

/** A button that explains itself when its bridge method is missing. */
export function ActionButton(props: { available: boolean; label: string; icon: ReactNode; onClick: () => void; variant?: "ghost" | "outline" }) {
  const button = (
    <Button size="xs" variant={props.variant ?? "ghost"} disabled={!props.available} onClick={props.onClick}>
      {props.icon}
      {props.label}
    </Button>
  );
  if (props.available) return button;
  return (
    <SharedTooltipTrigger render={<span className="inline-flex" />} label={NOT_IN_BRIDGE}>
      {button}
    </SharedTooltipTrigger>
  );
}

// ---------- Burst ----------

/** The Start a burst dialog's warning when the profile finishes on a PR and the checkout has no GitHub origin. */
export function noRemoteWarning(until: string): string {
  return `This checkout has no GitHub remote, so "until ${until}" cannot open a pull request. The burst finishes on its commits and report instead, with no PR.`;
}

export function BurstDialog({
  home,
  profiles,
  profile,
  open,
  onOpenChange,
  onProposal,
}: {
  home: Pick<EffortHome, "name" | "session"> & Partial<Pick<EffortHome, "blocks" | "checkouts" | "queue">>;
  profiles: Profile[];
  profile: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onProposal?: (proposal: CheckoutProposal | null) => void;
}) {
  const fallback = profile ?? profiles.find((p) => p.default)?.name ?? profiles[0]?.name ?? "";
  const [picked, setPicked] = useState<string | null>(null);
  const name = picked ?? fallback;
  const chosen = profiles.find((p) => p.name === name);
  const [task, setTask] = useState("");
  const [checkout, setCheckout] = useState("automatic");
  const [path, setPath] = useState("");
  const [after, setAfter] = useState("");
  const [blockName, setBlockName] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const pendingRequest = useSyncExternalStore(subscribeBurstRequests, () => burstRequests.get(home.name));
  const [recoveryMessage, setRecoveryMessage] = useState<{ id: string; message: string } | null>(null);
  const pendingMessage = recoveryMessage?.id === pendingRequest ? recoveryMessage.message : "The host has not confirmed this burst.";
  const showRecovery = (id: string, message: string) => setRecoveryMessage({ id, message });
  // Run-only: skills left out (names) and added (paths). The profile is never edited from here.
  const [omitted, setOmitted] = useState<string[]>([]);
  const [added, setAdded] = useState<string[]>([]);
  const known = (home.checkouts ?? []).filter((c) => !c.missing);
  const predecessors = [
    ...(home.blocks ?? []).filter((b) => b.role === "agent" && b.checkout).map((b) => ({ id: b.id, name: b.name })),
    ...(home.queue ?? []).filter((b) => b.checkout && b.status !== "failed").map((b) => ({ id: b.name, name: b.name })),
  ];
  const target = after ? { after } : checkout === "new" ? { repo: path.trim() }
    : checkout === "directory" ? { dir: path.trim() }
    : checkout.startsWith("path:") ? { dir: checkout.slice(5) } : {};
  const validTarget = after ? predecessors.some((b) => b.id === after)
    : ["new", "directory"].includes(checkout) ? !!path.trim()
    : checkout === "automatic" || known.some((c) => "path:" + c.path === checkout);
  const where = { profile: name, ...target, ...(blockName.trim() ? { name: blockName.trim() } : {}), ...(added.length ? { skills: added } : {}) };
  // Refresh the host check when the window regains focus, including after a skill was linked in a terminal.
  const checked = useLiveState(open && validTarget && api.burstCheck ? JSON.stringify([home.name, where]) : null, () => api.burstCheck!(home.name, where), { onFocus: true });
  const plan = skillPlan(checked.value, omitted);

  const ready = validTarget && plan.ready && (!api.burstCheck || (!!checked.value && !checked.error && !checked.value.layout?.refused && !checked.value.layout?.error));
  // Where it would work under the Checkout policy; a refusal says why and what is allowed.
  const layout = checked.error || checked.value?.layout?.error ? null : (checked.value?.layout ?? null);
  const first = predecessors.find((b) => b.id === after);
  const planName = blockName.trim() || layout?.branch || "New burst";
  const planDetail = layout ? `${first ? `after ${first.name} · ` : ""}${layout.checkout} · ${layout.role}${layout.base_commit ? ` · base ${layout.base_commit.slice(0, 10)}` : ""}${layout.others?.length ? ` · with ${layout.others.join(", ")}` : ""}` : "";
  const proposedPath = layout && !layout.refused ? layout.checkout : undefined;
  useEffect(() => {
    onProposal?.(open && proposedPath ? { effort: home.name, checkout: proposedPath, name: planName, detail: planDetail } : null);
    return () => onProposal?.(null);
  }, [home.name, onProposal, open, planName, planDetail, proposedPath]);

  const close = (o: boolean) => {
    if (!o) {
      setOmitted([]);
      setAdded([]);
      setPicked(null);
      setTask("");
      setCheckout("automatic");
      setPath("");
      setAfter("");
      setBlockName("");
    }
    onOpenChange(o);
  };
  const presentReceipt = (requestId: string, result: string | BurstCreateReceipt) => {
    if (burstRequests.get(home.name) !== requestId) return;
    if (typeof result !== "string" && result.requestId !== requestId) {
      showRecovery(requestId, "The host replied with a different request ID.");
      return;
    }
    if (typeof result !== "string" && "message" in result && result.phase !== "failed") {
      showRecovery(requestId, result.message);
      return;
    }
    burstRequests.clear(home.name, requestId);
    if (typeof result === "string") {
      toastManager.add({ type: "success", title: after ? "Burst submitted" : "Burst started", description: result });
    } else if ("message" in result) {
      toastManager.add({ type: "error", title: "Could not start the burst", description: result.message });
      return;
    } else {
      const waiting = result.phase === "starting" || (result.phase === "started" && result.harness === "waiting");
      toastManager.add({ type: "success", title: waiting ? "Burst starting" : result.phase === "queued" ? "Burst submitted" : "Burst started", description: burstResultLine(result) });
    }
    close(false);
  };
  const checkRequest = async () => {
    if (!pendingRequest || !api.operationLookup || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      const receipt = await api.operationLookup(home.name, pendingRequest);
      if (receipt?.result.phase === "uncertain" && receipt.evidence?.rexBlock === "present") {
        showRecovery(pendingRequest, "Rex still shows the block from this request. Its launch did not finish confirming.");
      } else if (receipt) presentReceipt(pendingRequest, receipt.result);
      else showRecovery(pendingRequest, "The host has no saved result for this request yet.");
    } catch (error) {
      showRecovery(pendingRequest, String(error));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };
  const dismissRequest = async () => {
    if (!pendingRequest || submitting.current) return;
    try {
      const dismissed = await withBurstRequestLock(home.name, () => burstRequests.clear(home.name, pendingRequest));
      if (!dismissed) showRecovery(pendingRequest, "Another app window is still waiting for this request.");
    } catch (error) {
      showRecovery(pendingRequest, String(error));
    }
  };
  const submit = async () => {
    const launch = api.burst;
    if (!launch || !task.trim() || !ready || submitting.current || pendingRequest) return;
    submitting.current = true;
    const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
    setBusy(true);
    try {
      await withBurstRequestLock(home.name, async () => {
        if (!burstRequests.reserve(home.name, requestId)) return;
        const result = await launch(home.name, {
          ...where, requestId,
          task: task.trim(),
          ...(plan.without.length ? { without: plan.without } : {}),
        });
        presentReceipt(requestId, result);
      });
    } catch (e) {
      if (burstRequests.get(home.name) === requestId) showRecovery(requestId, String(e));
      else toastManager.add({ type: "error", title: "Could not start the burst", description: String(e) });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogPopup>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          className="contents"
        >
          <DialogHeader>
            <DialogTitle>Start a burst</DialogTitle>
            <DialogDescription>
              A new agent block in {home.session}, started by the orchestrator. Runs <code>rex-effort burst</code>.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-4">
            <div className="grid gap-1.5">
              <Label>Profile</Label>
              <Select
                value={name}
                onValueChange={(v) => {
                  if (typeof v !== "string") return;
                  setPicked(v);
                  setOmitted([]);
                  setAdded([]);
                }}
              >
                <SelectTrigger size="sm" aria-label="Profile">
                  <SelectValue>{name}</SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  {profiles.map((p) => (
                    <SelectItem key={p.name} value={p.name}>
                      {p.name}
                      {p.default ? " (default)" : ""}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              {chosen ? (
                <p className="text-xs text-muted-foreground">
                  {chosen.agent}
                  {chosen.model ? ` · ${chosen.model}` : ""}
                  {chosen.effort ? ` · ${chosen.effort}` : ""} · until {chosen.until} · {chosen.place}
                </p>
              ) : null}
            </div>
            {chosen?.model_warning && <p role="status" className="text-xs text-warning">{chosen.model_warning}</p>}
            {checked.value?.pr_without_remote && chosen ? (
              <p role="status" className="text-xs text-warning">{noRemoteWarning(chosen.until)}</p>
            ) : null}
            <div className="grid gap-1.5">
              <Label htmlFor="burst-task">Task</Label>
              <Textarea
                id="burst-task"
                size="sm"
                dictate={{ effort: home.name }}
                value={task}
                onChange={(e) => setTask(e.currentTarget.value)}
                placeholder="What to do, or a ticket id"
              />
            </div>
            {predecessors.length || after ? (
              <div className="grid gap-1.5">
                <Label htmlFor="burst-after">Run</Label>
                <select id="burst-after" className="min-h-8 rounded-md border bg-background px-2 text-sm" value={after} onChange={(e) => setAfter(e.currentTarget.value)}>
                  <option value="">Now</option>
                  {predecessors.map((b) => <option key={b.id} value={b.id}>After {b.name} is accepted</option>)}
                </select>
              </div>
            ) : null}
            {after ? null : (
              <div className="grid gap-1.5">
                <Label htmlFor="burst-checkout">Checkout</Label>
                <select id="burst-checkout" className="min-h-8 min-w-0 rounded-md border bg-background px-2 text-sm" value={checkout} onChange={(e) => setCheckout(e.currentTarget.value)}>
                  <option value="automatic">Automatic</option>
                  {known.map((c) => <option key={c.path} value={"path:" + c.path}>{c.path}</option>)}
                  <option value="new">New worktree from a repo</option>
                  <option value="directory">Use another directory</option>
                </select>
                {checkout === "new" || checkout === "directory" ? (
                  <Input aria-label={checkout === "new" ? "Repo path" : "Directory path"} size="sm" value={path}
                    onChange={(e) => setPath(e.currentTarget.value)} placeholder="/path/to/checkout" />
                ) : null}
              </div>
            )}
            {layout ? (
              layout.refused ? <p className="text-xs text-destructive-foreground">{layout.refused}</p> :
              <CheckoutPlanRow name={planName} state="Proposed" detail={planDetail} />
            ) : null}
            <div className="grid gap-1.5">
              <Label htmlFor="burst-name">Name</Label>
              <Input id="burst-name" size="sm" value={blockName} onChange={(e) => setBlockName(e.currentTarget.value)} placeholder="from the task" />
            </div>
            {api.burstCheck ? (
              <SkillChoices
                check={checked.value}
                error={checked.error}
                retry={checked.retry}
                omitted={omitted}
                onOmit={(n, out) => setOmitted((o) => (out ? [...o, n] : o.filter((x) => x !== n)))}
                added={added}
                onAdd={(path) => setAdded((a) => [...a, path])}
              />
            ) : null}
            {pendingRequest && <div className="space-y-2">
              <p role="status" className="text-xs text-muted-foreground">
                {pendingMessage} Check the Board or Rex for the burst. Request {pendingRequest}.
              </p>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void dismissRequest()}>Dismiss after checking</Button>
            </div>}
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="ghost" />}>Cancel</DialogClose>
            {pendingRequest && api.operationLookup && <Button type="button" variant="outline" disabled={busy} onClick={() => void checkRequest()}>Check request</Button>}
            <Button type="submit" disabled={!task.trim() || busy || !!pendingRequest || !api.burst || !ready}>
              <ZapIcon />
              {runLabel(after ? "Approve and queue" : layout?.policy === "ask" ? "Approve and start" : "Start burst", plan)}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

// ---------- Doctor, sweep, retire ----------

export type Upkeep = "doctor" | "sweep" | "retire" | "close";

const UPKEEP: Record<Upkeep, { title: string; description: string; run?: string; empty: string; destructive?: boolean }> = {
  doctor: { title: "Doctor", description: "What is broken in this effort.", empty: "Nothing is broken." },
  sweep: {
    title: "Sweep",
    description: "Clear finished work: retire done blocks, remove merged worktrees and branches, update checkouts.",
    run: "Sweep",
    empty: "Nothing to sweep.",
  },
  retire: { title: "Retire", description: "Close blocks that are done.", run: "Retire", empty: "Nothing to retire." },
  close: {
    title: "Archive effort",
    description:
      "Write the final handoff, keep every block's chat in the archive and kill the Rex session (if it is still there). This ends every block in it and is not undone. The effort moves to Archived in the sidebar, its chats still readable.",
    run: "Archive effort",
    empty: "Nothing to archive.",
    destructive: true,
  },
};

function upkeepCall(kind: Upkeep, effort: string, dry: boolean, skip: string[] = []) {
  if (kind === "doctor") return api.doctor!(effort);
  if (kind === "close") return api.closeEffort!(effort, dry);
  if (kind === "sweep") return api.sweep!(effort, dry, skip);
  return api[kind]!(effort, dry);
}

const planned = (kind: Upkeep) => kind === "sweep" || kind === "retire";
/** What a run would change: the plan's rows minus kept ones and those unchecked. */
const picked = (lines: string[], skip: ReadonlySet<string>) =>
  upkeepPlan(lines)
    .filter((s) => s.key !== "kept")
    .flatMap((s) => s.items)
    .filter((i) => !i.id || !skip.has(i.id)).length;

/**
 * Sweep's plan: one titled list per kind of change, each row checked (what sweep recommends), then what is kept and
 * why, muted and not pickable. Unchecking a row leaves it alone (`sweep --skip`).
 */
function PlanView({ sections, skip, onSkip }: { sections: PlanSection[]; skip?: ReadonlySet<string>; onSkip?: (id: string, skipped: boolean) => void }) {
  return (
    <div className="space-y-4">
      {sections.every((s) => s.key === "kept") ? <p className="text-sm text-muted-foreground">Nothing to sweep.</p> : null}
      {sections.map((s) => (
        <section key={s.key} className={cn(s.key === "kept" && "text-muted-foreground")}>
          <h3 className="mb-1.5 flex items-baseline gap-1.5 text-xs font-medium text-muted-foreground">
            {s.label}
            <span className="tabular-nums">{s.items.length}</span>
          </h3>
          <ul className="divide-y divide-border/60 rounded-lg border border-border/70">
            {s.items.map((i) => (
              <li key={`${i.name} ${i.detail ?? ""}`} title={i.title}>
                <label className={cn("flex min-w-0 items-center gap-3 px-3 py-1.5 text-sm", i.id && onSkip && "cursor-pointer hover:bg-accent/50")}>
                  {onSkip ? (
                    <Checkbox
                      checked={!!i.id && !skip?.has(i.id)}
                      disabled={!i.id}
                      onCheckedChange={(on) => i.id && onSkip(i.id, !on)}
                      aria-label={`${s.label}: ${i.name}`}
                    />
                  ) : null}
                  <span className={cn("shrink-0 font-medium", s.key !== "kept" && !(i.id && skip?.has(i.id)) && "text-foreground")}>{i.name}</span>
                  {i.detail ? <span className="min-w-0 truncate text-xs text-muted-foreground">{i.detail}</span> : null}
                </label>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** A dry run's lines, then the real one on confirm (doctor: the problems only). */
export function UpkeepDialog({ kind, effort, onClose }: { kind: Upkeep; effort: string; onClose: () => void }) {
  const u = UPKEEP[kind];
  const preview = useLive<string[] | Error>(`${kind}:${effort}`, () => upkeepCall(kind, effort, true).catch((e: unknown) => new Error(String(e))), {});
  const [busy, setBusy] = useState(false);
  const [skip, setSkip] = useState<ReadonlySet<string>>(new Set());
  const pick = kind === "sweep";
  const onSkip = (id: string, skipped: boolean) =>
    setSkip((s) => {
      const next = new Set(s);
      if (skipped) next.add(id);
      else next.delete(id);
      return next;
    });
  const run = async () => {
    setBusy(true);
    try {
      const done = await upkeepCall(kind, effort, false, [...skip]);
      const summary = planned(kind) ? upkeepPlan(done).filter((s) => s.key !== "kept").map((s) => `${s.label}: ${s.items.length}`).join(" · ") : done.join("\n");
      toastManager.add({ type: "success", title: `${u.title} done`, description: summary || u.empty });
      onClose();
    } catch (e) {
      toastManager.add({ type: "error", title: `${u.title} failed`, description: String(e) });
    } finally {
      setBusy(false);
    }
  };
  const lines = Array.isArray(preview) ? preview : [];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{u.title}</DialogTitle>
          <DialogDescription>{u.description}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {preview === null ? (
            <p className="text-sm text-muted-foreground">{kind === "doctor" ? "Checking…" : "Looking for what it would do…"}</p>
          ) : preview instanceof Error ? (
            <p className="text-sm text-destructive-foreground">{preview.message}</p>
          ) : lines.length === 0 ? (
            <p className="text-sm text-muted-foreground">{u.empty}</p>
          ) : planned(kind) ? (
            <PlanView sections={upkeepPlan(lines)} {...(pick ? { skip, onSkip } : {})} />
          ) : (
            <ul className="space-y-1 rounded-lg bg-muted px-3 py-2 font-mono text-xs">
              {lines.map((l, i) => (
                // close names uncommitted work file by file: what closing would strand.
                <li key={i} className={cn(l.startsWith("uncommitted in ") && "text-warning-foreground")}>
                  {l}
                </li>
              ))}
            </ul>
          )}
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" />}>{u.run ? "Cancel" : "Close"}</DialogClose>
          {u.run ? (
            <Button variant={u.destructive ? "destructive" : "default"} onClick={() => void run()} disabled={busy || lines.length === 0 || (planned(kind) && !picked(lines, skip))}>
              {u.run}
              {pick && picked(lines, skip) ? ` ${picked(lines, skip)}` : ""}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function HeaderActions({ home, profiles, onProposal }: { home: EffortHome; profiles: Profile[] | null; onProposal?: (proposal: CheckoutProposal | null) => void }) {
  const [upkeep, setUpkeep] = useState<Upkeep | null>(null);
  const [burstOpen, setBurstOpen] = useState(false);
  const upkeeps = [
    { kind: "doctor", label: "Doctor", icon: <StethoscopeIcon /> },
    { kind: "sweep", label: "Sweep", icon: <BrushCleaningIcon /> },
    { kind: "retire", label: "Retire", icon: <PowerIcon /> },
    { kind: "close", label: "Archive effort", icon: <ArchiveIcon /> },
  ] as const;
  return (
    <div className="ms-auto flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
      {/* Phones: Burst stays a button, the rest collapse into a menu (t3code's row actions menu). */}
      <div className="flex items-center gap-1 max-sm:hidden">
        {upkeeps.filter(u => u.kind !== "close").map((u) => (
          <ActionButton key={u.kind} available={has(u.kind)} label={u.label} icon={u.icon} onClick={() => setUpkeep(u.kind)} />
        ))}
      </div>
      <ActionButton
        available={has("burst") && !!profiles?.length}
        label="Burst"
        variant="outline"
        icon={<ZapIcon />}
        onClick={() => setBurstOpen(true)}
      />
      <Menu>
        <MenuTrigger
          render={<Button size="icon-xs" variant="ghost-muted" aria-label="More actions" />}
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          {upkeeps.map((u) => (
            <MenuItem key={u.kind} disabled={!has(u.kind === "close" ? "closeEffort" : u.kind)} onClick={() => setUpkeep(u.kind)}>
              {u.icon}
              {u.label}
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
      {upkeep ? <UpkeepDialog kind={upkeep} effort={home.name} onClose={() => setUpkeep(null)} /> : null}
      {profiles ? <BurstDialog home={home} profiles={profiles} profile={null} open={burstOpen} onOpenChange={setBurstOpen} onProposal={onProposal} /> : null}
    </div>
  );
}
