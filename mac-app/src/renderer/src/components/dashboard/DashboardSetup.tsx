// The dashboard's Setup: the burst profiles this effort resolves (its `burst` key over burst.json over the starter)
// and the effort settings that steer it. Every value is badged with where it comes from and edits through
// `config set` / `config unset`, for this effort or (profiles only) every effort.
import { ChevronDownIcon, PencilIcon, StarIcon, ZapIcon } from "lucide-react";
import { useRef, useState } from "react";

import type { EffortHome, Profile, SettingRow } from "../../../../shared/effort";
import * as fixtures from "../../../../shared/fixtures";
import { api, useLive } from "~/lib/api";
import { cn } from "~/lib/utils";
import { HarnessIcon } from "../HarnessIcon";
import { ProfileHarnessEditor } from "../settings/ProfileHarnessEditor";
import type { Scope } from "../settings/agentSettings.logic";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { settingValueText } from "../settings/EffortSettingsPanel";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { ActionButton, BurstDialog, has, NOT_IN_BRIDGE } from "./DashboardActions";
import { editText, profileKey } from "./dashboard.logic";

type Source = "effort" | "global" | "built-in";

const SOURCE_BADGE: Record<Source, { variant: "info" | "secondary" | "outline"; label: string }> = {
  effort: { variant: "info", label: "effort" },
  global: { variant: "secondary", label: "global" },
  "built-in": { variant: "outline", label: "built-in" },
};

