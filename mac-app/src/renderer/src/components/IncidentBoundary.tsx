import { Component, useEffect, useState, type ReactNode } from "react";
import type { IncidentPreview } from "../../../../../engine/node/src/shared/incidents";
import { captureRendererFailure, previewIncidents } from "../lib/incidents";
import { Button } from "./ui/button";

export function IncidentHistory() {
  const [history, setHistory] = useState<IncidentPreview | null>(null);
  const [failed, setFailed] = useState(false);
  return (
    <details onToggle={event => {
      if (!event.currentTarget.open) return;
      setFailed(false);
      void previewIncidents().then(setHistory, () => setFailed(true));
    }}>
      <summary className="cursor-pointer text-sm font-medium">View local incident history</summary>
      {failed ? <p role="status">Incident history is unavailable.</p>
        : history ? history.incidents.length
          ? <pre className="max-h-80 overflow-auto rounded border p-3 text-xs">{JSON.stringify(history, null, 2)}</pre>
          : <p role="status" className="text-sm text-muted-foreground">No local incidents.</p>
        : <p role="status" className="text-sm text-muted-foreground">Loading local incident history…</p>}
    </details>
  );
}

function RecoverView({ retry }: { retry: () => void }) {
  return (
    <section className="flex min-h-0 flex-1 flex-col items-start gap-4 overflow-auto p-6" role="alert">
      <h1 className="font-semibold">Effort could not display this view</h1>
      <Button onClick={retry} variant="outline">Try again</Button>
      <IncidentHistory />
    </section>
  );
}

export function RouteIncidentBoundary({ error, reset }: { error: unknown; reset: () => void }) {
  useEffect(() => { captureRendererFailure("renderer.boundary", error, "renderer.route"); }, [error]);
  return <RecoverView retry={reset} />;
}

export class IncidentBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { captureRendererFailure("renderer.boundary", error, "renderer.root"); }
  render() {
    return this.state.failed ? <RecoverView retry={() => this.setState({ failed: false })} /> : this.props.children;
  }
}
