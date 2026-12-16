// rex-effort's Agents page, ported from t3code apps/web/src/components/settings/ProviderSettingsPanel.tsx and
// ProviderInstanceCard.tsx: the providers list beside one instance's editor. t3code's provider instances are
// burst.json's agents (harnesses: a command and its flag templates); its models and runtime settings are the burst
// profiles. Status probes, auth, environment variables, models catalogs, accent colours and updates are dropped:
// a harness's status is whether its command is on PATH and answers `--version`. Every value is `rex-effort settings --json` with where it
// comes from, and every edit is `config set` / `config unset` at the scope picked here (burst.json or this effort),
// so the built-in defaults are never copied into the user's config.
import { Link, useNavigate } from "@tanstack/react-router";
import {
  CopyIcon,
  FileTextIcon,
  PlusIcon,
  StarIcon,
  MinusIcon,
  Trash2Icon,
  TriangleAlertIcon,
  ZapIcon,
} from "lucide-react";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";

import { configChanged, type Found, type Profile, type SettingRow } from "../../shared/effort";
import * as fixtures from "../../shared/fixtures";
import { api, remoteHost, useEfforts, useLive } from "../../lib/api";
import { cn } from "../../lib/utils";
import { BurstDialog, NOT_IN_BRIDGE } from "../dashboard/DashboardActions";
import { useProfiles } from "../../hooks/useProfiles";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Input } from "../ui/input";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { errorText } from "../../lib/errorText";
import { useCanWriteSetting } from "../../hooks/useCanWriteSetting";
import { HarnessIcon, harnessName } from "../HarnessIcon";
import { AddAgentDialog, PromptDialog, RemoveDialog } from "./AgentsSettingsDialogs";
import {
  BUILTIN_FLAGS,
  KINDS,
  isKind,
  prefillFor,
  agentsFrom,
  copyOf,
  dialogsAt,
  executable,
  finishModes,
  flagKeys,
  flagNameProblem,
  flagRemoval,
  takesValue,
  parseDraft,
  checkoutCapProblem,
  draftProblem,
  profileFields,
  removable,
  type Agent,
  type Scope,
  type Valued,
} from "./agentSettings.logic";
import { EffortPicker, settingValueText } from "./EffortSettingsPanel";
import { missingEffortText, settingsEffortFor } from "./effortSettings.logic";
import { ProfileHarnessEditor } from "./ProfileHarnessEditor";
import { SettingInheritance } from "./SettingInheritance";
import { SettingResetButton, SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { SettingsGroup } from "./SettingsGroup";
import { valued as valuedOf } from "../../shared/harnessSettings";
import { isEffort } from "../../lib/effortState.logic";

const AGENT_FIELD_HELP: Record<string, string> = {
  cmd: "The command line that starts it.",
  model: "Added when the profile names a model; {model} is replaced.",
  effort: "Added when the profile sets an effort level; {effort} is replaced.",
  plugin: "Added when the profile names a Claude Code plugin folder.",
  skills: "Loads the profile's skills natively; without it they are listed in the first message.",
  tools: "Added when the profile limits the tools.",
  own: "Your flag: added when a profile sets it ({name} is replaced by the profile's value).",
  prompt: "How the first message is passed; {prompt} is the message. Default: as the last argument.",
};

/** An editor's rows: flat, divided edge to edge like t3code's provider editor. */
const EDITOR = "divide-y divide-border/50 [&>[data-slot=settings-row]]:rounded-none";

const SCOPE_LABEL: Record<Scope, string> = { global: "Global defaults", effort: "This effort" };

/** The rows, kept on screen while an edit reloads them (the key changes with each edit). */
function useSettingRowsAfter(effort: string, stamp: number) {
  const last = useRef<SettingRow[] | null>(null);
  const live = useLive<SettingRow[]>(
    `${effort}#${stamp}`,
    () => (api.settings ? api.settings(effort) : Promise.resolve(fixtures.settings)),
    { onFocus: true, onChange: configChanged },
  );
  if (live) last.current = live;
  return live ?? last.current;
}

/** Each harness command's path on PATH and its `--version`; undefined until known or when the bridge cannot look. */
function useWhich(commands: string[], effort: string) {
  const host = remoteHost(effort); // the effort's own host has its harnesses, not this machine
  const key = commands.length && api.which ? `${host ?? ""}#${commands.join(" ")}` : null;
  return useLive(key, () => api.which!(commands, host), { onFocus: true }) ?? undefined;
}

type Write = (key: string, value: unknown, what: string) => Promise<boolean>;

/**
 * Whether this client can change a key at the page's scope (lib/settingWrites.ts). A row whose key it cannot change
 * shows its value read-only, with no reset, so the browser never offers an edit its host refuses (EFT-280).
 */
const Writable = createContext<(key: string) => boolean>(() => true);

/** Said where the client cannot change harnesses: they run on the host. */
export const HARNESS_ON_HOST = "Harness commands and flags change on the host: in the Effort desktop app, or with rex-effort config set.";

/** A value this client cannot change, shown as text where the control would be. */
function ReadOnlyValue({ value, label }: { value: unknown; label: string }) {
  const text = settingValueText(value);
  return (
    <code aria-label={`${label} (read-only)`} data-read-only className="max-w-full rounded-md bg-muted px-2 py-1 font-mono text-xs break-all text-foreground">
      {text || <span className="text-muted-foreground">not set</span>}
    </code>
  );
}

// ---------- shared rows ----------

function ValueRow({
  id,
  title,
  description,
  valued,
  scope,
  write,
  settingKey,
  control,
  problem: refused,
  savedElsewhere,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  valued: Valued | undefined;
  scope: Scope;
  write: Write;
  settingKey: string;
  control: ReactNode;
  /** Why the value just typed was not saved; shown in place of the saved value's problem. */
  problem?: string | null;
  /** The value another client saved while this field held an unsaved edit (EFT-307). */
  savedElsewhere?: string | null;
}) {
  const source = valued?.source ?? "built-in";
  const problem = refused ?? valued?.problem;
  const writable = useContext(Writable)(settingKey);
  return (
    <SettingsRow
      id={id}
      title={title}
      description={description}
      inheritance={<SettingInheritance source={source} value={settingValueText(valued?.value)} />}
      inheritanceMuted={source === "built-in"}
      resetAction={
        source === scope && writable ? (
          <SettingResetButton
            ariaLabel={`Reset ${title}`}
            tooltip={scope === "global" ? "Remove from burst.json" : "Remove this effort's override"}
            onClick={() => void write(settingKey, undefined, title)}
          />
        ) : null
      }
      status={
        problem ? (
          <span role={refused ? "alert" : undefined} className="flex items-start gap-1.5 text-destructive-foreground">
            <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0" />
            {problem}
          </span>
        ) : savedElsewhere != null ? (
          <span role="status" className="flex items-start gap-1.5 text-warning-foreground">
            <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0" />
            {`Changed elsewhere to ${savedElsewhere || "not set"} while you were editing. Your edit is not saved yet: Enter saves it over ${savedElsewhere || "that"}, Esc keeps ${savedElsewhere || "it unset"}.`}
          </span>
        ) : null
      }
      control={writable ? control : <ReadOnlyValue value={valued?.value} label={title} />}
    />
  );
}

function TextValueRow(props: {
  id: string;
  title: string;
  description?: ReactNode;
  valued: Valued | undefined;
  scope: Scope;
  write: Write;
  settingKey: string;
  field: string;
  placeholder?: string;
  mono?: boolean;
  wide?: boolean;
  /** Beside the input, e.g. a − button. */
  extra?: ReactNode;
  /** Why a typed value cannot be saved, or null: a refused value is not written and the reason shows under it. */
  validate?: (text: string) => string | null;
}) {
  const text = settingValueText(props.valued?.value);
  const [refused, setRefused] = useState<string | null>(null);
  const [savedElsewhere, setSavedElsewhere] = useState<string | null>(null);
  return (
    <ValueRow
      {...props}
      problem={refused}
      savedElsewhere={savedElsewhere}
      control={
        // Typing again starts over: the last refusal no longer describes what is in the field.
        <div className="flex w-full min-w-0 items-center justify-end gap-1" onInput={() => refused && setRefused(null)}>
        <DraftInput
          id={`${props.id}-input`}
          size="sm"
          aria-label={props.title}
          className={cn(
            "min-w-0 flex-1 @min-[32rem]/settings-row:flex-none",
            props.wide ? "@min-[32rem]/settings-row:w-80" : "@min-[32rem]/settings-row:w-56",
            props.mono && "text-xs sm:text-xs",
          )}
          font={props.mono ? "mono" : "default"}
          value={text}
          placeholder={props.placeholder ?? "not set"}
          spellCheck={false}
          aria-invalid={refused ? true : undefined}
          onSavedChange={setSavedElsewhere}
          onCommit={(next) => {
            const problem = props.validate?.(next) ?? null;
            setRefused(problem);
            if (problem || next.trim() === text) return;
            void props.write(props.settingKey, parseDraft(props.field, next), props.title);
          }}
        />
        {props.extra}
        </div>
      }
    />
  );
}

/** burst.json `checkout_policy`: where bursts and a new effort's orchestrator may work. */
function CheckoutPolicySection({ rows, scope, write }: { rows: readonly SettingRow[]; scope: Scope; write: Write }) {
  const field = (k: string) => {
    const r = rows.find((row) => row.key === "burst.checkout_policy." + k);
    return r ? valuedOf(r) : undefined;
  };
  const props = (k: string, title: string) => ({ id: "checkout-policy-" + k, title, valued: field(k), scope, write, settingKey: "burst.checkout_policy." + k });
  return (
    <SettingsSection
      id="checkout-policy"
      title="Checkout policy"
      description="Where bursts work. Automatic: each burst that changes code gets its own worktree from the latest remote default branch, and a new effort gets one too. Ask: a burst that names no checkout waits for your approval of its layout. Manual: every burst names its checkout. Per project: rex-effort project-config."
      variant="plain"
    >
      <SettingsGroup>
        <SelectValueRow {...props("mode", "Mode")} fallback="automatic" options={["automatic", "ask", "manual"]} />
        <TextValueRow
          key={scope}
          {...props("max_checkouts", "Max parallel checkouts")}
          validate={checkoutCapProblem}
          write={(k, v, what) => write(k, v === undefined ? v : Number(v), what)}
          description="Checkouts made by bursts in use at once: a whole number 0 or more, 0 for no cap."
          field="max_checkouts"
        />
        <TextValueRow
          {...props("protected", "Protected checkouts")}
          description="No burst writes here. main: each repository's main checkout. Empty: none."
          field="list"
          validate={(text) => draftProblem("list", text)}
          placeholder="none"
          mono
          wide
        />
        <TextValueRow
          {...props("pinned", "Pinned checkouts")}
          description="Checkouts a writing burst reuses, when free, before a new worktree is made."
          field="skills"
          validate={(text) => draftProblem("skills", text)}
          placeholder="none"
          mono
          wide
        />
      </SettingsGroup>
    </SettingsSection>
  );
}

function SelectValueRow(props: {
  id: string;
  title: string;
  description?: ReactNode;
  valued: Valued | undefined;
  fallback: string;
  options: string[];
  scope: Scope;
  write: Write;
  settingKey: string;
}) {
  const value = typeof props.valued?.value === "string" ? props.valued.value : props.fallback;
  const options = props.options.includes(value) ? props.options : [...props.options, value];
  return (
    <ValueRow
      {...props}
      control={
        <Select value={value} onValueChange={(v) => typeof v === "string" && v !== value && void props.write(props.settingKey, v, props.title)}>
          <SelectTrigger size="sm" className="w-full @min-[32rem]/settings-row:w-56" aria-label={props.title}>
            <SelectValue>{value}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {options.map((o) => (
              <SelectItem key={o} value={o}>
                {o}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

/** A harness's kind, picked from the agent CLIs rex-effort knows; writes only `kind`, never the command or flags. */
function KindRow({ agent, scope, write }: { agent: Agent; scope: Scope; write: Write }) {
  const valued = agent.fields.kind;
  const v = valued?.value;
  const kind = isKind(v) ? v : null;
  return (
    <ValueRow
      id={`agent-${agent.name}-kind`}
      title="Kind"
      description="Which agent CLI it runs: its sidebar mark, slash commands and model picker. Not set: guessed from the running process."
      valued={valued}
      scope={scope}
      write={write}
      settingKey={`burst.agents.${agent.name}.kind`}
      control={
        <Select value={kind ?? ""} onValueChange={(v) => isKind(v) && v !== kind && void write(`burst.agents.${agent.name}.kind`, v, "kind")}>
          <SelectTrigger size="sm" className="w-full @min-[32rem]/settings-row:w-56" aria-label="Kind">
            <SelectValue>
              {kind ? (
                <span className="flex items-center gap-2">
                  <HarnessIcon harness={kind} className="size-3.5" />
                  {harnessName(kind)}
                </span>
              ) : (
                <span className="text-muted-foreground">Not set</span>
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {KINDS.map((k) => (
              <SelectItem key={k} value={k}>
                <span className="flex items-center gap-2">
                  <HarnessIcon harness={k} className="size-3.5" />
                  {harnessName(k)}
                </span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

/** t3code's provider status dot and line. */
function StatusLine({ state, children }: { state: "ready" | "error" | "neutral"; children: ReactNode }) {
  return (
    <span className="flex min-w-0 items-start gap-1.5 text-xs leading-normal text-muted-foreground/80">
      <span className="flex h-[1.45em] shrink-0 items-center">
        <span
          aria-hidden
          className={cn(
            "size-1.5 rounded-full",
            state === "ready" ? "bg-success" : state === "error" ? "bg-destructive" : "bg-muted-foreground/50",
          )}
        />
      </span>
      <span className="line-clamp-2 [overflow-wrap:anywhere]">{children}</span>
    </span>
  );
}

function agentStatus(agent: Agent, which: Record<string, Found> | undefined) {
  const exe = executable(agent.fields.cmd?.value);
  if (!exe) return { state: "error" as const, text: "No command", short: "No command" };
  const found = which?.[exe];
  if (!found) return { state: "neutral" as const, text: `Runs ${exe}`, short: `Runs ${exe}` };
  if (!found.path) return { state: "error" as const, text: `${exe} is not on PATH`, short: `${exe} · not on PATH` };
  return found.version === null
    ? { state: "error" as const, text: `${exe} at ${found.path} does not answer \`--version\``, short: `${exe} · does not start` }
    : { state: "ready" as const, text: `${found.version || exe} at ${found.path}`, short: `${exe} · ready` };
}

// ---------- master / detail, as t3code's providers card ----------

function ListRow({
  name,
  selected,
  onSelect,
  badge,
  children,
}: {
  name: string;
  selected: boolean;
  onSelect: () => void;
  badge?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "group relative flex min-h-16 items-center gap-3 px-3 py-3 transition-colors sm:px-4",
        selected ? "bg-foreground/[0.06]" : "hover:bg-muted/25",
      )}
    >
      <button
        type="button"
        className="absolute inset-0 cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={onSelect}
        aria-label={`Select ${name}`}
        aria-pressed={selected}
      />
      <span className="pointer-events-none min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium text-foreground">{name}</span>
          {badge}
        </span>
        <span className="mt-0.5 block">{children}</span>
      </span>
    </div>
  );
}

function MasterDetail({
  list,
  addLabel,
  onAdd,
  detail,
}: {
  list: ReactNode;
  addLabel: string;
  onAdd: (() => void) | undefined;
  detail: ReactNode;
}) {
  return (
    <SettingsGroup
      divided={false}
      className="overflow-hidden @min-[48rem]/agents:grid @min-[48rem]/agents:h-[min(44rem,calc(100dvh-11rem))] @min-[48rem]/agents:min-h-[28rem] @min-[48rem]/agents:grid-cols-[15rem_minmax(0,1fr)]"
    >
      <div className="border-b border-border/60 bg-muted/10 @min-[48rem]/agents:flex @min-[48rem]/agents:min-h-0 @min-[48rem]/agents:flex-col @min-[48rem]/agents:border-r @min-[48rem]/agents:border-b-0">
        <ScrollArea scrollFade chainVerticalScroll className="@min-[48rem]/agents:min-h-0 @min-[48rem]/agents:flex-1">
          <div className="divide-y divide-border/50">
            {list}
            <button
              type="button"
              disabled={!onAdd}
              className="flex w-full cursor-pointer items-center gap-3 px-3 py-3 text-left text-sm text-muted-foreground transition-colors outline-none hover:bg-muted/25 hover:text-foreground focus-visible:bg-muted/25 focus-visible:text-foreground disabled:cursor-default disabled:opacity-60 sm:px-4"
              onClick={onAdd}
            >
              <PlusIcon className="size-4 shrink-0" />
              {addLabel}
            </button>
          </div>
        </ScrollArea>
      </div>
      <div className="min-w-0 @min-[48rem]/agents:min-h-0">
        <ScrollArea scrollFade chainVerticalScroll className="@min-[48rem]/agents:h-full">
          <div className="py-2">{detail}</div>
        </ScrollArea>
      </div>
    </SettingsGroup>
  );
}

/** The editor's title line: name, badges, and its actions. */
function DetailHeader({ title, badges, actions }: { title: string; badges?: ReactNode; actions: ReactNode }) {
  return (
    <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 pt-2 pb-1 sm:px-4">
      <div className="flex min-w-0 items-center gap-2">
        <h3 className="truncate text-base font-semibold text-foreground">{title}</h3>
        {badges}
      </div>
      <div className="-me-1 flex shrink-0 items-center gap-1">{actions}</div>
    </div>
  );
}

function IconAction({ label, onClick, disabled, reason, destructive, children }: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  reason?: string;
  destructive?: boolean;
  children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={<span className="inline-flex" />}
      label={disabled && reason ? reason : label}
    >
      <Button
        size="icon-xs"
        variant={destructive ? "ghost-destructive" : "ghost-muted"}
        disabled={disabled}
        onClick={onClick}
        aria-label={label}
      >
        {children}
      </Button>
    </SharedTooltipTrigger>
  );
}

function SubHeading({ children }: { children: ReactNode }) {
  return <h4 className="px-3 pt-4 pb-1 text-xs font-medium text-muted-foreground sm:px-4">{children}</h4>;
}

// ---------- agents ----------

function AgentEditor({
  agent,
  scope,
  write,
  which,
  usedBy,
  onDuplicate,
  onRemove,
}: {
  agent: Agent;
  scope: Scope;
  write: Write;
  which: Record<string, Found> | undefined;
  usedBy: string[];
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const status = agentStatus(agent, which);
  const sources = [...Object.values(agent.fields).map((f) => f!.source), ...agent.dialogs.map((d) => d.source)];
  const canRemove = removable(sources, scope) && usedBy.length === 0;
  const removeReason = usedBy.length
    ? `Used by ${usedBy.join(", ")}`
    : sources.includes("built-in")
      ? "Built in: override its fields instead"
      : `Not set in ${scope === "global" ? "burst.json" : "this effort"}`;
  const [newText, setNewText] = useState("");
  const [newKey, setNewKey] = useState("enter");
  const own = dialogsAt(agent, scope);
  const dialogsKey = `burst.agents.${agent.name}.dialogs`;
  const writeDialogs = (next: Record<string, unknown>, what: string) =>
    write(dialogsKey, Object.keys(next).length ? next : undefined, what);
  const writable = useContext(Writable);
  const editable = writable(`burst.agents.${agent.name}`);

  return (
    <div className={EDITOR}>
      <DetailHeader
        title={agent.name}
        badges={sources.every((s) => s === "built-in") ? <Badge size="sm" variant="outline">built-in</Badge> : null}
        actions={
          <>
            {editable ? (
              <>
                <IconAction label={`Duplicate ${agent.name}`} onClick={onDuplicate}>
                  <CopyIcon />
                </IconAction>
                <IconAction label={`Remove ${agent.name}`} onClick={onRemove} disabled={!canRemove} reason={removeReason} destructive>
                  <Trash2Icon />
                </IconAction>
              </>
            ) : null}
          </>
        }
      />
      <SettingsRow title="Status" status={<StatusLine state={status.state}>{status.text}</StatusLine>} />
      {editable ? null : (
        <p role="note" data-harness-read-only className="px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
          Read-only here. {HARNESS_ON_HOST}
        </p>
      )}
      <KindRow agent={agent} scope={scope} write={write} />
      {["cmd", ...flagKeys(agent), "prompt"].map((f) => {
        const off = flagRemoval(f, agent.fields[f], scope);
        const isFlag = f !== "cmd" && f !== "prompt";
        return (
          <TextValueRow
            key={f}
            id={`agent-${agent.name}-${f}`}
            title={f === "cmd" ? "Command" : f === "prompt" ? "Prompt" : `${f[0]!.toUpperCase()}${f.slice(1)} flag`}
            description={AGENT_FIELD_HELP[f] ?? AGENT_FIELD_HELP.own!.replace("{name}", `{${f}}`)}
            valued={agent.fields[f]}
            scope={scope}
            write={write}
            settingKey={`burst.agents.${agent.name}.${f}`}
            field={f}
            placeholder={f === "prompt" ? "{prompt}" : isFlag ? "off" : "not passed"}
            mono
            wide={f === "cmd"}
            extra={
              isFlag ? (
                <IconAction
                  label={off === undefined ? `Remove the ${f} flag` : `Switch the ${f} flag off`}
                  disabled={off === null}
                  reason="Off: reset to bring it back"
                  destructive
                  onClick={() => void write(`burst.agents.${agent.name}.${f}`, off, `${f} flag`)}
                >
                  <MinusIcon />
                </IconAction>
              ) : null
            }
          />
        );
      })}
      {editable ? <AddFlagForm agent={agent} write={write} /> : null}
      <SubHeading>Dialogs answered while it starts</SubHeading>
      {agent.dialogs.map((d) => (
        <SettingsRow
          key={d.text}
          title={<span className="font-mono text-xs font-normal">{d.text}</span>}
          inheritance={<SettingInheritance source={d.source} value={settingValueText(d.value)} />}
          inheritanceMuted={d.source === "built-in"}
          control={
            <div className="flex w-full items-center justify-end gap-1">
              <code className="rounded-md bg-muted px-2 py-1 text-xs">{settingValueText(d.value)}</code>
              {editable ? <IconAction
                label="Remove this dialog"
                disabled={d.source !== scope}
                reason={d.source === "built-in" ? "Built in" : `Set in ${d.source === "global" ? "burst.json" : "this effort"}`}
                destructive
                onClick={() => {
                  const next = { ...own };
                  delete next[d.text];
                  void writeDialogs(next, "dialogs");
                }}
              >
                <Trash2Icon />
              </IconAction> : null}
            </div>
          }
        />
      ))}
      {editable ? <form
        className="flex flex-wrap items-center gap-2 px-3 py-3 sm:px-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!newText.trim() || !newKey.trim()) return;
          void writeDialogs({ ...own, [newText.trim()]: newKey.trim() }, "dialogs").then((ok) => ok && setNewText(""));
        }}
      >
        <Input
          size="sm"
          className="min-w-0 flex-[3_1_12rem]"
          value={newText}
          onChange={(e) => setNewText(e.currentTarget.value)}
          placeholder="Text on screen, e.g. Yes, I trust this folder"
          aria-label="Dialog text"
        />
        <Input
          size="sm"
          font="mono"
          className="min-w-0 flex-[1_1_5rem] text-xs sm:text-xs"
          value={newKey}
          onChange={(e) => setNewKey(e.currentTarget.value)}
          aria-label="Key to press"
        />
        <Button type="submit" size="xs" variant="outline" disabled={!newText.trim()}>
          <PlusIcon />
          Add dialog
        </Button>
      </form> : null}
    </div>
  );
}

/** + a flag of your own: its name (the profile field that turns it on) and its template. */
function AddFlagForm({ agent, write }: { agent: Agent; write: Write }) {
  const [name, setName] = useState("");
  const [template, setTemplate] = useState("");
  const problem = name ? flagNameProblem(name.trim(), agent) : null;
  return (
    <form
      className="flex flex-wrap items-center gap-2 px-3 py-3 sm:px-4"
      onSubmit={(e) => {
        e.preventDefault();
        const n = name.trim();
        if (flagNameProblem(n, agent) || !template.trim()) return;
        void write(`burst.agents.${agent.name}.${n}`, template.trim(), `${n} flag`).then((ok) => {
          if (ok) {
            setName("");
            setTemplate("");
          }
        });
      }}
    >
      <Input size="sm" font="mono" className="min-w-0 flex-[1_1_6rem] text-xs sm:text-xs" value={name} onChange={(e) => setName(e.currentTarget.value)} placeholder="name, e.g. mcp" aria-label="Flag name" aria-invalid={!!problem} />
      <Input size="sm" font="mono" className="min-w-0 flex-[3_1_12rem] text-xs sm:text-xs" value={template} onChange={(e) => setTemplate(e.currentTarget.value)} placeholder={`--mcp-config {${name.trim() || "mcp"}}  or  --chrome`} aria-label="Flag template" />
      <Button type="submit" size="xs" variant="outline" disabled={!name.trim() || !!problem || !template.trim()}>
        <PlusIcon />
        Add flag
      </Button>
      {problem ? <p className="w-full text-xs text-destructive-foreground">{problem}</p> : null}
    </form>
  );
}

// ---------- profiles ----------

function ProfileEditor({
  profile,
  fields,
  effort,
  rows,
  stamp,
  onEdited,
  modes,
  scope,
  write,
  onDuplicate,
  onRemove,
  onBurst,
  onPrompt,
  flags,
}: {
  /** Its harness's own flags (key → template): each is a field here. */
  flags: Array<{ key: string; template: unknown }>;
  profile: Profile;
  fields: Partial<Record<string, Valued>>;
  effort: string;
  rows: SettingRow[];
  stamp: number;
  onEdited: () => void;
  modes: string[];
  scope: Scope;
  write: Write;
  onDuplicate: () => void;
  onRemove: () => void;
  onBurst: (() => void) | undefined;
  onPrompt: (() => void) | undefined;
}) {
  const key = (f: string) => `burst.profiles.${profile.name}.${f}`;
  // Why the prompt just typed was not saved; typing again clears it.
  const [promptRefused, setPromptRefused] = useState<string | null>(null);
  const sources = Object.values(fields).map((f) => f!.source);
  const canRemove = removable(sources, scope) && !profile.default;
  const removeReason = profile.default
    ? "The default profile: make another one the default first"
    : sources.includes("built-in")
      ? "Built in: override its fields instead"
      : `Not set in ${scope === "global" ? "burst.json" : "this effort"}`;
  const common = { scope, write };
  const [promptElsewhere, setPromptElsewhere] = useState<string | null>(null);
  return (
    <div className={EDITOR}>
      <DetailHeader
        title={profile.name}
        badges={
          profile.default ? (
            <Badge size="sm" variant="info">
              default
            </Badge>
          ) : null
        }
        actions={
          <>
            {!profile.default ? (
              <Button size="xs" variant="ghost-muted" onClick={() => void write("burst.default", profile.name, "default profile")}>
                <StarIcon />
                Make default
              </Button>
            ) : null}
            <SharedTooltipTrigger render={<span className="inline-flex" />} label={onBurst ? `Start a burst from ${profile.name}` : NOT_IN_BRIDGE}>
              <Button size="xs" variant="outline" disabled={!onBurst} onClick={onBurst}>
                <ZapIcon />
                Burst
              </Button>
            </SharedTooltipTrigger>
            <IconAction label={`Duplicate ${profile.name}`} onClick={onDuplicate}>
              <CopyIcon />
            </IconAction>
            <IconAction label={`Remove ${profile.name}`} onClick={onRemove} disabled={!canRemove} reason={removeReason} destructive>
              <Trash2Icon />
            </IconAction>
          </>
        }
      />
      <SettingsRow
        title="Command"
        description="What a burst from this profile runs, before its first message."
        status={<code className="block rounded-md bg-muted px-2 py-1.5 font-mono text-xs whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">{profile.command}</code>}
      />
      <ProfileHarnessEditor effort={effort} profile={profile} scope={scope} rows={rows} stamp={stamp} onEdited={onEdited} />
      <TextValueRow id={`profile-${profile.name}-effort`} title="Effort" description="The harness's effort level: low, medium, high, xhigh, max." valued={fields.effort} settingKey={key("effort")} field="effort" {...common} />
      <ValueRow
        id={`profile-${profile.name}-prompt`}
        title="Prompt"
        description="The file that opens the first message: a file name in ~/.rex-effort/prompts (else the built-in one)."
        valued={fields.prompt}
        settingKey={key("prompt")}
        savedElsewhere={promptElsewhere}
        problem={promptRefused}
        {...common}
        control={
          <div className="flex w-full min-w-0 items-center gap-2">
            <DraftInput
              size="sm"
              aria-label="Prompt file"
              font="mono"
              className="min-w-0 flex-1 text-xs sm:text-xs @min-[32rem]/settings-row:w-40 @min-[32rem]/settings-row:flex-none"
              value={settingValueText(fields.prompt?.value)}
              placeholder="none"
              spellCheck={false}
              onSavedChange={setPromptElsewhere}
              aria-invalid={promptRefused ? true : undefined}
              onInput={() => promptRefused && setPromptRefused(null)}
              onCommit={(next) => {
                const problem = draftProblem("prompt", next);
                setPromptRefused(problem);
                if (problem || next.trim() === settingValueText(fields.prompt?.value)) return;
                void write(key("prompt"), parseDraft("prompt", next), "Prompt");
              }}
            />
            <SharedTooltipTrigger render={<span className="inline-flex" />} label={onPrompt ? "Show and edit its text" : NOT_IN_BRIDGE}>
              <Button size="xs" variant="outline" disabled={!onPrompt || !profile.prompt} onClick={onPrompt}>
                <FileTextIcon />
                Text
              </Button>
            </SharedTooltipTrigger>
          </div>
        }
      />
      <SelectValueRow id={`profile-${profile.name}-until`} title="Finish mode" description="When the burst is finished, and what the Board checks first." valued={fields.until} fallback={profile.until} options={modes} settingKey={key("until")} {...common} />
      <SelectValueRow id={`profile-${profile.name}-place`} title="Place" description="worktree: a new worktree per burst. dir: a folder, as it is." valued={fields.place} fallback={profile.place} options={["worktree", "dir"]} settingKey={key("place")} {...common} />
      <TextValueRow id={`profile-${profile.name}-dir`} title="Directory" description="The folder it runs in when the burst names none." valued={fields.dir} settingKey={key("dir")} field="dir" validate={(text) => draftProblem("dir", text)} placeholder="~/folder or /path" mono {...common} />
      <ValueRow
        id={`profile-${profile.name}-shared`}
        title="Shared checkout"
        description="May work in a checkout another block uses (it then never commits)."
        valued={fields.shared}
        settingKey={key("shared")}
        {...common}
        control={
          <Switch checked={profile.shared} aria-label="Shared checkout" onCheckedChange={(c) => void write(key("shared"), Boolean(c), "Shared checkout")} />
        }
      />
      <TextValueRow id={`profile-${profile.name}-skills`} title="Skills" description="Comma-separated: names, paths, or ./paths in the checkout." valued={fields.skills} settingKey={key("skills")} field="skills" validate={(text) => draftProblem("skills", text)} placeholder="none" {...common} />
      {flags.map(({ key: f, template }) =>
        takesValue(f, template) ? (
          <TextValueRow key={f} id={`profile-${profile.name}-${f}`} title={f} description={<>Its harness adds <code>{String(template)}</code>.</>} valued={fields[f]} settingKey={key(f)} field={f} mono {...common} />
        ) : (
          <ValueRow
            key={f}
            id={`profile-${profile.name}-${f}`}
            title={f}
            description={<>Its harness adds <code>{String(template)}</code> when on.</>}
            valued={fields[f]}
            settingKey={key(f)}
            {...common}
            control={<Switch checked={!!fields[f]?.value} aria-label={f} onCheckedChange={(c) => void write(key(f), c ? true : undefined, f)} />}
          />
        ),
      )}
    </div>
  );
}

// ---------- the page ----------

type Adding = { kind: "agent" | "profile"; copy: string | null } | null;
type Removing = { kind: "agent" | "profile"; name: string } | null;

/**
 * The edit scope lives in the URL so a reload keeps it (EFT-259): `?effort=X` edits effort X's own config, and
 * `?effort=X&scope=global` (or no effort) edits burst.json while showing X's resolved values.
 */
export function AgentsSettingsPanel({ effort: picked, globalScope = false }: { effort: string | null; globalScope?: boolean }) {
  const efforts = useEfforts();
  // A name that is not an effort falls back to the default effort, in Global scope (EFT-347).
  const { effort, missing } = settingsEffortFor(picked, efforts);
  if (!effort)
    return (
      <SettingsPageContainer>
        {missing ? <MissingEffort missing={missing} shown={null} /> : null}
        <p className="text-sm text-muted-foreground">{efforts ? "No live effort to show settings for. For project profile overrides, select a project in the sidebar and open Dashboard → Burst profiles." : "Loading…"}</p>
      </SettingsPageContainer>
    );
  return <AgentsSettings key={effort} effort={effort} missing={missing} scopePicked={picked && !missing && !globalScope ? "effort" : "global"} />;
}

/** The notice for a `?effort=` name that is not an effort. */
export function MissingEffort({ missing, shown }: { missing: string; shown: string | null }) {
  return (
    <p role="status" className="flex items-center gap-1.5 px-3 text-xs text-destructive-foreground sm:px-4">
      <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
      {missingEffortText(missing, shown)}
    </p>
  );
}

function AgentsSettings({ effort, missing, scopePicked }: { effort: string; missing: string | null; scopePicked: Scope }) {
  const efforts = useEfforts();
  const navigate = useNavigate();
  const summary = efforts?.find((e) => e.name === effort);
  // Only a listed effort has a config to override in: a plain Rex session has none, and neither has a name the list
  // does not hold, so "This effort" is offered for neither (EFT-347).
  const hasConfig = isEffort(summary);
  const scope: Scope = hasConfig ? scopePicked : "global";
  const setScope = (next: Scope) =>
    void navigate({ to: "/settings/agents", search: next === "effort" ? { effort } : { effort, scope: "global" }, replace: true });
  const [stamp, setStamp] = useState(0);
  const rows = useSettingRowsAfter(effort, stamp);
  const profiles = useProfiles(effort, stamp);
  const agents = rows ? agentsFrom(rows) : [];
  const which = useWhich([...new Set(agents.flatMap((a) => executable(a.fields.cmd?.value) ?? []))], effort);
  const [agentPick, setAgentPick] = useState<string | null>(null);
  const [profilePick, setProfilePick] = useState<string | null>(null);
  const [adding, setAdding] = useState<Adding>(null);
  const [removing, setRemoving] = useState<Removing>(null);
  const [burstFrom, setBurstFrom] = useState<string | null>(null);
  const [promptOf, setPromptOf] = useState<string | null>(null);
  const canWrite = !!api.configSet && !!api.configUnset;
  // Per key, for the effort's own host: a write to another host's effort is applied by that host's policy (EFT-285).
  const canWriteKey = useCanWriteSetting(effort);
  const writable = (key: string) => canWriteKey(key, scope === "global");
  // A new harness's keys: the scoped policy refuses every burst.agents key, whatever its name.
  const canAddHarness = writable("burst.agents.new");
  const canAddProfile = writable("burst.profiles.new");

  const write: Write = async (key, value, what) => {
    if (!canWrite) return false;
    try {
      if (value === undefined) await api.configUnset!(effort, key, scope === "global");
      else await api.configSet!(effort, key, JSON.stringify(value), scope === "global");
      return true;
    } catch (e) {
      toastManager.add({ type: "error", title: `Could not change ${what}`, description: errorText(e) });
      return false;
    } finally {
      setStamp((s) => s + 1);
    }
  };

  const agent = agents.find((a) => a.name === agentPick) ?? agents[0];
  const profile = profiles?.find((p) => p.name === profilePick) ?? profiles?.[0];
  const modes = rows ? finishModes(rows) : [];

  const agentObject = (name: string) => {
    const a = agents.find((x) => x.name === name);
    return a ? copyOf(a.fields, a.dialogs) : {};
  };
  const profileObject = (name: string) => (rows ? copyOf(profileFields(rows, name)) : {});

  return (
    <Writable.Provider value={writable}>
    <SettingsPageContainer className="@container/agents">
      <SettingsSection
        id="agents-scope"
        title="Agents"
        description="Global defaults are shared across projects. Choose This effort to override them for this effort only. For project profile overrides, select a project in the sidebar and open Dashboard → Burst profiles."
        headerAction={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Select value={scope} onValueChange={(v) => (v === "global" || v === "effort") && setScope(v)}>
              <SelectTrigger size="sm" className="w-full min-w-40 sm:w-56" aria-label="Edit scope">
                <SelectValue>{scope === "global" ? "Global defaults (burst.json)" : `This effort`}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value="global">Global defaults (burst.json)</SelectItem>
                <SelectItem value="effort" disabled={!hasConfig}>
                  This effort{hasConfig ? "" : " (no config: run init)"}
                </SelectItem>
              </SelectPopup>
            </Select>
            <EffortPicker effort={effort} to="/settings/agents" search={scope === "global" ? { scope: "global" } : {}} />
          </div>
        }
        variant="plain"
      >
        {missing ? <MissingEffort missing={missing} shown={effort} /> : null}
        {!canWrite ? <p className="px-3 text-xs text-muted-foreground sm:px-4">{NOT_IN_BRIDGE}: read-only.</p> : null}
      </SettingsSection>

      <SettingsSection
        id="agents"
        title={scope === "global" ? "Global harness defaults" : "Effort harness overrides"}
        description="CLI commands and flag templates, including the built-in Claude Code, Codex and OpenCode harnesses. Reset removes the selected scope's value to restore inheritance. They run on the host, so they change in either scope from the Effort desktop app or with rex-effort config set, not from a browser."
        titleAction={
          <IconAction label="Add a harness" onClick={() => setAdding({ kind: "agent", copy: null })} disabled={!canAddHarness} reason={canWrite ? HARNESS_ON_HOST : undefined}>
            <PlusIcon />
          </IconAction>
        }
        variant="plain"
      >
        {rows === null ? (
          <p className="px-3 text-sm text-muted-foreground sm:px-4">Loading…</p>
        ) : (
          <MasterDetail
            addLabel="Add harness"
            onAdd={canAddHarness ? () => setAdding({ kind: "agent", copy: null }) : undefined}
            list={agents.map((a) => {
              const s = agentStatus(a, which);
              return (
                <ListRow
                  key={a.name}
                  name={a.name}
                  selected={a.name === agent?.name}
                  onSelect={() => setAgentPick(a.name)}
                  badge={isKind(a.fields.kind?.value) ? <HarnessIcon harness={String(a.fields.kind!.value)} className="size-3.5" /> : null}
                >
                  <StatusLine state={s.state}>{s.short}</StatusLine>
                </ListRow>
              );
            })}
            detail={
              agent ? (
                <AgentEditor
                  key={agent.name}
                  agent={agent}
                  scope={scope}
                  write={write}
                  which={which}
                  usedBy={(profiles ?? []).filter((p) => p.agent === agent.name).map((p) => p.name)}
                  onDuplicate={() => setAdding({ kind: "agent", copy: agent.name })}
                  onRemove={() => setRemoving({ kind: "agent", name: agent.name })}
                />
              ) : (
                <p className="p-6 text-sm text-muted-foreground">No harnesses configured.</p>
              )
            }
          />
        )}
      </SettingsSection>

      {rows ? <CheckoutPolicySection rows={rows} scope={scope} write={write} /> : null}

      {scope === "effort" && summary?.projectKey ? <SettingsSection title="Project burst profiles" description="Reusable profiles and the default are shared by this project's efforts. Edit them on the Project dashboard, or choose Global defaults above to edit inherited defaults.">
        <SettingsRow title={summary.projectName ?? "Project"} control={<Button size="sm" variant="outline" render={<Link to="/projects/$projectKey" params={{ projectKey: summary.projectKey }} />}>Project dashboard</Button>} />
      </SettingsSection> : (
      <SettingsSection
        id="profiles"
        title={scope === "global" ? "Global profile defaults" : "Effort profiles"}
        description="Defaults for future bursts: harness, model, effort level, prompt, finish mode and working directory. Each value's source shows whether it is inherited or overridden."
        titleAction={
          <IconAction label="Add a profile" onClick={() => setAdding({ kind: "profile", copy: null })} disabled={!canAddProfile}>
            <PlusIcon />
          </IconAction>
        }
        variant="plain"
      >
        {profiles === null || rows === null ? (
          <p className="px-3 text-sm text-muted-foreground sm:px-4">Loading…</p>
        ) : (
          <MasterDetail
            addLabel="Add profile"
            onAdd={canAddProfile ? () => setAdding({ kind: "profile", copy: null }) : undefined}
            list={profiles.map((p) => {
              const bad = Object.values(profileFields(rows, p.name)).some((f) => f!.problem);
              return (
                <ListRow
                  key={p.name}
                  name={p.name}
                  selected={p.name === profile?.name}
                  onSelect={() => setProfilePick(p.name)}
                  badge={p.default ? <Badge size="sm" variant="info">default</Badge> : null}
                >
                  {bad ? (
                    <StatusLine state="error">{p.model_warning ? "Review the saved model" : "Has a problem: see the Effort page"}</StatusLine>
                  ) : (
                    <span className="line-clamp-2 text-xs text-muted-foreground/80">
                      {[p.agent, p.model || "Harness default", `until ${p.until}`].filter(Boolean).join(" · ")}
                    </span>
                  )}
                </ListRow>
              );
            })}
            detail={
              profile ? (
                <ProfileEditor
                  key={profile.name}
                  profile={profile}
                  fields={profileFields(rows, profile.name)}
                  effort={effort}
                  rows={rows}
                  stamp={stamp}
                  onEdited={() => setStamp(s => s + 1)}
                  modes={modes}
                  scope={scope}
                  write={write}
                  onDuplicate={() => setAdding({ kind: "profile", copy: profile.name })}
                  onRemove={() => setRemoving({ kind: "profile", name: profile.name })}
                  onBurst={api.burst ? () => setBurstFrom(profile.name) : undefined}
                  onPrompt={api.prompt ? () => setPromptOf(profile.prompt) : undefined}
                  flags={(() => {
                    const h = agents.find((a) => a.name === profile.agent);
                    return h
                      ? flagKeys(h)
                          .filter((k) => !(BUILTIN_FLAGS as readonly string[]).includes(k) && h.fields[k]?.value)
                          .map((k) => ({ key: k, template: h.fields[k]!.value }))
                      : [];
                  })()}
                />
              ) : (
                <p className="p-6 text-sm text-muted-foreground">No profiles configured.</p>
              )
            }
          />
        )}
      </SettingsSection>
      )}

      {adding ? (
        <AddAgentDialog
          kind={adding.kind}
          copy={adding.copy}
          scopeLabel={SCOPE_LABEL[scope]}
          names={adding.kind === "agent" ? agents.map((a) => a.name) : (profiles ?? []).map((p) => p.name)}
          agents={agents.map((a) => a.name)}
          prefill={(k) => prefillFor(agents, k)}
          onClose={() => setAdding(null)}
          onCreate={async (name, copy, extra) => {
            const base = copy ? (adding.kind === "agent" ? agentObject(copy) : profileObject(copy)) : {};
            const ok = await write(`burst.${adding.kind === "agent" ? "agents" : "profiles"}.${name}`, { ...base, ...extra }, name);
            if (ok) (adding.kind === "agent" ? setAgentPick : setProfilePick)(name);
            return ok;
          }}
        />
      ) : null}
      {removing ? (
        <RemoveDialog
          what={`${removing.kind === "agent" ? "harness" : "profile"} ${removing.name}`}
          where={scope === "global" ? "~/.rex-effort/burst.json" : "this effort's config"}
          onClose={() => setRemoving(null)}
          onRemove={() => write(`burst.${removing.kind === "agent" ? "agents" : "profiles"}.${removing.name}`, undefined, removing.name)}
        />
      ) : null}
      {burstFrom && profiles ? (
        <BurstDialog
          home={{ name: effort, session: summary?.session ?? effort }}
          profiles={profiles}
          profile={burstFrom}
          open
          onOpenChange={(o) => !o && setBurstFrom(null)}
        />
      ) : null}
      {promptOf ? <PromptDialog effort={effort} name={promptOf} onClose={() => setPromptOf(null)} /> : null}
    </SettingsPageContainer>
    </Writable.Provider>
  );
}
