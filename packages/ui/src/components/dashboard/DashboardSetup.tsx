// Effort execution controls and the shared native value editor used by project setup.
import { PencilIcon } from "lucide-react";
import { useRef, useState } from "react";

import { configChanged, type EffortHome, type SettingRow } from "../../shared/effort";
import * as fixtures from "../../shared/fixtures";
import { api, useLive } from "../../lib/api";
import { cn } from "../../lib/utils";
import { settingValueText } from "../settings/EffortSettingsPanel";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { errorText } from "../../lib/errorText";
import { useCanWriteSetting } from "../../hooks/useCanWriteSetting";
import { has, NOT_IN_BRIDGE } from "./DashboardActions";
import { burstDraftProblem, editText } from "./dashboard.logic";

type Source = "project" | "effort" | "global" | "built-in";

const SOURCE_BADGE: Record<
  Source,
  { variant: "info" | "secondary" | "outline"; label: string }
> = {
  project: { variant: "info", label: "project" },
  effort: { variant: "info", label: "effort" },
  global: { variant: "secondary", label: "global" },
  "built-in": { variant: "outline", label: "built-in" },
};

function SourceBadge({ source }: { source: Source }) {
  const b = SOURCE_BADGE[source];
  return (
    <Badge
      size="sm"
      variant={b.variant}
      className={cn(source === "built-in" && "text-muted-foreground")}
    >
      {b.label}
    </Badge>
  );
}

interface EditTarget {
  effort: string;
  label: string;
  value: unknown;
  source: Source;
  /** The key in the effort's config. */
  effortKey: string;
  project?: boolean;
  host?: string;
}

