import { useNavigate } from "@tanstack/react-router";
import { usePostHog } from "@posthog/react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import type { EffortHome, SwitchTarget } from "../../../../shared/effort";
import { api, refreshEfforts, useEfforts, useLive } from "~/lib/api";
import { ModelList } from "../chat/ModelList";
import { effortLabel } from "../chat/ModelPicker.logic";
import { HarnessIcon, harnessName } from "../HarnessIcon";
import { Autocomplete, AutocompleteInput, AutocompleteItem, AutocompleteList, AutocompletePopup } from "../ui/autocomplete";
import { Button } from "../ui/button";
import { isElectron } from "../../env";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { SidebarInset } from "../ui/sidebar";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { newEffortProblem, recentCheckouts } from "./newEffort.logic";

const DEFAULT = "__default__"; // the effort Select's value for "the harness's own"

export function NewEffortPane() {
  const navigate = useNavigate();
  const posthog = usePostHog();
  const efforts = useEfforts() ?? [];
  const live = efforts.filter((e) => e.live && e.effort);
  const liveKey = live.map((e) => e.name).join("\n");
  // Suggestions from the boards the sidebar has loaded already (the main process answers them from its cache).
  const homes = useLive<EffortHome[]>(liveKey ? `homes#${liveKey}` : null, async () =>
    (await Promise.all(live.map((e) => api.board(e.name).catch(() => null)))).filter((h): h is EffortHome => Boolean(h)),
  {});
  // The ready harnesses with their models, from the global settings (no effort's own yet).
  const targets = useLive<SwitchTarget[]>(api.newTargets ? "newTargets" : null, () => api.newTargets!(), {}) ?? [];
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

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    try {
      const made = await api.newEffort!({
        name,
        dir: dir.replace(/(.)\/+$/, "$1"),
        ...(target && choice ? { agent: choice.agent, model: choice.model } : {}),
        ...(target && level !== DEFAULT ? { effort: level } : {}),
      });
      posthog?.capture("effort_started", {
        agent: choice?.agent ?? "default",
        model: choice?.model ?? "default",
        reasoning_level: level === DEFAULT ? "default" : level,
      });
      posthog?.logger.info("effort started", { agent: choice?.agent ?? "default" });
      toastManager.add({ type: "success", title: `${made.session} started`, description: "Its Orchestrator window is open in Rex." });
      void refreshEfforts();
      setBusy(false);
      void navigate({ to: "/$host/$effort", params: { host: "local", effort: made.name } });
    } catch (e) {
      posthog?.capture("effort_start_failed");
      posthog?.logger.error("effort start failed", { agent: choice?.agent ?? "default" });
      toastManager.add({ type: "error", title: "Could not start the effort", description: String(e) });
      setBusy(false);
    }
  };

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <WorkspacePageHeader electron={isElectron} className="border-b border-border">
        <h1 className="text-sm font-medium">New effort</h1>
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-8 sm:py-8">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          className="mx-auto w-full max-w-md space-y-5"
          aria-label="New effort"
          aria-busy={busy}
        >
          <p className="text-sm text-muted-foreground">
            Start a Rex session with an orchestrator in your project.
          </p>
          <fieldset disabled={busy} className="min-w-0 space-y-4">
            <div className="grid gap-1.5">
              <Label htmlFor="new-effort-name">Name</Label>
              <Input
                id="new-effort-name"
                size="sm"
                value={name}
                autoFocus={!window.matchMedia("(max-width: 767px)").matches}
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
                {dirProblem ?? "Where the orchestrator starts."}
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
                    className="h-48"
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
          </fieldset>
          <div className="flex justify-end">
            <Button type="submit" disabled={!ready || busy}>
              <PlusIcon />
              {busy ? "Starting…" : "Start effort"}
            </Button>
          </div>
        </form>
      </div>
    </SidebarInset>
  );
}
