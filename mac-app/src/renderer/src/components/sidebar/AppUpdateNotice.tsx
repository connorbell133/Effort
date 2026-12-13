import { useEffect, useState } from "react";
import { ArrowDownToLineIcon } from "lucide-react";
import { updateAction, updateMessage, type AppUpdate } from "../../../../../../engine/node/src/shared/appUpdate";
import { Button } from "../ui/button";

export function AppUpdateNotice() {
  const updates = window.desktopBridge?.updates;
  const [state, setState] = useState<AppUpdate>({ phase: "idle" });
  useEffect(() => {
    if (!updates) return;
    let awaitingSnapshot = true;
    const unsubscribe = updates.onChange(next => { awaitingSnapshot = false; setState(next); });
    void updates.state().then(next => { if (awaitingSnapshot) setState(next); }).catch(() => {});
    return () => { awaitingSnapshot = false; unsubscribe(); };
  }, [updates]);

  if (!updates || !("version" in state)) return null;
  const action = updateAction(state);
  return <div className="flex flex-col items-start gap-1 rounded-md bg-sidebar-accent px-2.5 py-2 text-xs">
    <span className="flex items-center gap-2 font-medium" role="status">
      <ArrowDownToLineIcon aria-hidden="true" className="size-3.5 shrink-0" />{updateMessage(state)}
    </span>
    {action && <div className="ml-5 flex items-center gap-3">
      <Button variant="link" size="compact" className="h-auto p-0 text-xs"
      onClick={() => state.phase === "ready" ? updates.restart(state.version) : updates.download(state.version)}>{action}</Button>
      <Button variant="link" size="compact" className="h-auto p-0 text-xs text-muted-foreground"
        aria-label="Remind me later" onClick={() => updates.defer()}>Later</Button>
    </div>}
  </div>;
}
