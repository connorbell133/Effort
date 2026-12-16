// The Agents page's dialogs. AddAgentDialog is ported from t3code apps/web/src/components/settings/
// AddProviderInstanceDialog.tsx and AddProviderInstanceWizardSteps.tsx: its Provider / Identity / Config steps become
// Start from (blank, or a copy of one) / Name; driver catalogs, ACP registry search, accent colours and sign-in are
// dropped. PromptDialog shows and edits a profile's prompt file through `rex-effort prompt`.
import { CheckIcon, CopyIcon, FileIcon } from "lucide-react";
import { useState } from "react";

import type { PromptFile } from "../../shared/effort";
import { api, useLive } from "../../lib/api";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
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
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { errorText } from "../../lib/errorText";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup, WizardSteps } from "../ui/wizard";
import { HarnessIcon, harnessName } from "../HarnessIcon";
import { KINDS, copyName, nameProblem, type Kind } from "./agentSettings.logic";

const STEPS = ["Start from", "Name"];

export function AddAgentDialog({
  kind,
  copy: initialCopy,
  scopeLabel,
  names,
  agents,
  prefill,
  onClose,
  onCreate,
}: {
  kind: "agent" | "profile";
  /** Duplicate: start on the Name step with this one copied. */
  copy: string | null;
  scopeLabel: string;
  /** Names taken: the agents or the profiles. */
  names: string[];
  /** Agent names, for a blank profile's agent. */
  agents: string[];
  /** A new harness of a kind: the built-in one's command, flags and dialogs. */
  prefill?: (kind: Kind) => Record<string, unknown>;
  onClose: () => void;
  /** Writes it; true when it was. extra lands on top of the copy (a blank agent's command, a profile's agent). */
  onCreate: (name: string, copy: string | null, extra: Record<string, unknown>) => Promise<boolean>;
}) {
  const [step, setStep] = useState(initialCopy ? 1 : 0);
  const [copy, setCopy] = useState<string | null>(initialCopy);
  const [name, setName] = useState(initialCopy ? copyName(initialCopy, names) : "");
  const [cmd, setCmd] = useState(() => (kind === "agent" && !initialCopy ? String(prefill?.("claude").cmd ?? "") : ""));
  const [agent, setAgent] = useState(agents[0] ?? "claude");
  // A new harness starts from a kind (or a copy); a profile from blank (null) or a copy.
  const [from, setFrom] = useState<Kind>("claude");
  const [busy, setBusy] = useState(false);
  const noun = kind === "agent" ? "harness" : "profile";
  const problem = nameProblem(name.trim(), names, kind === "agent" ? "harness" : "profile");
  const missing = !copy && kind === "agent" && !cmd.trim() ? "Give it a command." : null;
  const fresh = (n: string) => !n || n.endsWith("-copy") || /-copy-\d+$/.test(n) || (KINDS as readonly string[]).some((k) => n === k || n.startsWith(`${k}-`));
  const freeName = (base: string) => (names.includes(base) ? copyName(base, names) : base);

  const pick = (c: string | null) => {
    setCopy(c);
    if (c && fresh(name)) setName(copyName(c, names));
    setStep(1);
  };
  const pickKind = (k: Kind) => {
    setCopy(null);
    setFrom(k);
    setCmd(String(prefill?.(k).cmd ?? ""));
    if (fresh(name)) setName(freeName(k));
    setStep(1);
  };
  const create = async () => {
    if (problem || missing) return;
    setBusy(true);
    const extra = copy ? {} : kind === "agent" ? { ...prefill?.(from), kind: from, cmd: cmd.trim() } : { agent };
    const ok = await onCreate(name.trim(), copy, extra);
    setBusy(false);
    if (ok) {
      toastManager.add({ type: "success", title: `Added ${noun} ${name.trim()}`, description: `${scopeLabel}.` });
      onClose();
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <WizardPopup>
        <WizardHeader
          title={kind === "agent" ? "Add harness" : "Add profile"}
          description={
            kind === "agent"
              ? `A harness bursts can run: a kind of agent CLI, its command and the flags a profile turns into. Saved for ${scopeLabel.toLowerCase()}.`
              : `Who a burst is: an agent, a model, a prompt and a finish mode. Saved for ${scopeLabel.toLowerCase()}.`
          }
        >
          <WizardSteps
            steps={STEPS}
            currentStep={step}
            summaries={[copy ? `copy of ${copy}` : kind === "agent" ? harnessName(from) : "blank", null]}
            showSummaries
            onStepChange={(s) => setStep(Math.min(s, 1))}
          />
        </WizardHeader>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            if (step === 0) setStep(1);
            else void create();
          }}
        >
          <WizardPanel>
            {step === 0 ? (
              <div className="grid gap-1.5">
                {kind === "agent"
                  ? KINDS.map((k) => (
                      <button
                        key={k}
                        type="button"
                        aria-pressed={!copy && k === from}
                        onClick={() => pickKind(k)}
                        className={cn(
                          "flex w-full cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 text-left text-sm outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring",
                          !copy && k === from ? "border-primary/40 bg-primary/5" : "border-border/60",
                        )}
                      >
                        <HarnessIcon harness={k} className="size-4" />
                        <span className="min-w-0 flex-1">
                          <span className="block font-medium text-foreground">{harnessName(k)}</span>
                          <span className="block text-xs text-muted-foreground">
                            {String(prefill?.(k).cmd ?? "") || "Its command and flags are yours to give."}
                          </span>
                        </span>
                        {!copy && k === from ? <CheckIcon className="size-4 shrink-0 text-primary" /> : null}
                      </button>
                    ))
                  : null}
                {(kind === "agent" ? names : [null, ...names]).map((c) => (
                  <button
                    key={c ?? ""}
                    type="button"
                    aria-pressed={c === copy}
                    onClick={() => pick(c)}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 text-left text-sm outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring",
                      c === copy ? "border-primary/40 bg-primary/5" : "border-border/60",
                    )}
                  >
                    {c ? <CopyIcon className="size-4 shrink-0 text-muted-foreground" /> : <FileIcon className="size-4 shrink-0 text-muted-foreground" />}
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-foreground">{c ? `Copy of ${c}` : `Blank ${noun}`}</span>
                      <span className="block text-xs text-muted-foreground">
                        {c ? `Every value ${c} resolves to, under a new name.` : kind === "agent" ? "Only a command; add flags after." : "Only an agent; the rest is the built-in defaults."}
                      </span>
                    </span>
                    {c === copy ? <CheckIcon className="size-4 shrink-0 text-primary" /> : null}
                  </button>
                ))}
              </div>
            ) : (
              <div className="grid gap-4">
                <div className="grid gap-1.5">
                  <Label htmlFor="add-agent-name">Name</Label>
                  <Input
                    id="add-agent-name"
                    size="sm"
                    autoFocus
                    value={name}
                    onChange={(e) => setName(e.currentTarget.value)}
                    placeholder={kind === "agent" ? "codex" : "reviewer"}
                    aria-invalid={Boolean(name && problem)}
                    spellCheck={false}
                  />
                  {name && problem ? <p className="text-xs text-destructive-foreground">{problem}</p> : null}
                </div>
                {!copy && kind === "agent" ? (
                  <div className="grid gap-1.5">
                    <Label htmlFor="add-agent-cmd">Command</Label>
                    <Input
                      id="add-agent-cmd"
                      size="sm"
                      font="mono"
                      value={cmd}
                      onChange={(e) => setCmd(e.currentTarget.value)}
                      placeholder="codex --yolo"
                      spellCheck={false}
                    />
                  </div>
                ) : null}
                {!copy && kind === "profile" ? (
                  <div className="grid gap-1.5">
                    <Label>Agent</Label>
                    <Select value={agent} onValueChange={(v) => typeof v === "string" && setAgent(v)}>
                      <SelectTrigger size="sm" aria-label="Agent">
                        <SelectValue>{agent}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup alignItemWithTrigger={false}>
                        {agents.map((a) => (
                          <SelectItem key={a} value={a}>
                            {a}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                ) : null}
              </div>
            )}
          </WizardPanel>
          <WizardFooter
            leading={
              step === 1 ? (
                <Button type="button" variant="ghost" onClick={() => setStep(0)}>
                  Back
                </Button>
              ) : undefined
            }
          >
            <DialogClose render={<Button type="button" variant="ghost" />}>Cancel</DialogClose>
            {step === 0 ? (
              <Button type="submit">Next</Button>
            ) : (
              <Button type="submit" disabled={busy || Boolean(problem || missing)}>
                Add {noun}
              </Button>
            )}
          </WizardFooter>
        </form>
      </WizardPopup>
    </Dialog>
  );
}

