import { useReducer } from "react";

// Each renderer owns its own preferences. Returning to a conversation reattaches with a fresh snapshot.
const terminalBlocks = new Set<string>();
export function openConversationTerminal(block: string) { terminalBlocks.add(block); }

export function useConversationView(block: string | null, views = terminalBlocks) {
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  return {
    terminal: block !== null && views.has(block),
    select(terminal: boolean) {
      if (!block || views.has(block) === terminal) return;
      if (terminal) views.add(block);
      else views.delete(block);
      refresh();
    },
  };
}
