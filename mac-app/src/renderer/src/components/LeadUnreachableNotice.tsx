import type { LeadUnreachable } from "../../../shared/leadUnreachable";

/** A Team Lead the Codex daemon lost: a plain status first, the recovery steps behind "How to reconnect". */
export function LeadUnreachableNotice({ notice }: { notice: LeadUnreachable }) {
  return <div role="status" className="min-w-0 text-sm">
    <p className="break-words"><strong className="font-medium">{notice.title}.</strong>{" "}
      <span className="text-muted-foreground">{notice.summary}</span></p>
    <details className="mt-0.5 text-xs text-muted-foreground">
      <summary className="w-fit cursor-pointer select-none hover:text-foreground">How to reconnect</summary>
      <ol className="mt-1 list-decimal space-y-0.5 ps-5">
        {notice.steps.map(step => <li key={step} className="break-words">{step}</li>)}
      </ol>
    </details>
  </div>;
}
