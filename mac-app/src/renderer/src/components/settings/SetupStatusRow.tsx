import { useState } from "react";
import { CircleCheckIcon, CircleIcon, TerminalIcon } from "lucide-react";
import { setupPresentation, type SetupItem } from "../../../../../../engine/node/src/shared/setup";
import { api } from "../../lib/api";
import { Button } from "../ui/button";

export function SetupStatusRow({ item, stale, canOpenTerminal, compact = false, dismissReminder, showReminder }: {item:SetupItem; stale:boolean; canOpenTerminal:boolean; compact?:boolean; dismissReminder?:()=>void; showReminder?:()=>void}) {
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const status = setupPresentation(item,stale);
  const complete = status.tone === "success";
  const color = complete ? "text-success-foreground" : status.tone === "danger" ? "text-destructive" : "text-warning-foreground";
  const Icon = complete ? CircleCheckIcon : CircleIcon;
  const act = async () => {
    if (!item.action) return;
    setBusy(true);setMessage("");
    try {
      if (canOpenTerminal) {await api.openSetupTerminal(item.id);setMessage("Opened in Terminal. Press Enter there to run, then Check again here.");}
      else {await navigator.clipboard.writeText(item.action.command);setMessage("Command copied. Run it in your Mac’s terminal, then Check again.");}
    } catch {setMessage(`Could not open setup. Run this command in your terminal:\n${item.action.command}`);}
    finally {setBusy(false);}
  };
  return <div className="py-1.5">
    <div className="flex items-center gap-2">
      <Icon aria-hidden="true" className={`size-4 shrink-0 ${color}`} />
      <div className="min-w-0 flex-1" title={item.detail}>
        <div className={compact ? "min-w-0" : "flex flex-wrap items-baseline gap-x-2 gap-y-0.5"}>
          <strong className={`text-sm font-medium ${compact ? "block truncate" : ""}`}>{item.label}</strong>
          {!compact && <span className={`text-xs ${color}`}>{complete ? status.evidence : status.label}</span>}
        </div>
        {!complete && !compact && <p className="truncate text-xs text-muted-foreground">{item.detail}</p>}
      </div>
      {!item.required && (compact ? dismissReminder : showReminder) && <Button size="compact" variant="ghost" onClick={compact ? dismissReminder : showReminder} aria-label={`${compact ? "Dismiss reminder" : "Show reminder"}: ${item.label}`}>{compact ? "Dismiss" : "Show reminder"}</Button>}
      {item.action && <Button size="icon-sm" variant="ghost" disabled={busy} onClick={()=>void act()} title={`${canOpenTerminal ? "Open terminal" : "Copy command"}: ${item.action.label}`} aria-label={`${canOpenTerminal ? "Open terminal" : "Copy command"}: ${item.action.label}`}><TerminalIcon className="size-3.5" /></Button>}
    </div>
    {message && <p role="status" aria-live="polite" className="whitespace-pre-wrap break-words pl-6 text-xs text-muted-foreground">{message}</p>}
  </div>;
}
