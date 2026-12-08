// The sidebar's "+": `rex-effort new` from the app. A new Rex session with an Orchestrator window (in the folder, on the
// harness and model picked here) and its effort config; then the new effort's dashboard opens.
import { useNavigate } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import type { EffortHome, SwitchTarget } from "../../../../shared/effort";
import { api, refreshEfforts, useEfforts, useLive } from "~/lib/api";
import { ModelList } from "../chat/ModelList";
import { effortLabel } from "../chat/ModelPicker.logic";
import { HarnessIcon, harnessName } from "../HarnessIcon";
import { Autocomplete, AutocompleteInput, AutocompleteItem, AutocompleteList, AutocompletePopup } from "../ui/autocomplete";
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
import { toastManager } from "../ui/toast";
import { newEffortProblem, recentCheckouts } from "./newEffort.logic";

const DEFAULT = "__default__"; // the effort Select's value for "the harness's own"

export function NewEffortDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const efforts = useEfforts() ?? [];
  const live = efforts.filter((e) => e.live && e.effort);
  const liveKey = live.map((e) => e.name).join("\n");
  // Suggestions from the boards the sidebar has loaded already (the main process answers them from its cache).
  const homes = useLive<EffortHome[]>(open && liveKey ? `homes#${liveKey}` : null, async () =>
    (await Promise.all(live.map((e) => api.board(e.name).catch(() => null)))).filter((h): h is EffortHome => Boolean(h)),
  {});
  // The ready harnesses with their models, from the global settings (no effort's own yet).
  const targets = useLive<SwitchTarget[]>(open && api.newTargets ? "newTargets" : null, () => api.newTargets!(), {}) ?? [];
  const checkouts = recentCheckouts(homes ?? []);

  const [name, setName] = useState("");
  const [dir, setDir] = useState("");
  // null: the CLI's default, claude on its own default model
  const [choice, setChoice] = useState<{ agent: string; model: string } | null>(null);
  const [level, setLevel] = useState(DEFAULT);
  const target = choice && targets.find((t) => t.agent === choice.agent);
  const chosen = target?.models.find((m) => m.id === choice?.model);
  const [busy, setBusy] = useState(false);
  const problem = newEffortProblem(name, efforts);
  const dirProblem = dir && !dir.startsWith("/") ? "An absolute path, starting with /." : null;
  const ready = Boolean(name && dir && !problem && !dirProblem && api.newEffort);

  const done = () => {
    setName("");
    setDir("");
    setChoice(null);
    setLevel(DEFAULT);
    onOpenChange(false);
  };
  // Esc, the ×, Cancel: not while `new` runs (its session is being made).
  const close = (o: boolean) => {
    if (busy) return;
    if (o) onOpenChange(true);
    else done();
  };
  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    try {
      const made = await api.newEffort!({
        name,
        dir: dir.replace(/(.)\/+$/, "$1"),
        ...(target && choice ? { agent: choice.agent, model: choice.model } : {}),
        ...(target && level !== DEFAULT ? { effort: level } : {}),
      });
      toastManager.add({ type: "success", title: `${made.session} started`, description: "Its Orchestrator window is open in Rex." });
      void refreshEfforts();
      setBusy(false);
      done(); // not close(): its `busy` is still this render's true
      void navigate({ to: "/$host/$effort", params: { host: "local", effort: made.name } });
    } catch (e) {
      toastManager.add({ type: "error", title: "Could not start the effort", description: String(e) });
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
            <DialogTitle>New effort</DialogTitle>
            <DialogDescription>
              A new Rex session with an Orchestrator and a Board. Runs <code>rex-effort new</code>.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-4">
            <div className="grid gap-1.5">
              <Label htmlFor="new-effort-name">Name</Label>
              <Input
                id="new-effort-name"
                size="sm"
                value={name}
                autoFocus
                maxLength={64}
                spellCheck={false}
                aria-invalid={problem ? true : undefined}
                onChange={(e) => setName(e.currentTarget.value)}
                placeholder="Payments v2"
              />
              <p className={problem ? "text-xs text-destructive-foreground" : "text-xs text-muted-foreground"}>
                {problem ?? "The Rex session's label."}
              </p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="new-effort-dir">Working directory</Label>
              <Autocomplete items={checkouts} mode="list" openOnInputClick value={dir} onValueChange={(v) => setDir(v)}>
                <AutocompleteInput
                  id="new-effort-dir"
                  size="sm"
                  spellCheck={false}
                  aria-invalid={dirProblem ? true : undefined}
                  placeholder={checkouts[0] ?? "/Users/you/Development/repos/project"}
                />
                {checkouts.length ? (
                  <AutocompletePopup>
                    <AutocompleteList>
                      {(c: string) => (
                        <AutocompleteItem key={c} value={c} className="font-mono text-xs sm:text-xs">
                          {c}
                        </AutocompleteItem>
                      )}
                    </AutocompleteList>
                  </AutocompletePopup>
                ) : null}
              </Autocomplete>
              <p className={dirProblem ? "text-xs text-destructive-foreground" : "text-xs text-muted-foreground"}>
                {dirProblem ?? "Where the orchestrator starts. Suggestions: where your efforts work."}
              </p>
            </div>
            <div className="grid gap-1.5">
              <Label id="new-effort-agent">Orchestrator</Label>
              {targets.length ? (
                <div role="group" aria-labelledby="new-effort-agent" className="overflow-hidden rounded-lg border border-input" data-new-effort-models>
                  <ModelList
                    groups={targets}
                    activeKey={choice ? `${choice.agent}/${choice.model}` : null}
                    onPick={(row) => {
                      const t = targets.find((x) => x.agent === row.agent);
                      setChoice({ agent: row.agent!, model: row.id });
                      if (!t?.efforts.includes(level)) setLevel(DEFAULT);
                    }}
                    className="h-60"
                  />
                </div>
              ) : null}
              <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                <HarnessIcon harness={target?.kind ?? "claude"} className="size-3" />
                <span className="truncate">
                  {target && chosen
                    ? `${harnessName(target.kind)} · ${chosen.label}${level !== DEFAULT ? ` · ${effortLabel(level)}` : ""}, in the working directory.`
                    : "Claude Code on its default model, in the working directory."}
                </span>
              </p>
            </div>
            {target?.efforts.length ? (
              <div className="grid gap-1.5">
                <Label>Effort</Label>
                <Select value={level} onValueChange={(v) => typeof v === "string" && setLevel(v)}>
                  <SelectTrigger size="sm" aria-label="Orchestrator effort">
                    <SelectValue>{level === DEFAULT ? "Harness default" : effortLabel(level)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup alignItemWithTrigger={false}>
                    <SelectItem value={DEFAULT}>Harness default</SelectItem>
                    {target.efforts.map((l) => (
                      <SelectItem key={l} value={l}>
                        {effortLabel(l)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="ghost" disabled={busy} />}>Cancel</DialogClose>
            <Button type="submit" disabled={!ready || busy}>
              <PlusIcon />
              {busy ? "Starting…" : "Start effort"}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
