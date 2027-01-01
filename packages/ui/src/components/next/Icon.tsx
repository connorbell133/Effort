// The redesign's line glyphs: 14px, one stroke weight, coloured by the text colour of whatever holds them.
import { cn } from "../../lib/utils";

const PATHS = {
  search: ["M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z", "M20 20l-3.5-3.5"],
  // Three lines that shrink toward the bottom.
  filter: ["M4 7h16", "M7 12h10", "M10 17h4"],
  add: ["M12 5v14", "M5 12h14"],
  "chevron-down": ["M6 9l6 6 6-6"],
  "chevron-right": ["M9 6l6 6-6 6"],
  check: ["m5 12.5 4.5 4.5L19 7.5"],
  close: ["M6 6l12 12", "M18 6 6 18"],
  // A window with its right panel marked off.
  panel: ["M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Z", "M15 4v16"],
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn("size-3.5 shrink-0", className)}
    >
      {PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

/** A bare glyph that is a button: no fill, a hit area larger than the glyph. lit: bright, for a control that is on. */
export function IconButton({
  icon,
  label,
  lit = false,
  className,
  ...props
}: { icon: IconName; label: string; lit?: boolean } & Omit<React.ComponentProps<"button">, "children" | "aria-label">) {
  return (
    <button
      type="button"
      aria-label={label}
      className={cn(
        "-m-1 inline-flex size-5.5 shrink-0 cursor-pointer items-center justify-center rounded-sm outline-none hover:text-text focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-field-line disabled:cursor-default disabled:opacity-50",
        lit ? "text-text" : "text-mark",
        className,
      )}
      {...props}
    >
      <Icon name={icon} />
    </button>
  );
}
