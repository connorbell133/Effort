// The composer's slash menu, without React: when it opens, what it lists, and what picking an entry does.
// After t3code's composerSlashCommandSearch.ts, with its ranking reduced to name and description matches.
import type { SlashCommand } from "../../../../../../engine/node/src/shared/effort";

/**
 * The text typed after a leading "/" (or "$", a Codex skill's sigil) up to the caret, or null: the menu is open only
 * inside the first word.
 */
export function slashQuery(text: string, caret: number): string | null {
  return /^[/$](\S*)$/.exec(text.slice(0, caret))?.[1] ?? null;
}

/** A command as it is typed: /name, or $name for a Codex skill. */
export const typedAs = (c: Pick<SlashCommand, "name" | "sigil">) => `${c.sigil ?? "/"}${c.name}`;

/** Name exact, prefix, prefix of a part (after - _ :), anywhere; then the description. Ties keep the given order. */
function score(c: SlashCommand, q: string): number | null {
  const name = c.name.toLowerCase();
  if (name === q) return 0;
  if (name.startsWith(q)) return 1;
  if (name.split(/[-_:]/).some((part) => part.startsWith(q))) return 2;
  if (name.includes(q)) return 3;
  if (c.description.toLowerCase().includes(q)) return 4;
  return null;
}

/** sigil "$": only what is typed with it (Codex skills); "/" lists everything, skills included. */
export function searchCommands(commands: readonly SlashCommand[], query: string, sigil: "/" | "$" = "/"): SlashCommand[] {
  const q = query.trim().toLowerCase();
  const from = sigil === "$" ? commands.filter((c) => c.sigil === "$") : commands;
  if (!q) return [...from];
  return from
    .map((c, i) => ({ c, i, s: score(c, q) }))
    .filter((x) => x.s !== null)
    .sort((a, b) => a.s! - b.s! || a.i - b.i)
    .map((x) => x.c);
}

/** The prompt with its first word replaced by the command as it is typed and a space, and the caret after that space. */
export function applyCommand(text: string, caret: number, command: Pick<SlashCommand, "name" | "sigil">): { text: string; caret: number } {
  const head = `${typedAs(command)} `;
  return { text: head + text.slice(caret).replace(/^\S*\s*/, ""), caret: head.length };
}
