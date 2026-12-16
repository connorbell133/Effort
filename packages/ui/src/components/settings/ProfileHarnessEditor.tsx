// Both profile editors save only the changed fields at the selected scope.
import { ChevronDownIcon, TriangleAlertIcon } from "lucide-react";
import { useRef, useState } from "react";
import { configChanged, type Profile, type SettingRow } from "../../shared/effort";
import { takesProfileModel } from "../../shared/harnessSettings";
import { api, remoteHost, useLiveState } from "../../lib/api";
import { ModelList } from "../chat/ModelList";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { errorText } from "../../lib/errorText";
import { agentsFrom, isKind, profileFields, type Scope } from "./agentSettings.logic";
import { SettingInheritance } from "./SettingInheritance";
import { SettingResetButton, SettingsRow } from "./settingsLayout";

type Props = {
  effort: string;
  profile: Profile;
  rows: SettingRow[];
  stamp: number;
  scope: Scope | "project";
  projectHost?: string;
  onEdited: () => void;
};

export function ProfileHarnessEditor(props: Props) {
  const global = props.scope === "global";
  const globalRows = useLiveState(global ? `global-profiles#${props.stamp}` : null,
    () => api.settings!(props.effort, true), { onFocus: true, onChange: configChanged });
  const rows = global ? globalRows.value : props.rows;
  if (global && globalRows.error) return (
    <p role="status" className="px-4 py-2 text-xs text-muted-foreground">
      Could not load global profiles. <Button size="xs" variant="ghost" onClick={globalRows.retry}>Retry</Button>
    </p>
  );
  if (!rows) return <p role="status" className="px-4 py-2 text-xs text-muted-foreground">Loading profile…</p>;
  const fields = profileFields(rows, props.profile.name);
  const agent = String(fields.agent?.value || (global ? "claude" : props.profile.agent));
  const model = String(fields.model?.value ?? (global ? "" : props.profile.model ?? ""));
  return <HarnessFields {...props} rows={rows} fields={fields} agent={agent} model={model}
    key={JSON.stringify([props.effort, props.profile.name, props.scope, agent, model])}
  />;
}

