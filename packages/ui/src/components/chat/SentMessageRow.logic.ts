// How a user turn that Effort or another block typed reads in the chat: its sender as the engine recorded it
// (ChatMessage.sender, from the effort's sent ledger), never guessed from the text.
import type { MessageSender } from "../../shared/effort";

const PURPOSE: Record<string, string> = {
  kickoff: "Kickoff from Effort",
  handoff: "Handoff from Effort",
  nudge: "Nudge from Effort",
  notice: "Notice from Effort",
  review: "Review from Effort",
};

/** The row's heading. name: what the chat calls the sending block now ("Team Lead"), else its recorded name. */
export function sentLabel(sender: MessageSender, name?: string | null): string {
  if (sender.kind === "effort") return PURPOSE[sender.purpose] ?? "Message from Effort";
  return `Message from ${name || sender.name || "another agent"}`;
}

/** Kickoffs and handoffs are role prompts: folded until opened. Anything long folds too. */
export function sentFolded(sender: MessageSender, text: string): boolean {
  if (sender.kind === "effort" && (sender.purpose === "kickoff" || sender.purpose === "handoff")) return true;
  return text.length > 280 || text.split("\n").length > 4;
}

/** The first line, for a folded row's preview. */
export function sentPreview(text: string, max = 140): string {
  const line = text.trim().split("\n").find((l) => l.trim())?.trim() ?? "";
  return line.length > max ? line.slice(0, max - 1).trimEnd() + "…" : line;
}
