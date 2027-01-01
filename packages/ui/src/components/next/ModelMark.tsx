// The harness a row runs, as a quiet grey mark. A row shows it only when the models inside its effort differ.
// opencode's is its own square mark (a frame with its lower half filled); a harness with no mark here gets its
// first letter.
import { cn } from "../../lib/utils";
import { harnessName } from "../../shared/effort";
import { CLAUDE_MARK, CODEX_MARK } from "./ModelMark.paths";

/** harness null: an empty slot of the same size, so marks stay in a column. */
export function ModelMark({ harness, className }: { harness: string | null; className?: string }) {
  const box = cn("size-3.5 shrink-0", className);
  if (harness === null) return <span aria-hidden className={cn("inline-block", box)} />;
  const label = harnessName(harness);
  const common = { role: "img", "aria-label": label, "data-harness": harness, className: cn("fill-mark", box) } as const;
  if (harness === "claude")
    return (
      <svg {...common} viewBox="0 0 256 257">
        <path d={CLAUDE_MARK} />
      </svg>
    );
  if (harness === "codex")
    return (
      <svg {...common} viewBox="100 100 411 411">
        <path fillRule="evenodd" clipRule="evenodd" d={CODEX_MARK} />
      </svg>
    );
  if (harness === "opencode")
    return (
      <svg {...common} viewBox="-3 0 30 30">
        <path fillRule="evenodd" d="M0 0h24v30H0V0Zm6 6v18h12V6H6Z" />
        <path d="M6 15h12v9H6z" opacity="0.4" />
      </svg>
    );
  return (
    <span role="img" aria-label={label} data-harness={harness} className={cn("inline-flex items-center justify-center text-fact font-medium uppercase leading-none text-mark", box)}>
      {label.slice(0, 1)}
    </span>
  );
}