export function RemoveDialog({
  what,
  where,
  onClose,
  onRemove,
}: {
  what: string;
  where: string;
  onClose: () => void;
  onRemove: () => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>Remove {what}?</DialogTitle>
          <DialogDescription>
            It is taken out of {where}. A copy left in another scope still applies.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" />}>Cancel</DialogClose>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              const ok = await onRemove();
              setBusy(false);
              if (ok) onClose();
            }}
          >
            Remove
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function PromptDialog({ effort, name, onClose }: { effort: string; name: string; onClose: () => void }) {
  const [stamp, setStamp] = useState(0);
  const file = useLive<PromptFile | Error>(`${effort}:${name}#${stamp}`, () => api.prompt!(effort, name).catch((e: unknown) => new Error(String(e))), {});
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const loaded = file && !(file instanceof Error) ? file : null;
  const text = draft ?? loaded?.text ?? "";

  const save = async (next: string | null) => {
    if (!api.promptSet) return;
    setBusy(true);
    try {
      await api.promptSet(effort, name, next);
      toastManager.add({ type: "success", title: next === null ? `${name}: back to the built-in` : `${name} saved` });
      if (next === null) {
        setDraft(null);
        setStamp((s) => s + 1);
      } else onClose();
    } catch (e) {
      toastManager.add({ type: "error", title: `Could not save ${name}`, description: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{name}</DialogTitle>
          <DialogDescription>
            {loaded
              ? loaded.source === "built-in"
                ? "The built-in prompt. Saving writes your copy to ~/.rex-effort/prompts, read by every effort."
                : `Your copy at ${loaded.path}, read by every effort.`
              : "The text that opens a burst's first message."}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {file === null ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : file instanceof Error ? (
            <p className="text-sm text-destructive-foreground">{file.message}</p>
          ) : (
            <Textarea
              aria-label={`${name} text`}
              dictate={{ effort }}
              className="font-mono text-xs"
              rows={14}
              value={text}
              onChange={(e) => setDraft(e.currentTarget.value)}
              spellCheck={false}
            />
          )}
        </DialogPanel>
        <DialogFooter className={loaded?.source === "global" && loaded.builtin ? "sm:justify-between" : undefined}>
          {loaded?.source === "global" && loaded.builtin ? (
            <Button variant="ghost" disabled={busy} onClick={() => void save(null)}>
              Use the built-in
            </Button>
          ) : null}
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <DialogClose render={<Button variant="ghost" />}>Cancel</DialogClose>
            <Button disabled={busy || !loaded || draft === null || draft === loaded.text} onClick={() => void save(text)}>
              Save
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
