import { useEffect, useState } from "react";
import type { BoardRevision } from "../../../../../../engine/node/src/shared/effort";
import { ago } from "../chat/SessionSurface.logic";

/** The age continues to grow while this host is unavailable and its last Board stays visible. */
export function BoardObservationAge({ revision }: { revision?: BoardRevision }) {
  const [now, setNow] = useState(Date.now);
  const observedAt = revision?.observedAt;
  const observed = Boolean(observedAt);
  useEffect(() => {
    if (!observed) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [observed]);
  const age = ago(observedAt ?? null, now);
  if (!revision || !age) return null;
  return (
    <p className="px-3 text-xs text-muted-foreground sm:px-4">
      Board observed on {revision.host === "local" ? "this Mac" : revision.host}{" "}
      <time dateTime={revision.observedAt} title={new Date(revision.observedAt).toLocaleString()}>{age}</time>
    </p>
  );
}
