// How `settle` answers a harness's startup dialogs (an agent's `dialogs`, `{screen text: key}`) without pressing a key
// blind. A dialog that is a picker (Claude Code's folder trust, Codex's "Trust this folder?") takes Enter on whichever
// row is highlighted, and the highlighted row is the harness's choice, not ours: Claude Code 2.1.346 highlights
// "No, exit" first, so pressing Enter on sight quit every burst in a folder it had not trusted (EFT-312). So the text
// a dialog names is the choice to make: the cursor is moved onto that row and seen there before the key goes. A
// picker whose rows cannot be read, or whose rows do not include that text, is left for the person. Pure: no Rex.

/** Glyphs a harness picker draws in front of its highlighted row: Claude Code ❯, Codex ›, and the usual others. */
const CURSOR = /^(\s*)([❯›▸▶➤>])(\s+)(\S.*)$/;
/** A picker row's number, as Claude Code and Codex print them ("1. Yes"). */
const NUMBER = /^\d+[.)]\s+/;

export interface Picker {
  /** Each row's text, without its cursor or number. */
  rows: string[];
  /** The highlighted row. */
  cursor: number;
}

const indent = (line: string) => line.length - line.trimStart().length;

/**
 * The picker whose highlighted row is `lines[at]`: the rows printed in line with it, above and below, up to a blank
 * line or a line printed further left. A line printed further right is a row's wrapped tail or its description.
 */
function pickerAt(lines: string[], at: number): Picker | null {
  const m = CURSOR.exec(lines[at]!)!;
  const column = m[1]!.length + m[2]!.length + m[3]!.length;
  const rows: string[] = [m[4]!.trim()];
  let cursor = 0;
  const row = (line: string) => (line.trim() && indent(line) === column ? line.trim() : null);
  const stop = (line: string) => !line.trim() || indent(line) < column || CURSOR.test(line);
  for (let i = at - 1; i >= 0 && !stop(lines[i]!); i--) {
    const r = row(lines[i]!);
    if (r !== null) rows.unshift(r), cursor++;
  }
  for (let i = at + 1; i < lines.length && !stop(lines[i]!); i++) {
    const r = row(lines[i]!);
    if (r !== null) rows.push(r);
  }
  return rows.length >= 2 ? { rows: rows.map((r) => r.replace(NUMBER, "")), cursor } : null;
}

/** The pickers on a screen, bottom-most last. A lone highlighted line (a harness's composer) is not a picker. */
export function pickers(screen: string): Picker[] {
  const lines = screen.split(/\r?\n/).map((l) => l.trimEnd());
  const out: Picker[] = [];
  lines.forEach((l, i) => {
    if (!CURSOR.test(l)) return;
    const p = pickerAt(lines, i);
    if (p) out.push(p);
  });
  return out;
}

/**
 * What to do about dialog `text`, now on `screen`, whose answer is `key`:
 * - `press` these keys; `answered` when they answer the dialog (the cursor is already on its row, or it is no picker),
 *   not when they only move the cursor, which the next look at the screen has to see on the row first;
 * - `leave` it for the person, saying why: a picker that does not offer `text` as a choice, or a numbered row whose
 *   highlight cannot be read.
 */
export type DialogStep = { press: string[]; answered: boolean } | { leave: string };

export function dialogStep(screen: string, text: string, key: string): DialogStep {
  const all = pickers(screen);
  for (const p of all.reverse()) {
    const target = p.rows.findIndex((r) => r.includes(text));
    if (target < 0) continue;
    if (target === p.cursor) return { press: [key], answered: true };
    const move = target > p.cursor ? "down" : "up";
    return { press: Array(Math.abs(target - p.cursor)).fill(move), answered: false };
  }
  if (all.length) return { leave: `"${text}" is not one of the choices on screen (${all.at(-1)!.rows.join(" · ")})` };
  const line = screen.split(/\r?\n/).find((l) => l.includes(text)) ?? "";
  // A numbered row with no cursor glyph: the highlight is drawn some other way (colour), so which row Enter picks is unknown.
  if (NUMBER.test(line.trim())) return { leave: `"${text}" is a numbered choice, and the screen does not show which choice is highlighted` };
  return { press: [key], answered: true };
}

/**
 * A picker on screen that no dialog matched, as a reason for the person: a startup question Effort has no answer for
 * (a harness that reworded its trust choice, or asks something new). Null when there is none.
 */
export function unmatchedPicker(screen: string): string | null {
  const p = pickers(screen).at(-1);
  return p ? `its harness asks a question with choices Effort has no answer for (${p.rows.join(" · ")})` : null;
}
