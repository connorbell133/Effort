import { CircleCheckIcon, CircleAlertIcon } from "lucide-react";
import { SetupStatusRow } from "../settings/SetupStatusRow";
import { Link } from "@tanstack/react-router";
import { useSetup } from "../../hooks/useSetup";
import { setupMissing, setupIssues, setupProgress, setupGuideNeedsAttention } from "../../../../../../engine/node/src/shared/setup";
import { Popover, PopoverTrigger, PopoverPopup, PopoverTitle } from "../ui/popover";
import { isSetupReminderDismissed, setSetupReminderDismissed } from "../../lib/setupReminders.store";
import { Button } from "../ui/button";
export function SetupChecklist() {
  const {value,error,retry,onOpen,loading} = useSetup();
  const count = value ? setupMissing(value.items) : null;
  const allIssues = value ? setupIssues(value.items) : [];
  const issues = value ? setupIssues(value.items,isSetupReminderDismissed) : [];
  const {complete,total,status} = setupProgress(value,error,false,loading,isSetupReminderDismissed);
  const reminderStatus = allIssues.length > issues.length ? "Optional reminders dismissed" : "";
  const label = status || (count === null ? "Checking setup…" : count ? `Setup · ${count} to check` : issues.length ? `Setup · ${issues.length} optional` : reminderStatus || "Setup checked");
  const needsAttention = value ? setupGuideNeedsAttention(value.items,isSetupReminderDismissed) : false;
  const CompleteIcon = value && !needsAttention ? CircleCheckIcon : CircleAlertIcon;
  return <Popover onOpenChange={open=>{if(open)onOpen();}}>
    <PopoverTrigger aria-label={`Setup guide · ${label}`} className="w-full rounded-md border border-sidebar-border px-2.5 py-2 text-left text-xs hover:bg-sidebar-accent focus-visible:outline-2">
      <span className="flex items-center gap-2"><CompleteIcon aria-hidden="true" className={`size-3.5 ${!value ? "text-muted-foreground" : !needsAttention ? "text-success-foreground" : count ? "text-destructive" : "text-warning-foreground"}`} /><span className="flex-1 font-medium">Setup guide</span><span className="text-muted-foreground">{complete === null ? error ? "Status unknown" : "Checking…" : `${complete}/${total}`}</span></span>
      {(status || reminderStatus) && complete !== null && <span role="status" className="mt-1 block text-muted-foreground">{status || reminderStatus}</span>}
      <span role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={total || 1} aria-valuenow={complete ?? undefined} aria-valuetext={complete === null ? status : `${complete} of ${total}${status || reminderStatus ? ` · ${status || reminderStatus}` : ""}`} className="mt-2 block h-0.5 overflow-hidden rounded-full bg-muted"><span className={`block h-full ${status || reminderStatus ? "bg-muted-foreground" : "bg-success-foreground"} transition-[width]`} style={{width:`${total && complete !== null ? complete / total * 100 : 0}%`}} /></span>
    </PopoverTrigger>
    <PopoverPopup side="top" align="start" alignOffset={4} width="auto" style={{width:"min(calc(var(--anchor-width) - 8px), calc(100vw - 2rem))"}} className="max-h-[70dvh] p-2.5">
      <PopoverTitle>Setup guide</PopoverTitle>
      {status && <p role={error ? "alert" : "status"} className="mt-2 text-xs">{status}</p>}
      {!value && !error && <p role="status" className="mt-2 text-sm">Checking this Mac…</p>}
      <ul className="my-2 divide-y text-xs">{issues.map(item=><li key={item.id}><SetupStatusRow compact dismissReminder={item.required ? undefined : () => setSetupReminderDismissed(item,true)} item={item} stale={false} canOpenTerminal={value?.canOpenSetupTerminal === true} /></li>)}</ul>
      {value && count===0 && <p className="my-2 text-xs">Required checks complete.</p>}
      {value?.engineRefreshPending && <p className="my-2 text-xs">Engine credential refresh pending.</p>}
      <div className="flex gap-2"><Button size="compact" variant="outline" onClick={retry}>Check again</Button><Link className="rounded px-2 py-1 text-xs underline" to="/settings/setup">Open Setup</Link></div>
    </PopoverPopup>
  </Popover>;
}
