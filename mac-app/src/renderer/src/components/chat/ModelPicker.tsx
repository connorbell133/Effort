// The composer model picker, with keyboard shortcuts and a bottom sheet on phones.
import { CheckIcon, ZapIcon } from "lucide-react";
import { usePostHog } from "@posthog/react";
import { useRef, useState, type KeyboardEvent, type RefObject } from "react";

import type { BlockModels, SwitchTarget } from "../../../../shared/effort";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { api, useLive, useLiveState } from "~/lib/api";
import { SkillChoices } from "../skills/SkillChoices";
import { runLabel, skillPlan } from "../skills/skillChoices.logic";
import { useGT } from "~/lib/i18n";
import { cn } from "~/lib/utils";
import { HarnessIcon, harnessName } from "../HarnessIcon";
import { Button } from "../ui/button";
import { Dialog, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Sheet, SheetPopup, SheetTitle } from "../ui/sheet";
import { toastManager } from "../ui/toast";
import { ModelList } from "./ModelList";
import { currentModel, effortLabel, pickCommand, shown, triggerText, type ModelRow, type Pending, type Pick } from "./ModelPicker.logic";

// ComposerControl's "sm" size.
const CONTROL =
  "relative inline-flex min-w-0 shrink cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-(--control-radius) border border-transparent px-2 h-7 font-medium text-foreground/80 text-base outline-none hover:bg-accent hover:text-foreground data-popup-open:bg-accent data-popup-open:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-64 sm:text-sm pointer-coarse:after:absolute pointer-coarse:after:size-full pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 [&_svg]:pointer-events-none [&_svg]:shrink-0";
const COLUMN_ROW =
  "flex h-8 w-full shrink-0 cursor-pointer items-center gap-2 rounded-sm px-2 text-left text-sm text-foreground outline-none hover:bg-foreground/[0.09] focus-visible:bg-foreground/[0.09] disabled:cursor-not-allowed disabled:opacity-64";
const FOOTER_SEGMENT =
  "flex h-6 cursor-pointer items-center justify-center gap-1 px-2 text-muted-foreground text-xs outline-none first:rounded-l-md last:rounded-r-md hover:text-foreground data-checked:bg-input/72 data-checked:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

