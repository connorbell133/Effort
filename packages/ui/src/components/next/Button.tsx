// The redesign's button. primary is the suggested answer; text is a quiet action such as Reply. needs, finished
// and failed are the one coloured action in a panel: a light tint of the row's state colour with the text colour
// kept, so it passes contrast on any backdrop.
import { cn } from "../../lib/utils";

export type ButtonTone = "primary" | "secondary" | "text" | "needs" | "finished" | "failed";

const TONE: Record<ButtonTone, string> = {
  primary: "bg-button font-semibold text-button-text hover:bg-button/90",
  secondary: "bg-active font-medium text-text hover:bg-active/70",
  text: "font-normal text-quiet hover:text-text",
  needs: "bg-needs-you/18 font-medium text-text inset-ring inset-ring-needs-you/45 hover:bg-needs-you/26",
  finished: "bg-done/18 font-medium text-text inset-ring inset-ring-done/45 hover:bg-done/26",
  failed: "bg-failed/18 font-medium text-text inset-ring inset-ring-failed/45 hover:bg-failed/26",
};

/** size sm: inside a row or card (26px). md: a dialog's buttons (30px). */
export function Button({
  tone = "secondary",
  size = "sm",
  className,
  type = "button",
  ...props
}: { tone?: ButtonTone; size?: "sm" | "md" } & React.ComponentProps<"button">) {
  return (
    <button
      type={type}
      data-tone={tone}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center whitespace-nowrap rounded-row outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-field-line disabled:cursor-default disabled:opacity-50",
        size === "sm" ? "h-(--size-row) text-fact leading-4" : "h-7.5 px-(--space-pad) text-menu leading-4.5",
        size === "sm" && (tone === "text" ? "px-1" : "px-(--space-gap)"),
        TONE[tone],
        size === "md" && tone !== "primary" && "font-medium text-text",
        className,
      )}
      {...props}
    />
  );
}

/** Dictates a reply. A bare icon with no fill; bright and filled while it records. Press again to stop. */
export function VoiceButton({ listening = false, className, ...props }: { listening?: boolean } & Omit<React.ComponentProps<"button">, "children">) {
  return (
    <button
      type="button"
      aria-label={listening ? "Stop dictating" : "Dictate"}
      aria-pressed={listening}
      className={cn(
        "inline-flex h-(--size-row) w-5.5 shrink-0 cursor-pointer items-center justify-center rounded-sm outline-none hover:text-text focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-field-line disabled:cursor-default disabled:opacity-50",
        listening ? "text-text" : "text-quiet",
        className,
      )}
      {...props}
    >
      <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="size-3.5">
        <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" fill={listening ? "currentColor" : "none"} />
        <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
        <path d="M12 19v3" />
      </svg>
    </button>
  );
}
