// A row's mark: the shape says what the row is, the fill says its state. Running is dithered and moves; with
// reduced motion it is the still dither (index.css, pixel-frame).
import { cn } from "../../lib/utils";
import { PIXEL_FRAMES, pixelCells, type PixelKind, type PixelStatus } from "./PixelSymbol.logic";

const FILL: Record<PixelStatus, string> = {
  running: "fill-text",
  asks: "fill-needs-you",
  failed: "fill-failed",
  unseen: "fill-done",
  waiting: "fill-text",
  idle: "fill-idle",
};

const FRAMES = Array.from({ length: PIXEL_FRAMES }, (_, frame) => frame);

/** label: what a screen reader says for the mark. Without it the mark is hidden from them, for rows that say the state in text. */
export function PixelSymbol({ kind, status, label, className }: { kind: PixelKind; status: PixelStatus; label?: string; className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      className={cn("size-4 shrink-0", className)}
      data-kind={kind}
      data-status={status}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      {status === "running" ? (
        FRAMES.map((frame) => {
          const { on, off } = pixelCells(kind, "running", frame);
          return (
            <g key={frame} className="pixel-frame" data-frame={frame} style={{ animationDelay: `${frame * 120}ms` }}>
              <path d={off} className="fill-unlit" />
              <path d={on} className={FILL.running} />
            </g>
          );
        })
      ) : (
        <path d={pixelCells(kind, status).on} className={FILL[status]} />
      )}
    </svg>
  );
}