export function ModelPicker({
  effort,
  blockId,
  models,
  open,
  onOpenChange,
}: {
  effort: string;
  blockId: string;
  models: BlockModels;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const posthog = usePostHog();
  const phone = useMediaQuery("max-sm");
  const searchRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<Pending>({});
  const [request, setRequest] = useState<ModelRow | null>(null);
  const [switching, setSwitching] = useState(false);
  const [omitted, setOmitted] = useState<string[]>([]);
  // Checked before anything is asked of the block: a harness that cannot use a launched skill is refused here, and
  // again by the CLI before it touches the running agent.
  const checked = useLiveState(
    request?.agent && api.switchCheck ? JSON.stringify([effort, blockId, request.agent, request.id]) : null,
    () => api.switchCheck!(effort, blockId, request!.agent!, request!.id),
    { onFocus: true },
  );
  const plan = skillPlan(checked.value, omitted);
  const targets = useLive(
    open && api.switchTargets && api.switchHarness ? `${effort}/${blockId}/${models.harness}` : null,
    () => api.switchTargets!(effort, blockId),
    { onFocus: true },
  );
  const current = shown(models.current, pending);
  const text = triggerText(models.models, current);
  const label = [harnessName(models.harness), text.model, text.effort, current.fast ? gt`Fast` : null].filter(Boolean).join(" · ");

  const pick = (p: Pick) => {
    let line: string;
    try {
      line = pickCommand(models, p);
    } catch (e) {
      toastManager.add({ type: "error", title: gt`Could not change it`, description: String(e) });
      return;
    }
    const key = Object.keys(p)[0] as keyof Pending;
    const value = "model" in p ? (models.models.find((m) => m.id === p.model)?.label ?? p.model) : Object.values(p)[0];
    setPending((prev) => ({ ...prev, [key]: { value, base: models.current[key] } }));
    api.send(effort, blockId, line).catch((e: unknown) => {
      setPending(({ [key]: _, ...rest }) => rest);
      toastManager.add({ type: "error", title: gt`Could not send ${{ line }}`, description: String(e) });
    });
  };

  const trigger = (
    <>
      <HarnessIcon harness={models.harness} className="size-3.5" />
      <span className="min-w-0 truncate" data-chat-provider-model-picker-label>
        {text.model}
      </span>
      {text.effort ? <span className="shrink-0 font-normal text-muted-foreground">· {text.effort}</span> : null}
      {current.fast ? <ZapIcon aria-hidden className="size-3 fill-current text-muted-foreground" /> : null}
    </>
  );
  const body = (
    <PickerBody
      models={models}
      targets={targets ?? []}
      current={current}
      onPick={pick}
      onSwitch={(row) => {
        onOpenChange(false);
        setRequest(row);
      }}
      searchRef={searchRef}
      phone={phone}
    />
  );

  const switchAgent = async () => {
    if (!request?.agent || !api.switchHarness || switching || !plan.ready) return;
    setSwitching(true);
    try {
      await api.switchHarness(effort, blockId, request.agent, request.id, plan.without.length ? plan.without : undefined);
      posthog?.capture("agent_harness_switched", {
        from_harness: models.harness,
        to_harness: request.kind,
        to_model: request.id,
        skills_omitted_count: plan.without.length,
      });
      setPending({});
      setRequest(null);
      setOmitted([]);
    } catch (e) {
      toastManager.add({ type: "error", title: gt`Could not switch agent`, description: String(e) });
    } finally {
      setSwitching(false);
    }
  };
  const confirmation = request && (
    <Dialog open onOpenChange={(next) => !next && !switching && (setRequest(null), setOmitted([]))}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt`Switch to ${{ harness: harnessName(request.kind) }} · ${{ model: request.label }}?`}</DialogTitle>
          <DialogDescription>{gt`This restarts the agent with a handoff summary. Earlier messages stay in this chat. Only the summary carries into the new session.`}</DialogDescription>
        </DialogHeader>
        {api.switchCheck ? (
          <DialogPanel>
            <SkillChoices
              check={checked.value}
              error={checked.error}
              retry={checked.retry}
              omitted={omitted}
              onOmit={(n, out) => setOmitted((o) => (out ? [...o, n] : o.filter((x) => x !== n)))}
            />
          </DialogPanel>
        ) : null}
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" />} disabled={switching}>{gt`Cancel`}</DialogClose>
          <Button onClick={() => void switchAgent()} disabled={switching || !plan.ready}>
            {switching ? gt`Switching…` : runLabel(gt`Switch agent`, plan)}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );

  if (phone) {
    return (
      <>
        {confirmation}
        <button type="button" className={CONTROL} aria-label={gt`Model: ${{ label }}`} title={label} onClick={() => onOpenChange(true)} data-model-picker-trigger>
          {trigger}
        </button>
        <Sheet open={open} onOpenChange={onOpenChange}>
          <SheetPopup side="bottom" showCloseButton={false} className="rounded-t-2xl" data-model-picker>
            <SheetTitle className="sr-only">{gt`Model and effort`}: {label}</SheetTitle>
            {body}
          </SheetPopup>
        </Sheet>
      </>
    );
  }
  return (
    <>
      {confirmation}
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger
          render={<button type="button" className={cn(CONTROL, "max-w-56")} aria-label={gt`Model: ${{ label }}`} title={label} data-model-picker-trigger />}
        >
          {trigger}
        </PopoverTrigger>
        <PopoverPopup
          initialFocus={searchRef}
          side="top"
          align="end"
          collisionAvoidance={{ side: "shift", align: "shift" }}
          className="before:hidden"
          padding="none"
          touchBackdrop
          data-model-picker
        >
          {body}
        </PopoverPopup>
      </Popover>
    </>
  );
}

