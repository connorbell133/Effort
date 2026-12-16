// rex-effort's settings section, built from t3code's settings parts (SettingsSection, FoldedSettingsSection,
// SettingsRow, SettingInheritance). Rows are `rex-effort settings` (SettingRow), grouped by area; read-only
// until edits go through `rex-effort config set`.
import { useNavigate } from "@tanstack/react-router";
import { TriangleAlertIcon } from "lucide-react";

import type { SettingRow } from "../../shared/effort";
import { useEfforts, useSettingRows } from "../../lib/api";
import { useGT } from "../../lib/i18n";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { effortSetting } from "../dashboard/projectDashboard.logic";
import { effortSettingText, missingEffortText, settingsEffortFor, settingsEfforts } from "./effortSettings.logic";
import type { SettingsSearch } from "../../routes/_chat.settings";
import { SettingInheritance } from "./SettingInheritance";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

/** A setting's value as text: lists joined, objects as JSON, "" for nothing set. */
export function settingValueText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(settingValueText).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function SettingValue({ row }: { row: SettingRow }) {
  const gt = useGT();
  const { label } = effortSettingText(row.key);
  if (typeof row.value === "boolean")
    return <Switch checked={row.value} disabled aria-label={gt`${{ label }} (read-only)`} />;
  const text = settingValueText(row.value);
  if (!text) return <span className="text-sm text-muted-foreground/60">—</span>;
  return (
    <span
      className="block max-w-72 rounded-md bg-muted px-2 py-1 font-mono text-xs break-words whitespace-pre-wrap text-foreground tabular-nums"
    >
      {text}
    </span>
  );
}

function EffortSettingRow({ row }: { row: SettingRow }) {
  const { label, description } = effortSettingText(row.key);
  return (
    <SettingsRow
      id={`setting-${row.key}`}
      title={label}
      description={
        <>
          {description ? <span className="block">{description}</span> : null}
          <span className="font-mono text-muted-foreground/72">{row.key}</span>
        </>
      }
      inheritance={
        row.source ? <SettingInheritance source={row.source} value={settingValueText(row.value)} /> : null
      }
      inheritanceMuted={row.source === "built-in"}
      status={
        row.problem ? (
          <span className="flex items-start gap-1.5 text-destructive-foreground">
            <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0" />
            {row.problem}
          </span>
        ) : null
      }
      control={<SettingValue row={row} />}
    />
  );
}

function groupByArea(rows: readonly SettingRow[]) {
  const areas = new Map<string, SettingRow[]>();
  for (const row of rows) {
    const list = areas.get(row.area);
    if (list) list.push(row);
    else areas.set(row.area, [row]);
  }
  return [...areas];
}

export function EffortPicker({ effort, to = "/settings/effort", search }: {
  effort: string;
  to?: "/settings/effort" | "/settings/agents";
  /** Kept in the URL beside the effort picked, e.g. the Agents page's edit scope. */
  search?: Omit<SettingsSearch, "effort">;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const all = useEfforts() ?? [];
  const efforts = settingsEfforts(all);
  return (
    <Select
      value={effort}
      onValueChange={(value) => {
        if (typeof value === "string")
          void navigate({ to, search: { ...search, effort: value }, replace: true });
      }}
    >
      <SelectTrigger size="sm" className="w-full min-w-40 sm:w-48" aria-label={gt`Effort`}>
        <SelectValue>{all.find((e) => e.name === effort)?.session ?? effort}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {efforts.map((e) => (
          <SelectItem key={`${e.host}:${e.name}`} value={e.name}>
            {e.session}
            {e.host === "local" ? "" : ` · ${e.host}`}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export function EffortSettingsPanel({ effort: picked }: { effort: string | null }) {
  const gt = useGT();
  const efforts = useEfforts();
  // A name that is not an effort is said to be missing, and the default effort is shown in its place (EFT-347).
  const { effort, missing } = settingsEffortFor(picked, efforts);
  const resolved = useSettingRows(effort);
  const rows = resolved?.filter(row => effortSetting(row.key)) ?? null;
  const missingNote = missing ? (
    <p role="status" className="flex items-center gap-1.5 px-3 text-xs text-destructive-foreground sm:px-4">
      <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
      {missingEffortText(missing, effort)}
    </p>
  ) : null;

  if (!effort)
    return (
      <SettingsPageContainer>
        {missingNote}
        <p className="text-sm text-muted-foreground">
          {efforts ? gt`No live effort to show settings for.` : gt`Loading…`}
        </p>
      </SettingsPageContainer>
    );

  const problems = rows?.filter((row) => row.problem).length ?? 0;

  return (
    <SettingsPageContainer>
      <SettingsSection
        id="effort"
        title={gt`Effort execution settings`}
        description={
          <>
            {gt`Execution and lifecycle settings for the selected effort. Project profiles and context folders live on the project dashboard.`}{" "}
            {gt`These values are read-only here. To change one, run`}{" "}
            <code className="font-mono">rex-effort -e {/\s/.test(effort) ? `"${effort}"` : effort} config set KEY VALUE</code>
            {gt`, using the key shown under its name.`}
          </>
        }
        headerAction={<EffortPicker effort={effort} />}
        variant="plain"
      >
        {missingNote}
        {problems > 0 ? (
          <p className="flex items-center gap-1.5 px-3 text-xs text-destructive-foreground sm:px-4">
            <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
            {problems === 1 ? gt`1 setting has a problem.` : gt`${{ problems }} settings have problems.`}
          </p>
        ) : null}
      </SettingsSection>
      {rows === null ? (
        <p className="px-3 text-sm text-muted-foreground sm:px-4">{gt`Loading…`}</p>
      ) : (
        groupByArea(rows).map(([area, areaRows]) => {
          return (
            <SettingsSection key={area} id={`area-${area}`} title={area}>
              {areaRows.map((row) => (
                <EffortSettingRow key={row.key} row={row} />
              ))}
            </SettingsSection>
          );
        })
      )}
    </SettingsPageContainer>
  );
}
