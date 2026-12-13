// The right panel's File tab: a file a chat links to, read through the bridge's readFile. Markdown renders with the
// chat's renderer, HTML opens in an isolated artifact preview, and both flip to source. Any other text
// file is highlighted source. The subheader and its states are t3code's file surface chrome (fileSurfaceChrome.tsx,
// DiffFilePathCopyButton.tsx); the explorer, breadcrumbs, editing, find and every non-text preview are dropped.
import { CheckIcon, CodeIcon, CopyIcon, EyeIcon } from "lucide-react";
import { useState } from "react";

import { baseName, dirOf, fenced, isMarkdownPath, languageOf } from "../../../../../../engine/node/src/shared/fileLinks";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { api, useLiveState } from "~/lib/api";
import { HtmlArtifact } from "./HtmlArtifact";
import { RunCommandContext } from "./runCommand";
import { FileLinksContext } from "~/lib/fileLinks";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { MiddleTruncate } from "../ui/middle-truncate";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";

const SUBHEADER_CLASS = "flex h-10 min-h-10 shrink-0 items-center gap-2 border-b border-border/60 bg-background px-3";

function CopyPathButton({ path }: { path: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({ timeout: 1000 });
  return (
    <SharedTooltipTrigger
      render={<Button size="icon-micro" variant="ghost-muted" aria-label="Copy file path" onClick={() => copyToClipboard(path)} />}
      label={isCopied ? "Copied" : "Copy path"}
    >
      {isCopied ? <CheckIcon className="size-3 text-success" /> : <CopyIcon className="size-3" />}
    </SharedTooltipTrigger>
  );
}

export function FileViewer({ effort, blockId, path, onOpen }: { effort: string; blockId: string; path: string; onOpen: (path: string) => void }) {
  const file = useLiveState(api.readFile ? `${effort}\n${blockId}\n${path}` : null, () => api.readFile!(effort, blockId, path), {
    onFocus: true,
  });
  const [source, setSource] = useState(false);
  const real = file.value?.path ?? path;
  const markdown = isMarkdownPath(real);
  const html = /\.html?$/i.test(real) && !file.value?.truncated;
  const text = file.value?.kind === "text" ? file.value.text : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-file-viewer>
      <div className={SUBHEADER_CLASS} data-surface-subheader>
        <div className="flex min-w-0 flex-1 items-baseline gap-2 text-xs">
          <span className="shrink-0 font-medium text-foreground">{baseName(real)}</span>
          <MiddleTruncate value={dirOf(real)} className="min-w-0 font-mono text-2xs text-muted-foreground" showTitle />
        </div>
        <CopyPathButton path={real} />
        {markdown || html ? (
          <ToggleGroup aria-label="View" value={[source ? "source" : "rendered"]} onValueChange={(v) => v[0] && setSource(v[0] === "source")}>
            <ToggleGroupItem value="rendered" aria-label="Rendered">
              <EyeIcon className="size-3.5" />
            </ToggleGroupItem>
            <ToggleGroupItem value="source" aria-label="Source">
              <CodeIcon className="size-3.5" />
            </ToggleGroupItem>
          </ToggleGroup>
        ) : null}
      </div>
      {file.value?.truncated ? (
        <div role="status" className="shrink-0 border-b border-warning/20 bg-warning/8 px-3 py-1.5 text-2xs text-warning-foreground">
          Longer than 1 MiB: showing its start.
        </div>
      ) : null}
      {file.error && !file.value ? (
        <div role="alert" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-xs leading-relaxed">
          <p className="text-destructive">{file.error.replace(/^Error invoking remote method '[^']+': (Error: )?/, "")}</p>
          <Button size="xs" variant="outline" onClick={file.retry}>
            Try again
          </Button>
        </div>
      ) : text === null ? (
        <div role="status" aria-label="Loading file" className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground">
          {file.value ? <p className="text-xs">Not a text file.</p> : <Spinner className="size-5" />}
        </div>
      ) : html && !source ? (
        <HtmlArtifact html={text} title={baseName(real)} className="min-h-0 w-full flex-1 border-0 bg-white" />
      ) : (
        <ScrollArea scrollFade className="min-h-0 flex-1">
          {/* A script's source is for reading here: no ▶ that would run it. */}
          <RunCommandContext.Provider value={null}>
            {markdown && !source ? (
              <FileLinksContext.Provider
                value={{
                  dir: dirOf(real),
                  open: onOpen,
                  image: async (p) => {
                    const img = await api.readFile!(effort, blockId, p);
                    if (img.kind !== "image") throw new Error(`${p}: not an image`);
                    return img.text;
                  },
                }}
              >
                <ChatMarkdown text={text} className="px-4 py-3" />
              </FileLinksContext.Provider>
            ) : (
              // Implementation note: Shiki highlights the whole file at once; a 1 MiB file takes a moment.
              <FileLinksContext.Provider value={null}>
                <ChatMarkdown sourceOnly text={fenced(text, languageOf(real))} className="px-3 py-1" />
              </FileLinksContext.Provider>
            )}
          </RunCommandContext.Provider>
        </ScrollArea>
      )}
    </div>
  );
}