function PickerBody({
  models,
  targets,
  onSwitch,
  current,
  onPick,
  searchRef,
  phone,
}: {
  models: BlockModels;
  targets: readonly SwitchTarget[];
  onSwitch: (row: ModelRow) => void;
  current: BlockModels["current"];
  onPick: (p: Pick) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  phone: boolean;
}) {
  const gt = useGT();
  const active = currentModel(models.models, current.model);
  const effortRef = useRef<HTMLDivElement>(null);
  // The selected level, else the first: where focus goes after a model pick or → from the search.
  const focusEffort = () =>
    (effortRef.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? effortRef.current?.querySelector<HTMLElement>("button"))?.focus();
  const pickModel = (row: ModelRow) => {
    if (row.agent) return onSwitch(row);
    onPick({ model: row.id });
    requestAnimationFrame(focusEffort);
  };

  return (
    <div className="flex max-h-(--available-height) flex-col max-sm:max-h-[calc(100dvh-3rem)]">
      {/* One fixed height, so a search never resizes the popup. */}
      <div className={cn("flex min-h-0", phone ? "flex-col" : "h-86.5")}>
        <ModelList
          groups={[{ agent: null, kind: models.harness, models: models.models }, ...targets]}
          activeKey={active ? `/${active.id}` : null}
          onPick={pickModel}
          searchRef={searchRef}
          onSearchArrowRight={focusEffort}
          jumpKeys
          className={phone ? "h-64 w-full" : "w-screen max-w-80"}
        />
        <div
          ref={effortRef}
          data-model-picker-effort
          className={cn("flex min-h-0 flex-col bg-muted/40", phone ? "w-full border-t border-border/70" : "w-44 shrink-0 border-l border-border/70")}
          onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
            if (e.key === "ArrowLeft") {
              e.preventDefault();
              searchRef.current?.focus();
              return;
            }
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
            const i = rows.findIndex((r) => r === document.activeElement);
            const next = rows[Math.min(rows.length - 1, Math.max(0, i + (e.key === "ArrowDown" ? 1 : -1)))];
            e.preventDefault();
            next?.focus();
            next?.scrollIntoView({ block: "nearest" });
          }}
        >
          {/* Matches the search row's box, so one rule runs across the top of the popup. */}
          <div className="shrink-0 px-3 pt-2.5">
            <div className="flex h-8.25 -translate-y-px items-center gap-2 border-b border-border/70 pb-1.5 text-sm">
              <span className="text-muted-foreground">{gt`Effort`}</span>
              <span className="ms-auto min-w-0 truncate text-muted-foreground text-xs">{active?.label ?? current.model ?? ""}</span>
            </div>
          </div>
          <div
            role="radiogroup"
            aria-label={gt`Effort`}
            className={cn("flex min-h-0 flex-1 gap-0.5 overflow-y-auto overscroll-contain px-2 pt-2.5 pb-1.5", phone ? "flex-row flex-wrap" : "flex-col")}
          >
            {models.efforts.length ? (
              models.efforts.map((level) => {
                const selected = level === current.effort;
                return (
                  <button
                    key={level}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    tabIndex={selected || (current.effort === null && level === models.efforts[0]) ? 0 : -1}
                    className={cn(COLUMN_ROW, phone && "w-auto")}
                    onClick={() => onPick({ effort: level })}
                  >
                    <span className="min-w-0 flex-1 truncate">{effortLabel(level)}</span>
                    {selected ? <CheckIcon aria-hidden className="size-3.5" /> : null}
                  </button>
                );
              })
            ) : (
              <div className="flex h-8 items-center px-2 text-muted-foreground text-sm">{gt`No effort levels`}</div>
            )}
          </div>
        </div>
      </div>
      {models.fast ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-border/70 bg-muted/40 px-3 py-2">
          <div role="radiogroup" aria-label={gt`Speed`} className="flex rounded-lg bg-input/40 p-0.5">
            {([false, true] as const).map((fast) => (
              <button
                key={String(fast)}
                type="button"
                role="radio"
                aria-checked={(current.fast === true) === fast}
                data-checked={(current.fast === true) === fast || undefined}
                className={FOOTER_SEGMENT}
                onClick={() => onPick({ fast })}
              >
                {fast ? <ZapIcon aria-hidden className="size-3 fill-current" /> : null}
                {fast ? gt({ context: "response speed" })`Fast` : gt({ context: "response speed" })`Standard`}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
