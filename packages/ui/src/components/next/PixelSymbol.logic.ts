// The cells of a pixel symbol, without React: an 8 by 8 grid in a 16 by 16 box, as SVG path data.
// The shape says what a row is and the fill says its state (docs/paper-design-map.md, PixelSymbol).

/** Circle for a burst, lane for an effort, rhombus for the Team lead. */
export type PixelKind = "burst" | "effort" | "lead";
/**
 * running: working, dithered and moving. asks: needs you. failed: exited or unfinished, with a cross cut out so
 * it does not rely on red alone. unseen: finished and not opened yet. waiting: alive but not working.
 * idle: finished and seen.
 */
export type PixelStatus = "running" | "asks" | "failed" | "unseen" | "waiting" | "idle";

/** How many frames the running dither cycles through. */
export const PIXEL_FRAMES = 8;

const GRID = 8;
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

function inside(kind: PixelKind, x: number, y: number): boolean {
  if (kind === "effort") return y >= 1 && y <= 6;
  const nx = (x + 0.5 - 4) / 4;
  const ny = (y + 0.5 - 4) / 4;
  return kind === "lead" ? Math.abs(nx) + Math.abs(ny) < 1.2 : nx * nx + ny * ny < 1;
}

/** Whether a running cell is lit in a frame: a diagonal gradient through a 4 by 4 Bayer matrix, moved one step a frame. */
function lit(x: number, y: number, frame: number): boolean {
  const t = ((((x + y) / 14 - frame / PIXEL_FRAMES) % 1) + 1) % 1;
  return 0.35 + 0.65 * t > (BAYER[(y % 4) * 4 + (x % 4)]! + 0.5) / 16;
}

const cell = (x: number, y: number) => `M${x * 2} ${y * 2}h1.72v1.72h-1.72z`;

/**
 * The symbol's cells as two paths. Every status but running is solid: all in `on`, `off` empty. Running splits
 * the shape by `frame` (0 is the still picture). Failed leaves both diagonals of the middle 4 by 4 cells empty.
 */
export function pixelCells(kind: PixelKind, status: PixelStatus, frame = 0): { on: string; off: string } {
  let on = "";
  let off = "";
  for (let y = 0; y < GRID; y++)
    for (let x = 0; x < GRID; x++) {
      if (!inside(kind, x, y)) continue;
      if (status === "failed" && x > 1 && x < 6 && (x === y || x + y === 7)) continue;
      if (status !== "running" || lit(x, y, frame)) on += cell(x, y);
      else off += cell(x, y);
    }
  return { on, off };
}
