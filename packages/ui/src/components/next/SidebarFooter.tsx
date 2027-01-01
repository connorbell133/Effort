// What is pinned to the sidebar's bottom: a health line while something is wrong, the setup guide while setup
// is unfinished, then the footer bar.
import { cn } from "../../lib/utils";

const FOCUS = "outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-field-line";

/** What is wrong, in red, and the one way to fix it. Show it only while something is wrong. */
export function HealthLine({ label, action }: { label: string; action?: { label: string; onClick: () => void } }) {
  return (
    <div role="alert" className="flex min-h-9 shrink-0 items-center gap-(--space-gap) rounded-card bg-raised px-(--space-pad) py-2">
      <span className="min-w-0 flex-1 text-menu font-medium leading-4.5 text-failed">{label}</span>
      {action ? (
        <button type="button" onClick={action.onClick} className={cn("shrink-0 cursor-pointer rounded-sm text-menu font-medium leading-4.5 text-text", FOCUS)}>
          {action.label}
        </button>
      ) : null}
    </div>
  );
}

/** Setup's progress, as a button that opens Setup. */
export function SetupGuide({ done, total, onOpen }: { done: number; total: number; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className={cn("flex cursor-pointer flex-col gap-2 rounded-card bg-raised px-(--space-pad) py-2.5 text-left hover:bg-active", FOCUS)}>
      <span className="flex items-center gap-(--space-gap)">
        <span className="flex-1 text-menu font-medium leading-4.5 text-text">Setup guide</span>
        <span className="text-fact leading-4 text-quiet">
          {done} of {total}
        </span>
      </span>
      <span role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} className="flex h-0.5 rounded-full bg-line">
        <span className="h-0.5 rounded-full bg-text" style={{ width: `${total ? Math.min(100, (done / total) * 100) : 0}%` }} />
      </span>
    </button>
  );
}

/** onProject: the link to the project's page (shared context folders and burst profiles); leave out to hide it. */
export function FooterBar({ onProject, onSettings }: { onProject?: () => void; onSettings: () => void }) {
  return (
    <div className="flex h-8 items-center gap-(--space-gap) px-(--space-pad)">
      <div className="flex min-w-0 flex-1">
        {onProject ? (
          <button type="button" onClick={onProject} className={cn("flex cursor-pointer items-center gap-(--space-gap) rounded-sm text-menu leading-4.5 text-quiet hover:text-text", FOCUS)}>
            <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" className="size-3.5 shrink-0 text-mark">
              <rect x="4" y="4" width="6" height="6" rx="1" />
              <rect x="14" y="4" width="6" height="6" rx="1" />
              <rect x="4" y="14" width="6" height="6" rx="1" />
              <rect x="14" y="14" width="6" height="6" rx="1" />
            </svg>
            Project
          </button>
        ) : null}
      </div>
      <button type="button" aria-label="Settings" onClick={onSettings} className={cn("-m-1 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-mark hover:text-text", FOCUS)}>
        <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="size-4">
          <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      </button>
    </div>
  );
}
