// The dashboard's session actions: the header buttons (burst, doctor, sweep, retire) and the burst form. Each runs
// through the bridge's EffortActions; a method the bridge does not have yet leaves its button disabled.
import { BrushCleaningIcon, EllipsisIcon, PowerIcon, StethoscopeIcon, ZapIcon, ArchiveIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import type { UpkeepAction, UpkeepOutcome, UpkeepPreview, UpkeepSelection } from "../../shared/upkeep";
import { BURST_NAME_MAX, burstNameProblem, type EffortActions, type EffortHome, type Profile } from "../../shared/effort";
import { api, everything, useEffortHome, useLive, useLiveState } from "../../lib/api";
import { supports, useSupports } from "../../lib/bridge";
import { burstRequests, withBurstRequestLock } from "../../lib/burstRecovery";
import { watchBurstSubmission } from "../../lib/burstConfirmation";
import { SkillChoices } from "../skills/SkillChoices";
import { runLabel, skillPlan } from "../skills/skillChoices.logic";
import { dashboardUpkeeps, upkeepInputs, upkeepPlan, type DashboardUpkeep, type PlanSection } from "./dashboard.logic";
import type { SessionKind } from "../../lib/effortState.logic";
import { archiveLines, archivePreview, archiveSummary, upkeepSentence } from "./archive.logic";
import { CheckoutPlanRow, type CheckoutProposal } from "./CheckoutMap";
import { BurstFailureNotice, BurstRecoveryNotice, useBurstRecovery } from "./BurstRecovery";
import { cn, isMacPlatform } from "../../lib/utils";
import { burstDrafts, checkoutOptions, isSubmitChord, RUN_NOW, runOptions, type PickerOption } from "./burstDialog.logic";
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
import { errorText } from "../../lib/errorText";

export const NOT_IN_BRIDGE = "The app's bridge cannot do this yet";
/** Whether this client can do the action: its declared methods (lib/bridge supports), not whether `api` defines it. */
export const has = (m: keyof EffortActions) => supports(m);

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

type BurstDialogProps = {
  home: Pick<EffortHome, "name" | "session"> & Partial<Pick<EffortHome, "blocks" | "checkouts" | "queue">>;
  profiles: Profile[];
  profile: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onProposal?: (proposal: CheckoutProposal | null) => void;
};

export function BurstDialog(props: BurstDialogProps) {
  return <BurstDialogForEffort key={props.home.name} {...props} />;
}

function BurstDialogForEffort({
  home,
  profiles,
  profile,
  open,
  onOpenChange,
  onProposal,
}: BurstDialogProps) {
  const fallback = profile ?? profiles.find((p) => p.default)?.name ?? profiles[0]?.name ?? "";
  const [picked, setPicked] = useState<string | null>(null);
  const name = picked ?? fallback;
  const chosen = profiles.find((p) => p.name === name);
  // A dismissed dialog keeps its typed task (EFT-264): reopening restores it.
  const [task, setTaskState] = useState(() => burstDrafts.get(home.name));
  const setTask = (t: string) => {
    setTaskState(t);
    burstDrafts.set(home.name, t);
  };
  const [checkout, setCheckout] = useState("automatic");
  const [path, setPath] = useState("");
  const [after, setAfter] = useState("");
  const [blockName, setBlockName] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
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
  const nameProblem = blockName.trim() ? burstNameProblem(blockName.trim()) : null;
  const where = { profile: name, ...target, ...(blockName.trim() ? { name: blockName.trim() } : {}), ...(added.length ? { skills: added } : {}) };
  // Refresh the host check when the window regains focus, including after a skill was linked in a terminal.
  const checked = useLiveState(open && validTarget && api.burstCheck ? JSON.stringify([home.name, where]) : null, () => api.burstCheck!(home.name, where), { onFocus: true });
  const plan = skillPlan(checked.value, omitted);

  const ready = validTarget && !nameProblem && plan.ready && (!api.burstCheck || (!!checked.value && !checked.error && !checked.value.layout?.refused && !checked.value.layout?.error));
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

  const close = (o: boolean, discard = false) => {
    if (!o) {
      setOmitted([]);
      setAdded([]);
      setPicked(null);
      if (discard) {
        burstDrafts.clear(home.name);
        setTaskState("");
      }
      setCheckout("automatic");
      setPath("");
      setAfter("");
      setBlockName("");
      recovery.clearFailure();
    }
    onOpenChange(o);
  };
  const recovery = useBurstRecovery(home.name, () => close(false, true), { inline: true });
  const submit = async () => {
    const launch = api.burst;
    if (!launch || !task.trim() || !ready || submitting.current || recovery.requestId) return;
    submitting.current = true;
    recovery.clearFailure();
    const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
    setBusy(true);
    try {
      await withBurstRequestLock(home.name, async () => {
        if (!burstRequests.reserve(home.name, requestId)) return;
        watchBurstSubmission(home.name, requestId);
        const result = await launch(home.name, {
          ...where, requestId,
          task: task.trim(),
          ...(plan.without.length ? { without: plan.without } : {}),
        });
        // A started or queued burst clears its draft even if the dialog has gone, so it is not restored to run twice.
        if (typeof result === "string" || !("message" in result)) burstDrafts.clear(home.name);
        recovery.present(requestId, result, { after });
      });
    } catch (e) {
      if (burstRequests.get(home.name) === requestId) recovery.report(requestId, errorText(e));
      else toastManager.add({ type: "error", title: "Could not start the burst", description: errorText(e) });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => close(o)}>
      <DialogPopup>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          onKeyDown={(e) => {
            if (!isSubmitChord(e.nativeEvent, isMacPlatform(navigator.platform))) return;
            e.preventDefault();
            void submit();
          }}
          className="contents"
        >
          <DialogHeader>
            <DialogTitle>Start a burst</DialogTitle>
            <DialogDescription>
              A new agent block in {home.session}, started by the orchestrator.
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
                <Label>Run</Label>
                <Picker label="Run" value={after || RUN_NOW} options={runOptions(predecessors)} onChange={(v) => setAfter(v === RUN_NOW ? "" : v)} />
              </div>
            ) : null}
            {after ? null : (
              <div className="grid gap-1.5">
                <Label>Checkout</Label>
                <Picker label="Checkout" value={checkout} options={checkoutOptions(known)} onChange={setCheckout} />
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
              <Input id="burst-name" size="sm" value={blockName} onChange={(e) => setBlockName(e.currentTarget.value)} placeholder="BURST-n, or the ticket id"
                maxLength={BURST_NAME_MAX} spellCheck={false} aria-invalid={nameProblem ? true : undefined} aria-describedby="burst-name-hint" />
              <p id="burst-name-hint" className={nameProblem ? "text-xs text-destructive-foreground" : "text-xs text-muted-foreground"}>
                {nameProblem ?? `Its block label, ${BURST_NAME_MAX} characters at most.${layout?.branch ? ` Branch: ${layout.branch}.` : ""}`}
              </p>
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
            <BurstFailureNotice recovery={recovery} />
            <BurstRecoveryNotice recovery={recovery} busy={busy} />
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="ghost" />} onClick={() => close(false, true)}>Cancel</DialogClose>
            <Button type="submit" disabled={!task.trim() || busy || !!recovery.requestId || !api.burst || !ready}>
              <ZapIcon />
              {runLabel(after ? "Approve and queue" : layout?.policy === "ask" ? "Approve and start" : "Start burst", plan)}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

/** One of the dialog's pickers, the same component as Profile so they look and work alike by keyboard (EFT-272). */
function Picker({ label, value, options, onChange }: { label: string; value: string; options: PickerOption[]; onChange: (v: string) => void }) {
  return (
    <Select value={value} onValueChange={(v) => typeof v === "string" && onChange(v)}>
      <SelectTrigger size="sm" aria-label={label} className="min-w-0">
        <SelectValue>{options.find((o) => o.value === value)?.label ?? value}</SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

// ---------- Doctor, sweep, retire ----------

export type Upkeep = "doctor" | UpkeepAction;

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
      "Write the final handoff, keep every block's chat in the archive and kill the Rex session (if it is still there). This ends every block in it and is not undone. The effort moves to Archived in the sidebar, its chats still readable. Its worktrees, branches and config file stay on disk, listed below.",
    run: "Archive effort",
    empty: "Nothing to archive.",
    destructive: true,
  },
};

async function upkeepPreview(kind: Upkeep, effort: string): Promise<UpkeepPreview> {
  if (kind === "doctor") return { lines: await api.doctor!(effort), resources: [] };
  if (!api.upkeepPreview) throw Error("Update Effort to preview and confirm cleanup.");
  return api.upkeepPreview(effort, kind);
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
                <label className={cn("flex min-w-0 items-start gap-3 px-3 py-1.5 text-sm", i.id && onSkip && "cursor-pointer hover:bg-accent/50")}>
                  {onSkip ? (
                    <Checkbox
                      checked={!!i.id && !skip?.has(i.id)}
                      disabled={!i.id}
                      onCheckedChange={(on) => i.id && onSkip(i.id, !on)}
                      aria-label={`${s.label}: ${i.name}`}
                    />
                  ) : null}
                  {/* Name, then what happens or why it is kept: each wraps (a 64-character name, a path), the detail on
                      the next line when the name leaves no room, so neither leaves the row nor is cut off. */}
                  <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 wrap-anywhere">
                    <span className={cn("min-w-0 font-medium", s.key !== "kept" && !(i.id && skip?.has(i.id)) && "text-foreground")}>{i.name}</span>
                    {i.detail ? <span className="min-w-0 text-xs text-muted-foreground">{i.detail}</span> : null}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Toast text with each line on its own line (a toast description is a paragraph, so no list markup). */
function ToastLines({ lines }: { lines: string[] }) {
  return (
    <>
      {lines.map((l, i) => (
        <span key={i} className="block">
          {l}
        </span>
      ))}
    </>
  );
}

/** Doctor's problems, as the engine reports them. */
function LinesView({ lines }: { lines: string[] }) {
  return (
    <ul className="space-y-1 rounded-lg bg-muted px-3 py-2 font-mono text-xs">
      {lines.map((l, i) => (
        <li key={i}>{l}</li>
      ))}
    </ul>
  );
}

/** Archive's preview: what it will do, in the app's words, then what it leaves on disk (worktrees, branches, the effort config). */
function ArchiveView({ lines }: { lines: string[] }) {
  const { steps, kept } = archivePreview(lines);
  const raw = archiveLines(lines).steps;
  return (
    <div className="space-y-4">
      <section aria-label="What Archive does">
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {steps.map((l, i) => (
            // close names uncommitted work file by file: what closing would strand.
            <li key={i} className={cn(raw[i]!.startsWith("uncommitted in ") && "text-warning-foreground")}>
              {l}
            </li>
          ))}
        </ul>
      </section>
      {kept.length ? (
        <section aria-label="Kept on disk">
          <h3 className="mb-1 flex items-baseline gap-1.5 text-xs font-medium text-muted-foreground">
            Kept on disk
            <span className="tabular-nums">{kept.length}</span>
          </h3>
          <p className="mb-1.5 text-xs text-muted-foreground">Archive leaves these in place. Sweep first to remove merged worktrees and branches.</p>
          <ul className="space-y-1 rounded-lg border border-border/70 px-3 py-2 text-xs text-muted-foreground">
            {kept.map((l, i) => (
              <li key={i} className="break-all">
                {upkeepSentence(l)}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

/** A dry run's lines, then the real one on confirm (doctor: the problems only). */
export function UpkeepDialog({ kind, effort, onClose }: { kind: Upkeep; effort: string; onClose: () => void }) {
  const u = UPKEEP[kind];
  const [revision, setRevision] = useState(0);
  const [outcomes, setOutcomes] = useState<UpkeepOutcome[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  // The preview is what the person confirms, so it follows the effort: an orchestrator retiring a burst, or a burst
  // writing files, shows here before the next press instead of making it stale.
  const preview = useLiveState<UpkeepPreview>(`${kind}:${effort}:${revision}`, () => upkeepPreview(kind, effort), {
    onChange: (c) => c.effort === effort || everything(c),
  });
  const inputs = upkeepInputs(useEffortHome(effort));
  const shownInputs = useRef(inputs);
  useEffect(() => {
    if (inputs === shownInputs.current) return;
    const first = shownInputs.current === null;
    shownInputs.current = inputs;
    if (!first) preview.retry();
  }, [inputs]);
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
    if (!preview.value || kind === "doctor" || !api.upkeepApply) return;
    const resources = preview.value.resources;
    const expected: UpkeepSelection[] = resources.filter(item => !item.skipKey || !skip.has(item.skipKey)).map(({ id, fingerprint }) => ({ id, fingerprint }));
    setBusy(true);
    setFailure(null);
    try {
      const done = await api.upkeepApply(effort, kind, expected, [...skip]);
      const issues = done.resources.filter(resource => resource.status === "failed" || resource.status === "stale")
        .map(resource => ({ ...resource, label: resources.find(item => item.id === resource.id)?.label ?? resource.label }));
      if (issues.length) {
        const completed = done.resources.filter(resource => resource.status === "applied");
        setOutcomes([...completed, ...issues]);
        setRevision(revision + 1);
        return;
      }
      const summary = planned(kind) ? upkeepPlan(done.lines).filter((s) => s.key !== "kept").map((s) => `${s.label}: ${s.items.length}`).join(" · ") : done.lines.join("\n");
      // Archive's result is a list: each step and each thing it kept on a line of its own.
      const description = kind === "close" && done.lines.length ? <ToastLines lines={archiveSummary(done.lines)} /> : summary || u.empty;
      toastManager.add({ type: "success", title: `${u.title} done`, description });
      onClose();
    } catch (e) {
      // The dialog stays open on its preview, so the failure is said there, beside the button that failed.
      setFailure(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const lines = preview.value?.lines ?? [];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{u.title}</DialogTitle>
          <DialogDescription>{u.description}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {failure ? (
            <p role="alert" className="mb-4 text-sm text-destructive-foreground">
              {u.title} failed: {failure}
            </p>
          ) : null}
          {outcomes.length > 0 ? (
            <ul className="mb-4 space-y-1 text-sm" aria-label="Cleanup results">
              {outcomes.map(item => (
                <li key={item.id} className={cn(item.reason && "text-warning-foreground")}>
                  {item.label} · {item.reason ?? "Applied"}
                </li>
              ))}
            </ul>
          ) : null}
          {preview.error ? (
            <p className="text-sm text-destructive-foreground">{preview.error}</p>
          ) : preview.value === null ? (
            <p className="text-sm text-muted-foreground">{kind === "doctor" ? "Checking…" : "Looking for what it would do…"}</p>
          ) : lines.length === 0 ? (
            <p className="text-sm text-muted-foreground">{u.empty}</p>
          ) : planned(kind) ? (
            <PlanView sections={upkeepPlan(lines)} {...(pick ? { skip, onSkip } : {})} />
          ) : kind === "close" ? (
            <ArchiveView lines={lines} />
          ) : (
            <LinesView lines={lines} />
          )}
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" />}>{u.run ? "Cancel" : "Close"}</DialogClose>
          {u.run ? (
            <Button variant={u.destructive ? "destructive" : "default"} onClick={() => void run()} disabled={busy || !preview.value?.resources.length || (planned(kind) && !picked(lines, skip))}>
              {u.run}
              {pick && picked(lines, skip) ? ` ${picked(lines, skip)}` : ""}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

const UPKEEP_BUTTONS: Record<DashboardUpkeep, { label: string; icon: ReactNode }> = {
  doctor: { label: "Doctor", icon: <StethoscopeIcon /> },
  sweep: { label: "Sweep", icon: <BrushCleaningIcon /> },
  retire: { label: "Retire", icon: <PowerIcon /> },
  close: { label: "Archive effort", icon: <ArchiveIcon /> },
};

export function HeaderActions({ home, kind, profiles, onProposal }: {
  home: EffortHome; kind: SessionKind | null; profiles: Profile[] | null; onProposal?: (proposal: CheckoutProposal | null) => void;
}) {
  const [upkeep, setUpkeep] = useState<Upkeep | null>(null);
  const [burstOpen, setBurstOpen] = useState(false);
  // Doctor runs checks on the host's own Rex and files: a browser client does not offer it at all. Sweep, Retire and
  // Archive effort are an effort's: a plain Rex session never offers them.
  const doctor = useSupports("doctor");
  const upkeeps = dashboardUpkeeps(kind, doctor).map((k) => ({ kind: k, ...UPKEEP_BUTTONS[k] }));
  return (
    <div className="ms-auto flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
      {/* Phones: Burst stays a button, the rest collapse into a menu (t3code's row actions menu). */}
      <div className="flex items-center gap-1 max-sm:hidden">
        {upkeeps.filter(u => u.kind !== "close").map((u) => (
          <ActionButton key={u.kind} available={has(u.kind === "close" ? "closeEffort" : u.kind)} label={u.label} icon={u.icon} onClick={() => setUpkeep(u.kind)} />
        ))}
      </div>
      <ActionButton
        available={has("burst") && !!profiles?.length}
        label="Burst"
        variant="outline"
        icon={<ZapIcon />}
        onClick={() => setBurstOpen(true)}
      />
      {upkeeps.length ? (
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
      ) : null}
      {upkeep ? <UpkeepDialog kind={upkeep} effort={home.name} onClose={() => setUpkeep(null)} /> : null}
      {profiles ? <BurstDialog home={home} profiles={profiles} profile={null} open={burstOpen} onOpenChange={setBurstOpen} onProposal={onProposal} /> : null}
    </div>
  );
}
