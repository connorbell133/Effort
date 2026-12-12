// The dashboard's session actions: the header buttons (burst, doctor, sweep, retire) and the burst form. Each runs
// through the bridge's EffortActions; a method the bridge does not have yet leaves its button disabled.
import { BrushCleaningIcon, EllipsisIcon, PowerIcon, StethoscopeIcon, ZapIcon, ArchiveIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { EffortActions, EffortHome, Profile } from "../../../../shared/effort";
import { api, useLive, useLiveState } from "~/lib/api";
import { SkillChoices } from "../skills/SkillChoices";
import { runLabel, skillPlan } from "../skills/skillChoices.logic";
import { upkeepPlan, type PlanSection } from "./dashboard.logic";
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

export function BurstDialog({
  home,
  profiles,
  profile,
  open,
  onOpenChange,
}: {
  home: Pick<EffortHome, "name" | "session">;
  profiles: Profile[];
  profile: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const fallback = profile ?? profiles.find((p) => p.default)?.name ?? profiles[0]?.name ?? "";
  const [picked, setPicked] = useState<string | null>(null);
  const name = picked ?? fallback;
  const chosen = profiles.find((p) => p.name === name);
  const [task, setTask] = useState("");
  const [repo, setRepo] = useState("");
  const [dir, setDir] = useState("");
  const [blockName, setBlockName] = useState("");
  const [busy, setBusy] = useState(false);
  // Run-only: skills left out (names) and added (paths). The profile is never edited from here.
  const [omitted, setOmitted] = useState<string[]>([]);
  const [added, setAdded] = useState<string[]>([]);
  const where = { profile: name, ...(repo.trim() ? { repo: repo.trim() } : {}), ...(dir.trim() ? { dir: dir.trim() } : {}), ...(added.length ? { skills: added } : {}) };
  // The CLI's own check, again when the window regains focus (after linking a skill in a terminal, say).
  const checked = useLiveState(open && api.burstCheck ? JSON.stringify([home.name, where]) : null, () => api.burstCheck!(home.name, where), { onFocus: true });
  const plan = skillPlan(checked.value, omitted);

  const ready = plan.ready && (!api.burstCheck || (!!checked.value && !checked.error && !checked.value.layout?.refused));
  const defaultPath = checked.error ? undefined : checked.value?.checkout;
  // Where it would work under the Checkout policy; a refusal says why and what is allowed.
  const layout = checked.error || checked.value?.layout?.error ? null : (checked.value?.layout ?? null);
  const inDirectory = chosen?.dir || chosen?.place === "dir";

  const close = (o: boolean) => {
    if (!o) {
      setOmitted([]);
      setAdded([]);
      setPicked(null);
      setTask("");
      setRepo("");
      setDir("");
      setBlockName("");
    }
    onOpenChange(o);
  };
  const submit = async () => {
    if (!api.burst || !task.trim() || !ready) return;
    setBusy(true);
    try {
      const started = await api.burst(home.name, {
        profile: name,
        task: task.trim(),
        ...(repo.trim() ? { repo: repo.trim() } : {}),
        ...(dir.trim() ? { dir: dir.trim() } : {}),
        ...(blockName.trim() ? { name: blockName.trim() } : {}),
        ...(added.length ? { skills: added } : {}),
        ...(plan.without.length ? { without: plan.without } : {}),
      });
      toastManager.add({ type: "success", title: "Burst started", description: started });
      close(false);
    } catch (e) {
      toastManager.add({ type: "error", title: "Could not start the burst", description: String(e) });
    } finally {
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
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="burst-repo">Repo</Label>
                <Input id="burst-repo" size="sm" value={repo} onChange={(e) => setRepo(e.currentTarget.value)} placeholder={!inDirectory && !dir.trim() ? defaultPath || "Orchestrator checkout" : "Choose a repo"} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="burst-dir">Directory</Label>
                <Input
                  id="burst-dir"
                  size="sm"
                  value={dir}
                  onChange={(e) => setDir(e.currentTarget.value)}
                  placeholder={inDirectory && !repo.trim() ? defaultPath || chosen?.dir || "Orchestrator directory" : "Choose a directory"}
                />
              </div>
            </div>
            {layout ? (
              <p className={layout.refused ? "text-xs text-destructive-foreground" : "text-xs text-muted-foreground"}>
                {layout.refused ??
                  (layout.new
                    ? `Writes in a new worktree ${layout.checkout} from ${layout.base ?? "HEAD"}${layout.base_commit ? ` (${layout.base_commit.slice(0, 10)})` : ""}.`
                    : `Works in ${layout.checkout} as ${layout.role === "helper" ? "a helper" : "the writer"}${layout.others?.length ? `, alongside ${layout.others.join(", ")}` : ""}.`)}
              </p>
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
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="ghost" />}>Cancel</DialogClose>
            <Button type="submit" disabled={!task.trim() || busy || !api.burst || !ready}>
              <ZapIcon />
              {runLabel("Start burst", plan)}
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

export function HeaderActions({ home, profiles }: { home: EffortHome; profiles: Profile[] | null }) {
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
      {profiles ? <BurstDialog home={home} profiles={profiles} profile={null} open={burstOpen} onOpenChange={setBurstOpen} /> : null}
    </div>
  );
}