function SourceBadge({ source }: { source: Source }) {
  const b = SOURCE_BADGE[source];
  return (
    <Badge size="sm" variant={b.variant} className={cn(source === "built-in" && "text-muted-foreground")}>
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
  /** The key in burst.json, when the setting can be set for every effort. */
  globalKey: string | null;
}

/** A value with its source badge; a click opens the edit box. */
function EditableValue({ target, onEdited, display }: { target: EditTarget; onEdited: () => void; display?: string }) {
  const [text, setText] = useState(editText(target.value));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const shown = display ?? settingValueText(target.value);
  const canEdit = has("configSet") && has("configUnset");

  const apply = async (what: () => Promise<void>, done: string) => {
    setBusy(true);
    try {
      await what();
      toastManager.add({ type: "success", title: done });
      setOpen(false);
      onEdited();
    } catch (e) {
      toastManager.add({ type: "error", title: `Could not change ${target.label}`, description: String(e) });
    } finally {
      setBusy(false);
    }
  };
  const set = (global: boolean) =>
    apply(
      () => api.configSet!(target.effort, global ? target.globalKey! : target.effortKey, text, global),
      `${target.label} set for ${global ? "every effort" : "this effort"}`,
    );
  const unset = (global: boolean) =>
    apply(
      () => api.configUnset!(target.effort, global ? target.globalKey! : target.effortKey, global),
      `${target.label} reset for ${global ? "every effort" : "this effort"}`,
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
            className="group/value relative inline-flex max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md py-0.5 text-start outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-white/[0.06]"
          />
        }
      >
        <span className={cn("min-w-0 truncate font-mono text-xs", shown ? "text-foreground" : "text-muted-foreground/60")}>
          {shown || "—"}
        </span>
        <SourceBadge source={target.source} />
        <PencilIcon aria-hidden className="absolute -end-4 size-3 shrink-0 text-muted-foreground opacity-0 group-hover/value:opacity-100 group-focus-visible/value:opacity-100" />
      </PopoverTrigger>
      <PopoverPopup align="start" width="lg" padding="compact">
        <form
          className="space-y-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (canEdit) void set(false);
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
          />
          {canEdit ? (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button type="submit" size="xs" disabled={busy}>
                  Set for this effort
                </Button>
                {target.globalKey ? (
                  <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void set(true)}>
                    Set for every effort
                  </Button>
                ) : null}
              </div>
              {target.source !== "built-in" && (target.source === "effort" || target.globalKey) ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  disabled={busy}
                  onClick={() => void unset(target.source === "global")}
                >
                  Reset {target.source === "effort" ? "this effort's" : "the global"} value
                </Button>
              ) : null}
              <p className="font-mono text-2xs text-muted-foreground">{target.effortKey}</p>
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

const PROFILE_FIELDS: Array<{ field: keyof Profile & string; label: string }> = [
  { field: "effort", label: "Effort level" },
  { field: "until", label: "Finish mode" },
  { field: "place", label: "Place" },
  { field: "skills", label: "Skills" },
];

function ProfileRow({
  effort,
  profile: p,
  settings,
  stamp,
  onEdited,
  onBurst,
}: {
  effort: string;
  profile: Profile;
  settings: SettingRow[] | null;
  stamp: number;
  onEdited: () => void;
  onBurst: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [scope, setScope] = useState<Scope>("effort");
  const makeDefault = async () => {
    try {
      await api.configSet!(effort, "burst.default", p.name, false);
      toastManager.add({ type: "success", title: `${p.name} is this effort's default profile` });
      onEdited();
    } catch (e) {
      toastManager.add({ type: "error", title: "Could not change the default profile", description: String(e) });
    }
  };
  return (
    <div data-slot="settings-row" className="@container space-y-2.5 px-3 py-3 sm:px-4">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 @xl:grid-cols-[minmax(8rem,1fr)_minmax(0,2fr)_auto]">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="truncate text-sm font-semibold">{p.name}</h3>
          {p.default ? <Badge size="sm" variant="success"><StarIcon />default</Badge> :
            has("configSet") && <Button size="micro" variant="ghost-muted" onClick={() => void makeDefault()}>Make default</Button>}
        </div>
        <button type="button" aria-label={`Edit ${p.name} profile`} aria-description={`${p.agent}, ${p.model || "Harness default"}`} aria-expanded={editing}
          aria-controls={`dashboard-profile-${p.name}`} onClick={() => setEditing(v => !v)}
          className="row-start-2 col-span-2 flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-left text-xs hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring @xl:col-span-1 @xl:col-start-2 @xl:row-start-1">
          <HarnessIcon harness={p.kind ?? p.agent} className="size-3.5" />
          <span className="truncate font-medium">{p.agent}</span>
          <span aria-hidden className="text-muted-foreground">·</span>
          <span className="min-w-0 truncate font-mono" title={p.model || "Harness default"}>{p.model || "Harness default"}</span>
          <ChevronDownIcon className={cn("size-3.5 shrink-0 text-muted-foreground", editing && "rotate-180")} />
        </button>
        <div className="col-start-2 row-start-1 justify-self-end @xl:col-start-3">
          <ActionButton available={has("burst")} label="Burst" variant="outline" icon={<ZapIcon />} onClick={onBurst} />
        </div>
      </div>
      {p.model_warning && <p role="status" className="text-xs text-warning">{p.model_warning}</p>}
      <div id={`dashboard-profile-${p.name}`} hidden={!editing}>
        {editing && <>
          <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-3">
            <span className="text-xs font-medium">Harness and model</span>
            <Select value={scope} onValueChange={v => (v === "global" || v === "effort") && setScope(v)}>
              <SelectTrigger size="xs" aria-label="Profile edit scope" className="w-40"><SelectValue>{scope === "global" ? "Every effort" : "This effort"}</SelectValue></SelectTrigger>
              <SelectPopup alignItemWithTrigger={false}><SelectItem value="effort">This effort</SelectItem><SelectItem value="global">Every effort</SelectItem></SelectPopup>
            </Select>
          </div>
          {settings ? <ProfileHarnessEditor effort={effort} profile={p} rows={settings} stamp={stamp} scope={scope} onEdited={onEdited} /> :
            <p role="status" className="py-2 text-xs text-muted-foreground">Loading harnesses…</p>}
          <code className="block break-all rounded-md bg-muted px-2 py-1.5 text-xs">{p.command}</code>
          <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 @3xl:grid-cols-4">
            {PROFILE_FIELDS.map(({ field, label }) => (
              <div key={field} className="flex min-w-0 flex-col gap-0.5">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="min-w-0">
                  <EditableValue
                    onEdited={onEdited}
                    display={field === "place" && p.dir ? `${p.place} · ${p.dir}` : undefined}
                    target={{
                      effort,
                      label: `${p.name} ${label.toLowerCase()}`,
                      value: p[field],
                      source: p.source[field] ?? "built-in",
                      effortKey: profileKey(p.name, field),
                      globalKey: profileKey(p.name, field, true),
                    }}
                  />
                </dd>
              </div>
            ))}
          </dl>
        </>}
      </div>
    </div>
  );
}

/** The effort settings worth seeing next to the profiles, with what each one does. */
const EFFORT_SETTINGS: Array<{ key: string; title: string; description: string; empty?: string }> = [
  { key: "orchestrator", title: "Orchestrator", description: "The block that receives kickoffs and every notice." },
  {
    key: "tickets_dir",
    title: "Tickets",
    description: "Markdown briefs; empty means Linear when LINEAR_API_KEY is set.",
    empty: "Linear",
  },
  { key: "recorder", title: "Recorder", description: "Who records proof videos of PRs." },
  { key: "nudge_after", title: "Nudge after", description: "Seconds a burst sits idle before it is nudged." },
  { key: "nudge_max", title: "Nudges", description: "Times an unfinished burst is nudged before it asks you." },
  { key: "notify_orchestrator", title: "Notify orchestrator", description: "Type new DONE and NEEDS YOU lines into the orchestrator." },
  { key: "merge_ready", title: "Merge ready", description: "What makes an open PR ready to merge." },
];

function useSettingsKept(effort: string, stamp: number) {
  const last = useRef<SettingRow[] | null>(null);
  const live = useLive<SettingRow[]>(
    `${effort}#${stamp}`,
    () => (api.settings ? api.settings(effort) : Promise.resolve(fixtures.settings.map((r) => ({ ...r })))),
    { onFocus: true }, // config changes by our own edit (stamp) or by hand (focus), not with Rex events
  );
  if (live) last.current = live;
  return live ?? last.current;
}

export function DashboardSetup({
  home,
  profiles,
  onEdited,
}: {
  home: EffortHome;
  profiles: Profile[] | null;
  onEdited: () => void;
}) {
  const [stamp, setStamp] = useState(0);
  const settings = useSettingsKept(home.name, stamp);
  const [burstProfile, setBurstProfile] = useState<string | null>(null);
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
      <SettingsSection
        title="Setup"
        description="Choose a profile’s harness and model for future bursts."
      >
        {profiles === null ? <p className="px-4 py-3 text-sm text-muted-foreground">Loading…</p> : null}
        {profiles?.map((p) => (
          <ProfileRow key={p.name} effort={home.name} profile={p} settings={settings} stamp={stamp} onEdited={edited} onBurst={() => setBurstProfile(p.name)} />
        ))}
      </SettingsSection>
      <SettingsSection title="Effort settings">
        {settings === null ? <p className="px-4 py-3 text-sm text-muted-foreground">Loading…</p> : null}
        {rows.map(({ key, title, description, empty, row }) => (
          <SettingsRow
            key={key}
            title={title}
            description={description}
            status={row.problem ? <span className="text-destructive-foreground">{row.problem}</span> : null}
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
                  globalKey: null,
                }}
              />
            }
          />
        ))}
      </SettingsSection>
      {profiles ? (
        <BurstDialog
          home={home}
          profiles={profiles}
          profile={burstProfile}
          open={burstProfile !== null}
          onOpenChange={(o) => !o && setBurstProfile(null)}
        />
      ) : null}
    </>
  );
}
