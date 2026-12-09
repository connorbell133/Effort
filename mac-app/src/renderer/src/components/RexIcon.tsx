import blackOutline from "../assets/logo-outline-black.svg?raw";
import whiteOutline from "../assets/logo-outline-white.svg?raw";

// At 16px the supplied 3/168 stroke is less than a third of a pixel. Keep the original paths.
function buttonMark(outline: string) {
  return "data:image/svg+xml," + encodeURIComponent(outline.replace('stroke-width="3"', 'stroke-width="14"'));
}

const light = buttonMark(blackOutline);
const dark = buttonMark(whiteOutline);

export function RexIcon() {
  return <span aria-hidden className="inline-flex size-4 shrink-0">
    <img src={light} alt="" className="size-full dark:hidden" />
    <img src={dark} alt="" className="hidden size-full dark:block" />
  </span>;
}