/** A value with its source badge; a click opens the edit box. */
export function EditableValue({
  target,
  onEdited,
  display,
}: {
  target: EditTarget;
  onEdited: () => void;
  display?: string;
}) {
  const [text, setText] = useState(editText(target.value));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const shown = display ?? settingValueText(target.value);
  const canWriteKey = useCanWriteSetting(target.effort);
  const canEdit = target.project
    ? has("projectConfigUpdate")
    : canWriteKey(target.effortKey, false); // per key, for the effort's host: it may refuse some (EFT-280, EFT-285)
  const scopeLabel = target.project ? "project" : "effort";
  // The engine's content rules for burst values (a prompt path, a relative folder, a repeated skill), said here first.
  const problem = burstDraftProblem(target.effortKey, text);

  const apply = async (what: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await what();
      toastManager.add({ type: "success", title: done });
      setOpen(false);
      onEdited();
    } catch (e) {
      toastManager.add({
        type: "error",
        title: `Could not change ${target.label}`,
        description: errorText(e),
      });
    } finally {
      setBusy(false);
    }
  };
  const write = (value: string | null) =>
    apply(
      () =>
        target.project
          ? api.projectConfigUpdate!(target.effort, {
              [target.effortKey]: value,
            }, target.host)
          : value === null
            ? api.configUnset!(target.effort, target.effortKey)
            : api.configSet!(target.effort, target.effortKey, value),
      `${target.label} ${value === null ? "reset" : "saved"} for this ${scopeLabel}`,
    );

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        if (o) setText(editText(target.value));
        setOpen(o);
      }}
    >
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={`Edit ${target.label}: ${shown || "not set"}, from ${target.source}`}
            className="group/value relative inline-flex min-h-6 max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md py-0.5 text-start outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-white/[0.06]"
          />
        }
      >
        <span
          className={cn(
            "min-w-0 truncate font-mono text-xs",
            shown ? "text-foreground" : "text-muted-foreground/60",
          )}
          title={shown || undefined}
        >
          {shown || "—"}
        </span>
        <SourceBadge source={target.source} />
        <PencilIcon
          aria-hidden
          className="absolute -end-4 size-3 shrink-0 text-muted-foreground opacity-0 group-hover/value:opacity-100 group-focus-visible/value:opacity-100"
        />
      </PopoverTrigger>
      <PopoverPopup align="start" width="lg" padding="compact">
        <form
          className="space-y-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (canEdit && !problem) void write(text);
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">{target.label}</span>
            <SourceBadge source={target.source} />
          </div>
          <Input
            size="sm"
            className="font-mono"
            value={text}
            disabled={!canEdit || busy}
            onChange={(e) => setText(e.currentTarget.value)}
            aria-label={target.label}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${target.effortKey}-problem` : undefined}
          />
          {problem && <p id={`${target.effortKey}-problem`} className="text-xs text-destructive-foreground">{problem}</p>}
          {canEdit ? (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button type="submit" size="xs" disabled={busy || Boolean(problem)}>
                  Save for this {scopeLabel}
                </Button>
              </div>
              {target.source === scopeLabel ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  disabled={busy}
                  onClick={() => void write(null)}
                >
                  Reset this {scopeLabel}'s value
                </Button>
              ) : null}
              <p className="font-mono text-2xs text-muted-foreground">
                {target.effortKey}
              </p>
            </>
          ) : (
            <p className="text-xs text-muted-foreground">
              {NOT_IN_BRIDGE}. From a shell:{" "}
              <code className="font-mono text-foreground">
                rex-effort -e "{target.effort}" config set {target.effortKey} …
              </code>
            </p>
          )}
        </form>
      </PopoverPopup>
    </Popover>
  );
}

/** The effort settings worth seeing next to the profiles, with what each one does. */
const EFFORT_SETTINGS: Array<{
  key: string;
  title: string;
  description: string;
  empty?: string;
}> = [
  {
    key: "orchestrator",
    title: "Orchestrator",
    description: "The block that receives kickoffs and every notice.",
  },
  {
    key: "recorder",
    title: "Recorder",
    description: "Who records proof videos of PRs.",
  },
  {
    key: "nudge_after",
    title: "Nudge after",
    description: "Seconds a burst sits idle before it is nudged.",
  },
  {
    key: "nudge_max",
    title: "Nudges",
    description: "Times an unfinished burst is nudged before it asks you.",
  },
  {
    key: "notify_orchestrator",
    title: "Notify orchestrator",
    description: "Type new DONE and NEEDS YOU lines into the orchestrator.",
  },
  {
    key: "merge_ready",
    title: "Merge ready",
    description: "What makes an open PR ready to merge.",
  },
];

function useSettingsKept(effort: string, stamp: number) {
  const last = useRef<SettingRow[] | null>(null);
  const live = useLive<SettingRow[]>(
    `${effort}#${stamp}`,
    () =>
      api.settings
        ? api.settings(effort)
        : Promise.resolve(fixtures.settings.map((r) => ({ ...r }))),
    // config changes by our own edit (stamp), a save from any client (config) or by hand (focus); not with Rex events
    { onFocus: true, onChange: configChanged, keep: `settings\n${effort}` },
  );
  if (live) last.current = live;
  return live ?? last.current;
}

export function DashboardSetup({
  home,
  onEdited,
}: {
  home: EffortHome;
  onEdited: () => void;
}) {
  const [stamp, setStamp] = useState(0);
  const settings = useSettingsKept(home.name, stamp);
  const edited = () => {
    setStamp((n) => n + 1);
    onEdited();
  };
  const rows = EFFORT_SETTINGS.flatMap((s) => {
    const row = settings?.find((r) => r.key === s.key);
    return row ? [{ ...s, row }] : [];
  });

  return (
    <>
      <SettingsSection title="Effort settings">
        {settings === null ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">Loading…</p>
        ) : null}
        {rows.map(({ key, title, description, empty, row }) => (
          <SettingsRow
            key={key}
            title={title}
            description={description}
            status={
              row.problem ? (
                <span className="text-destructive-foreground">
                  {row.problem}
                </span>
              ) : null
            }
            control={
              <EditableValue
                onEdited={edited}
                display={settingValueText(row.value) || empty}
                target={{
                  effort: home.name,
                  label: title,
                  value: row.value,
                  source: row.source || "built-in",
                  effortKey: key,
                }}
              />
            }
          />
        ))}
      </SettingsSection>
    </>
  );
}
