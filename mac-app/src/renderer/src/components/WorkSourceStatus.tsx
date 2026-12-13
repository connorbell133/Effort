import { useState } from "react";
import type { EffortHome } from "../../../../../engine/node/src/shared/effort";
import { api, refreshEffortHome } from "~/lib/api";
import { Button } from "./ui/button";

export function WorkSourceStatus({ home }: { home: EffortHome }) {
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState(false);
  if (!home.workSources) return null;
  const { github, linear } = home.workSources;
  const label = (source: typeof github, name: string) => ({
    ready: "", unconfigured: name === "Linear" ? "No Linear project mapped." : "No GitHub repository linked.",
    disconnected: name + " is disconnected.", loading: "Loading " + name + "…",
    unavailable: name + " is unavailable.", stale: name + " is unavailable. Showing the last available results.",
  })[source];
  const retry = [github, linear].some(status => status === "stale" || status === "unavailable" || status === "disconnected");
  if (github === "ready" && linear === "ready") return null;
  return <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
    <span role="status">{label(github, "GitHub")} {label(linear, "Linear")} {error && "Refresh failed."}</span>
    {retry && <Button size="xs" variant="outline" disabled={retrying} onClick={async () => {
      setRetrying(true); setError(false);
      try { await api.poll?.(home.name); await refreshEffortHome(home.name); }
      catch { setError(true); }
      finally { setRetrying(false); }
    }}>{retrying ? "Refreshing…" : "Retry work data"}</Button>}
  </div>;
}
