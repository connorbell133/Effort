import { useState } from "react";
import type { PanelTab } from "./panelTab.logic.ts";

/** A tab pick belongs to one block/file/link; opening a file is also an explicit pick. */
export function usePanelTab(
  key: string,
  fallback: PanelTab | "file",
  onOpenFile?: (path: string, blockId?: string) => void,
) {
  const [picked, setPicked] = useState<{ key: string; tab: PanelTab | "file" } | null>(null);
  const select = (tab: PanelTab | "file") => setPicked({ key, tab });
  return {
    active: picked?.key === key ? picked.tab : fallback,
    select,
    openFile: (path: string, blockId?: string) => {
      select("file");
      onOpenFile?.(path, blockId);
    },
  };
}
