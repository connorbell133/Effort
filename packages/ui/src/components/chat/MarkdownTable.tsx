// Ported from t3code apps/web/src/components/chat/MarkdownTable.tsx: the copy-as (Markdown, CSV, HTML, PNG)
// menu is dropped; the scrolling container stays.
import type { ComponentProps } from "react";

import { ScrollArea } from "../ui/scroll-area";

export function MarkdownTable({ children, ...props }: ComponentProps<"table">) {
  return (
    <div className="chat-markdown-table-container">
      <ScrollArea radius="none" chainVerticalScroll scrollFade className="w-full max-w-full">
        <table {...props}>{children}</table>
      </ScrollArea>
    </div>
  );
}
