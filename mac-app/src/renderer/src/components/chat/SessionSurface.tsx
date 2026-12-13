// The Session tab: the open block's current harness session, as the harness recorded it (main/session.ts). Its rows are
// t3code's thread details usage rows (apps/web/src/components/chat/ThreadDetailsUsage.tsx: UsageRow, the context and
// limit rows), without its usage page link, pools and sign-in prompt. Nothing here is the effort's: sibling blocks are
// in Bursts and Blocks; subagents are only the agents this session's harness says it started.
import { CheckCircle2Icon, CircleHelpIcon, TriangleAlertIcon, XCircleIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import type { Block, BlockSession } from "../../../../../../engine/node/src/shared/effort";
import { useBlockSessionState } from "~/lib/api";
import { useGT } from "~/lib/i18n";
import { cn } from "~/lib/utils";
import { HarnessIcon, harnessName } from "../HarnessIcon";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { ago, contextView, formatTokens, limitView, splitSubagents, type Tone } from "./SessionSurface.logic";
import { THREAD_DETAILS_PANEL_ICON_CLASS, THREAD_DETAILS_PANEL_LABEL_CLASS } from "./threadDetailsPanelStyles";

const GRID = "grid grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 text-xs";

function Note({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("col-span-3 px-2.5 pb-1 text-xs leading-4.5 text-muted-foreground", className)}>{children}</p>;
}

/** Now, every 30 s: "ago" and "resets in" move on while the session is quiet. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

export function SessionSurface({ block }: { block: Block | null }) {
  const { value, error } = useBlockSessionState(block?.id ?? null);
  const now = useNow();
  if (!block) return <Note className="py-1.5">Open a chat to see its session.</Note>;
  if (value === null && !error) return <Note className="py-1.5">Reading the session…</Note>;
  if (value === null) return <Note className="py-1.5 text-destructive-foreground">{error}</Note>;
  if (value === false)
    return (
      <Note className="py-1.5">
        No harness session recorded for {block.name}: a shell, or an agent whose harness keeps no transcript the app can read.
      </Note>
    );
  return <SessionDetails s={value} now={now} />;
}

function SessionDetails({ s, now }: { s: BlockSession; now: number }) {
  const harness = harnessName(s.harness);
  return (
    <>
      <ThreadDetailsSection headingId="session-current" title="Session" separated={false}>
        <div>
          <div className="flex h-8 min-w-0 items-center gap-2.5 px-2.5 text-[13px] font-medium text-foreground/80">
            <HarnessIcon harness={s.harness} className="size-4" />
            <span className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>{s.model ?? harness}</span>
            {s.updatedAt ? <span className="shrink-0 text-xs font-normal text-muted-foreground">{ago(s.updatedAt, now)}</span> : null}
          </div>
          <Note>
            {harness}
            {s.session ? (
              <>
                {" · "}
                <span className="font-mono select-all" title={s.session}>
                  {s.session.slice(0, 8)}
                </span>
              </>
            ) : null}
          </Note>
        </div>
      </ThreadDetailsSection>
      <ContextSection s={s} now={now} />
      <LimitsSection s={s} now={now} />
      <TokensSection s={s} />
      <SubagentsSection s={s} now={now} />
    </>
  );
}

function ContextSection({ s, now }: { s: BlockSession; now: number }) {
  const view = s.context && contextView(s.context);
  const shown = s.compactions.slice(-3).reverse();
  return (
    <ThreadDetailsSection headingId="session-context" title="Context window">
      <div className={GRID}>
        {s.context && view ? (
          <UsageRow
            label="Context"
            fill={view.used}
            tone={view.tone}
            muted
            value={view.value}
            ariaValue={view.used !== null ? `${view.used}% used` : `${s.context.used.toLocaleString()} tokens`}
            tooltip={
              <>
                <span className="text-foreground">
                  {s.context.used.toLocaleString()}
                  {s.context.window ? ` of ${s.context.window.toLocaleString()}` : ""} tokens in context
                </span>
                {s.context.at ? <span className="text-muted-foreground">As of its last turn, {ago(s.context.at, now)}</span> : null}
              </>
            }
          />
        ) : (
          <UsageRow label="Context" fill={null} tone={null} value="Not reported yet" tooltip="No turn has reported its context since the session started or last compacted." />
        )}
        {s.context && !s.context.window && s.harness === "claude" ? (
          <Note>Window size not recorded: run /context in this chat and it shows here.</Note>
        ) : null}
        {shown.map((c, i) => (
          <UsageRow
            key={`${c.at}-${i}`}
            label={c.trigger ? `Compacted · ${c.trigger}` : "Compacted"}
            fill={null}
            tone={null}
            value={
              c.before !== null && c.after !== null
                ? `${formatTokens(c.before)} → ${formatTokens(c.after)}`
                : c.before !== null
                  ? `${formatTokens(c.before)} before`
                  : c.after !== null
                    ? `${formatTokens(c.after)} after`
                    : (ago(c.at, now) ?? "")
            }
            tooltip={
              <>
                <span className="text-foreground">Context compacted{c.trigger ? ` (${c.trigger})` : ""}</span>
                <span className="text-muted-foreground">
                  {c.before !== null ? `${c.before.toLocaleString()} tokens before` : "Size before not recorded"}
                  {" · "}
                  {c.after !== null ? `${c.after.toLocaleString()} after` : "size after not recorded"}
                </span>
                {c.at ? <span className="text-muted-foreground">{ago(c.at, now)}</span> : null}
              </>
            }
          />
        ))}
        {s.compactions.length > shown.length ? <Note>{s.compactions.length - shown.length} earlier compactions</Note> : null}
      </div>
    </ThreadDetailsSection>
  );
}

function LimitsSection({ s, now }: { s: BlockSession; now: number }) {
  const harness = harnessName(s.harness);
  const l = s.limits;
  return (
    <ThreadDetailsSection headingId="session-limits" title="Account limits">
      <div className={GRID}>
        {s.limitNote ? (
          <p className="col-span-3 flex gap-1.5 px-2.5 pb-1.5 text-xs leading-4.5 text-warning-foreground">
            <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0">
              {s.limitNote.text}
              {s.limitNote.at ? <span className="text-muted-foreground"> · {ago(s.limitNote.at, now)}</span> : null}
            </span>
          </p>
        ) : null}
        {l ? (
          <>
            {l.windows.map((w) => {
              const v = limitView(w, now);
              return (
                <div key={w.label} className="col-span-3 grid grid-cols-subgrid">
                  <UsageRow
                    label={w.label}
                    fill={v.left}
                    tone={v.tone}
                    value={v.value}
                    ariaValue={v.left !== null ? `${v.left}% left` : "reset since reported"}
                    tooltip={
                      <>
                        <span className="text-foreground">
                          {w.label}: {w.usedPercent}% used
                        </span>
                        {v.detail ? <span className="text-muted-foreground">{v.detail}</span> : null}
                      </>
                    }
                  />
                  {v.detail ? <Note>{v.detail}</Note> : null}
                </div>
              );
            })}
            {l.credits ? <UsageRow label="Credits" fill={null} tone={null} value={l.credits} tooltip="The account's credit balance" /> : null}
            {l.reached ? (
              <Note className="text-warning-foreground">
                {harness} reports the {l.reached} limit reached.
              </Note>
            ) : null}
            <Note>
              Shared by every {harness} session on this account{l.plan ? ` (${l.plan})` : ""}. Reported by {l.source ?? "a session"}
              {l.at ? ` ${ago(l.at, now)}` : ""}.
            </Note>
          </>
        ) : (
          <>
            <UsageRow label="Limits" fill={null} tone={null} value="Not recorded" tooltip={`${harness} has not recorded this account's limits anywhere the app can read.`} />
            <Note>
              {s.harness === "claude"
                ? "Claude Code shows the account's 5-hour and weekly limits only in its status line; it writes them to no file."
                : `${harness} reports the account's limits with each turn; none has yet.`}
            </Note>
          </>
        )}
      </div>
    </ThreadDetailsSection>
  );
}

function TokensSection({ s }: { s: BlockSession }) {
  return (
    <ThreadDetailsSection headingId="session-tokens" title="Tokens this session">
      <div className={GRID}>
        {s.tokens.length === 0 ? <Note>No turns yet.</Note> : null}
        {s.tokens.map((t) => (
          <UsageRow
            key={t.label}
            label={t.label}
            fill={null}
            tone={null}
            value={t.part ? `${formatTokens(t.value)} · ${formatTokens(t.part.value)} ${t.part.label}` : formatTokens(t.value)}
            tooltip={
              <span className="text-foreground">
                {t.value.toLocaleString()} {t.label.toLowerCase()} tokens
                {t.part ? `, ${t.part.value.toLocaleString()} ${t.part.label}` : ""}
              </span>
            }
          />
        ))}
      </div>
    </ThreadDetailsSection>
  );
}

const STATE_ICON: Record<BlockSession["subagents"][number]["state"], ReactNode> = {
  running: <Spinner size="md" tone="muted" />,
  completed: <CheckCircle2Icon className={cn(THREAD_DETAILS_PANEL_ICON_CLASS, "text-success")} />,
  interrupted: <XCircleIcon className={cn(THREAD_DETAILS_PANEL_ICON_CLASS, "text-warning")} />,
  unknown: <CircleHelpIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />,
};

function SubagentRow({ a, now }: { a: BlockSession["subagents"][number]; now: number }) {
  const when = a.state === "running" ? (a.updatedAt ? `active ${ago(a.updatedAt, now)}` : null) : a.updatedAt ? `${a.state} ${ago(a.updatedAt, now)}` : a.state;
  return (
    <div className="pb-1" data-subagent={a.state}>
      <div className="flex h-8 min-w-0 items-center gap-2.5 px-2.5 text-[13px] font-medium text-foreground/80">
        {STATE_ICON[a.state]}
        <span className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)} title={a.name}>
          {a.name}
        </span>
        <span className={cn("shrink-0 text-xs font-normal", a.state === "running" ? "text-foreground/80" : "text-muted-foreground")}>{a.state}</span>
      </div>
      <div className="flex min-h-5 min-w-0 flex-wrap items-center gap-x-1.5 ps-9 pe-2.5 text-xs text-muted-foreground">
        {[a.type, a.model, a.background ? "background" : null, when].filter(Boolean).join(" · ")}
      </div>
    </div>
  );
}

function SubagentsSection({ s, now }: { s: BlockSession; now: number }) {
  const { running, rest } = splitSubagents(s.subagents);
  const [open, setOpen] = useState(false);
  return (
    <ThreadDetailsSection
      headingId="session-subagents"
      title="Subagents"
      actions={running.length ? <span className="text-2xs tabular-nums text-muted-foreground">{running.length} running</span> : undefined}
    >
      <div>
        {s.subagents.length === 0 ? <Note>None started in this session.</Note> : null}
        {s.subagents.length > 0 && running.length === 0 ? <Note>None running.</Note> : null}
        {running.map((a) => (
          <SubagentRow key={a.id} a={a} now={now} />
        ))}
        {rest.length ? (
          <>
            <div className="h-8 px-0.5">
              <CollapsibleSectionHeader
                expanded={open}
                tone="muted"
                onClick={() => setOpen((o) => !o)}
                accessory={<span className="font-normal tabular-nums">{rest.length}</span>}
              >
                Finished
              </CollapsibleSectionHeader>
            </div>
            {open ? rest.map((a) => <SubagentRow key={a.id} a={a} now={now} />) : null}
          </>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}

/** t3code's UsageRow: label, hairline bar, value; the row opens a tooltip with the details. No usage page to link to. */
function UsageRow({
  label,
  fill,
  tone,
  value,
  ariaValue = value,
  tooltip,
  muted = false,
}: {
  label: string;
  /** Bar fill from 0 to 100. Null hides the bar. */
  fill: number | null;
  tone: Tone;
  value: string;
  ariaValue?: string;
  tooltip: ReactNode;
  muted?: boolean;
}) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <div
            tabIndex={0}
            aria-label={gt`${{ label }}: ${{ value: ariaValue }}`}
            className="col-span-3 grid h-6 cursor-default grid-cols-subgrid items-center rounded-lg px-2.5 outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-black/[0.035] dark:hover:bg-white/[0.08] dark:data-popup-open:bg-white/[0.08]"
          />
        }
      >
        <span className="max-w-36 truncate text-muted-foreground">{label}</span>
        {fill !== null ? (
          <span className="relative h-[3px] rounded-full bg-muted-foreground/30 dark:bg-muted-foreground/20">
            {fill > 0 ? (
              <span
                className={cn(
                  "absolute inset-y-0 left-0 rounded-full",
                  tone === "error" ? "bg-error" : tone === "warning" ? "bg-warning" : muted ? "bg-muted-foreground" : "bg-foreground/80",
                )}
                style={{ width: `max(${fill}%, 6px)` }}
              />
            ) : null}
          </span>
        ) : null}
        <span
          className={cn(
            // Text-only rows span the bar column so they never widen the shared value column.
            "truncate text-end font-medium tabular-nums",
            fill === null && "col-span-2",
            tone === "error" ? "text-error-foreground" : tone === "warning" ? "text-warning-foreground" : fill === null ? "text-muted-foreground" : "text-foreground/80",
          )}
        >
          {value}
        </span>
      </TooltipTrigger>
      {/* Rows sit 8px inside the card; clear its edge instead of overlapping it. */}
      <TooltipPopup side="left" sideOffset={16}>
        <div className="flex flex-col gap-0.5">{tooltip}</div>
      </TooltipPopup>
    </Tooltip>
  );
}
