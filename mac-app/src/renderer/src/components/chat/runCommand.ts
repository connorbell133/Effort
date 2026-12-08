import { createContext, useContext } from "react";

/** Runs a shell command in a new block beside the chat's block; null outside a chat or with an older bridge. */
export const RunCommandContext = createContext<((command: string) => void) | null>(null);
export const useRunCommand = () => useContext(RunCommandContext);