function HarnessFields({ effort, profile, scope, rows, fields, agent, model, onEdited, projectHost }: Props & {
  fields: ReturnType<typeof profileFields>; agent: string; model: string;
}) {
  const [nextAgent, setAgent] = useState(agent);
  const [nextModel, setModel] = useState(model);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const agents = agentsFrom(rows);
  const selected = agents.find(a => a.name === nextAgent);
  const kind = selected?.fields.kind?.value;
  const takesModel = takesProfileModel(selected);
  // A browser on the gateway has no model catalog: the model is typed instead of failing to load one.
  const catalogKind = takesModel && isKind(kind) && kind !== "opencode" && api.profileModels ? kind : null;
  const host = remoteHost(effort);
  const catalog = useLiveState(catalogKind && `${host ?? ""}#${catalogKind}`, () => api.profileModels!(catalogKind!, host), { onFocus: true });
  const models = catalog.value ?? [];
  const listed = models.find(m => m.id === nextModel);
  const global = scope === "global";
  const project = scope === "project";
  const dirty = nextAgent !== agent || nextModel !== model;
  const key = `burst.profiles.${profile.name}`;
  const apply = async (reset?: "agent" | "model") => {
    setBusy(true);
    try {
      if (project) {
        const fields = nextAgent === agent ? { model: nextModel } : { agent: nextAgent, model: nextModel };
        await api.projectConfigUpdate!(effort, reset ? { [`${key}.${reset}`]: null } :
          Object.fromEntries(Object.entries(fields).map(([field, value]) => [`${key}.${field}`, value])), projectHost);
      } else if (reset) await api.configUnset!(effort, `${key}.${reset}`, global);
      else await api.configPatch!(effort, key, nextAgent === agent ? { model: nextModel } : { agent: nextAgent, model: nextModel }, global);
      onEdited();
    } catch (err) {
      toastManager.add({ type: "error", title: "Could not update profile", description: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  const row = (field: "agent" | "model", title: string) => {
    const source = fields[field]?.source ?? "built-in";
    return {
      title, inheritanceMuted: source === "built-in",
      inheritance: <SettingInheritance source={source} value={field === "agent" ? agent : model || "Harness default"} />,
      resetAction: source === scope && <SettingResetButton ariaLabel={`Reset ${title}`}
        tooltip={global ? "Remove from burst.json" : project ? "Remove this project's override" : "Remove this effort's override"}
        disabled={busy || dirty || (project ? !api.projectConfigUpdate : !api.configUnset)} onClick={() => void apply(field)} />,
    };
  };
  const warning = !dirty && (global ? fields.model?.problem : profile.model_warning ?? fields.model?.problem);
  const status = !takesModel ? `${nextAgent} does not take a profile model.` :
    !catalogKind ? (api.profileModels ? "No model catalog for this harness." : "Models are picked in the Effort desktop app: this browser has no model list.") :
    catalog.error ? "Could not load the model catalog." :
    !catalog.value ? "Loading models…" :
    !models.length ? "The harness listed no models." :
    nextModel && !listed && !warning ? "This model is outside the harness catalog." : "";
  const modelLabel = listed?.label ?? (nextModel || "Harness default");
  const pick = (id: string) => { setModel(id); setOpen(false); };
  const disabled = busy || (project ? !api.projectConfigUpdate : !api.configPatch);
  return (
    <>
      {global && (profile.source.agent === "effort" || profile.source.model === "effort") &&
        <p className="px-4 py-2 text-xs text-muted-foreground">
          This effort overrides {[
            profile.source.agent === "effort" && "the harness",
            profile.source.model === "effort" && "the model",
          ].filter(Boolean).join(" and ")}. Select This effort to edit its override.
        </p>}
      <SettingsRow {...row("agent", "Harness")} control={
        <Select value={nextAgent} disabled={disabled} onValueChange={v => {
          if (typeof v !== "string" || v === nextAgent) return;
          setAgent(v);
          setModel(v === agent ? model : "");
        }}>
          <SelectTrigger size="sm" aria-label="Harness" className="w-full @min-[32rem]/settings-row:w-56"><SelectValue>{nextAgent}</SelectValue></SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {!agents.some(a => a.name === agent) && <SelectItem value={agent}>{agent}</SelectItem>}
            {agents.map(a => <SelectItem key={a.name} value={a.name}>{a.name}</SelectItem>)}
          </SelectPopup>
        </Select>
      } />
      <SettingsRow {...row("model", "Model")} status={(warning || status) && <div role="status" className="space-y-1">
        {warning && <span className="flex items-start gap-1.5 text-destructive-foreground">
          <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0" />{warning}
        </span>}
        {status && <span>{status} {catalog.error &&
          <Button size="micro" variant="ghost-muted" onClick={catalog.retry}>Retry</Button>}</span>}
      </div>} control={
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger render={<Button variant="outline" size="sm" aria-label="Model" aria-description={modelLabel} disabled={disabled || (!catalogKind && !nextModel)}
            className="w-full justify-between @min-[32rem]/settings-row:w-56" />}>
            <span className="truncate">{modelLabel}</span><ChevronDownIcon className="size-3.5" />
          </PopoverTrigger>
          <PopoverPopup width="md" padding="none" align="end" initialFocus={models.length ? search : undefined}>
            <div className="flex max-h-(--available-height) flex-col">
              <Button size="sm" variant="ghost" className="w-full shrink-0 justify-start rounded-none" onClick={() => pick("")}>Harness default</Button>
              {catalogKind && models.length > 0 ? (
                <ModelList groups={[{ kind: catalogKind, agent: nextAgent, models }]} activeKey={nextModel ? `${nextAgent}/${nextModel}` : null}
                  onPick={m => pick(m.id)} searchRef={search} className="h-60" />
              ) : <p className="px-3 py-2 text-xs text-muted-foreground">{status}</p>}
            </div>
          </PopoverPopup>
        </Popover>
      } />
      {dirty && <div className="flex items-center justify-end gap-2 px-4 py-2">
        <Button size="xs" variant="ghost-muted" disabled={busy} onClick={() => { setAgent(agent); setModel(model); }}>Cancel</Button>
        <Button size="xs" disabled={disabled || Boolean(nextModel && !listed)} onClick={() => void apply()}>{global ? "Save for every effort" : project ? "Save for this project" : "Save for this effort"}</Button>
      </div>}
    </>
  );
}
