import { useEffect, useRef } from "react";
import effortMark from "../assets/effort-mark.svg";
import { cn } from "../lib/utils";

/** The Effort mark with a progress line that glides toward full while something connects.
 * Without a label it is decoration, for a page that already announces its status elsewhere. */
export function EffortLoading({ label, className }: { label?: string; className?: string }) {
  const fill = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    // Hold the node: React detaches the ref before this cleanup runs, and a frame can land in between.
    const line = fill.current!;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const start = performance.now();
    let frame = 0;
    const advance = (now: number) => {
      const elapsed = Math.max(0, now - start);
      // About 60% at 800 ms, then a continuous glide toward 96% while Rex connects.
      line.style.transform = `scaleX(${0.04 + 0.92 * elapsed / (elapsed + 500)})`;
      frame = requestAnimationFrame(advance);
    };
    const syncMotion = () => {
      cancelAnimationFrame(frame);
      if (motion.matches) line.style.removeProperty("transform");
      else advance(performance.now());
    };
    syncMotion();
    motion.addEventListener("change", syncMotion);
    return () => { cancelAnimationFrame(frame); motion.removeEventListener("change", syncMotion); };
  }, []);
  return <div role={label ? "status" : undefined} aria-hidden={label ? undefined : true} className={cn("absolute inset-0 z-10 grid place-items-center bg-card/60 text-muted-foreground backdrop-blur-2xl", className)}>
    <div className="flex flex-col items-center gap-3">
      <span aria-hidden className="size-10 bg-current" style={{ mask: `url("${effortMark}") center / contain no-repeat` }} />
      <span aria-hidden className="h-0.5 w-14 overflow-hidden rounded-full bg-muted-foreground/15">
        <span ref={fill} className="block size-full origin-left rounded-full bg-muted-foreground/70 [transform:scaleX(.04)] motion-reduce:[transform:scaleX(.6)]" />
      </span>
    </div>
    {label && <span className="sr-only">{label}</span>}
  </div>;
}
