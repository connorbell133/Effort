// rex-effort's settings section, built from t3code's settings parts (SettingsSection, FoldedSettingsSection,
// SettingsRow, SettingInheritance). Rows are `rex-effort settings` (SettingRow), grouped by area; read-only
// until edits go through `rex-effort config set`.
import { useNavigate } from "@tanstack/react-router";
import { TriangleAlertIcon } from "lucide-react";

import type { SettingRow } from "../../../../shared/effort";
import { useEfforts, useSettingRows } from "~/lib/api";
import { useGT } from "~/lib/i18n";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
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
  const label = row.key.split(".").at(-1) ?? row.key;
  if (typeof row.value === "boolean")
    return <Switch checked={row.value} disabled aria-label={gt`${{ label }} (read-only)`} />;
  const text = settingValueText(row.value);
  if (!text) return <span className="text-sm text-muted-foreground/60">—</span>;
  return (
    <span
      title={text}
      className="block max-w-72 truncate rounded-md bg-muted px-2 py-1 font-mono text-xs text-foreground tabular-nums"
    >
      {text}
    </span>
  );
}

function EffortSettingRow({ row }: { row: SettingRow }) {
  return (
    <SettingsRow
      id={`setting-${row.key}`}
      title={row.key.split(".").at(-1) ?? row.key}
      description={row.key.includes(".") ? <span className="font-mono">{row.key}</span> : null}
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

export function EffortPicker({ effort, to = "/settings/effort" }: { effort: string; to?: "/settings/effort" | "/settings/agents" }) {
  const gt = useGT();
  const navigate = useNavigate();
  const efforts = useEfforts() ?? [];
  return (
    <Select
      value={effort}
      onValueChange={(value) => {
        if (typeof value === "string")
          void navigate({ to, search: { effort: value }, replace: true });
      }}
    >
      <SelectTrigger size="sm" className="w-full min-w-40 sm:w-48" aria-label={gt`Effort`}>
        <SelectValue>{efforts.find((e) => e.name === effort)?.session ?? effort}</SelectValue>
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
  const effort = picked ?? efforts?.find((e) => e.live)?.name ?? null;
  const rows = useSettingRows(effort);

  if (!effort)
    return (
      <SettingsPageContainer>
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
        title={gt`Resolved settings`}
        description={gt`How this effort resolves every setting: its own config over the global burst.json over the built-in defaults. Read-only here; change one with rex-effort config set.`}
        headerAction={<EffortPicker effort={effort} />}
        variant="plain"
      >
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
          const overrides = areaRows.filter((row) => row.source === "effort").length;
          return area.startsWith("Profile") ? (
            <FoldedSettingsSection
              key={area}
              id={`area-${area}`}
              title={area}
              summary={
                overrides > 0
                  ? gt`${{ count: areaRows.length }} settings · ${{ overrides }} overridden`
                  : gt`${{ count: areaRows.length }} settings`
              }
            >
              {areaRows.map((row) => (
                <EffortSettingRow key={row.key} row={row} />
              ))}
            </FoldedSettingsSection>
          ) : (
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
