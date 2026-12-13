import { useState } from "react";
import type { LeadUnreachable } from "../../../../../engine/node/src/shared/leadUnreachable";

/**
 * A Team Lead the Codex daemon lost: one line with the plain status and "How to reconnect", which opens what happened
 * and the recovery steps under it.
 */
export function LeadUnreachableNotice({ notice }: { notice: LeadUnreachable }) {
  const [open, setOpen] = useState(false);
  return <div role="status" className="min-w-0 text-sm">
    <p className="break-words"><strong className="font-medium">{notice.title}.</strong>{" "}
      <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)}
        className="cursor-pointer whitespace-nowrap text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground">
        How to reconnect</button></p>
    {open && <div className="mt-1 text-xs text-muted-foreground"><p className="break-words">{notice.summary}</p>
      <ol className="mt-1 list-decimal space-y-0.5 ps-5">
        {notice.steps.map(step => <li key={step} className="break-words">{step}</li>)}
      </ol></div>}
  </div>;
}
