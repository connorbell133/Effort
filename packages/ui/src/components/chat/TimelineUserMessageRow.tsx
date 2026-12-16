// Ported from t3code apps/web/src/components/chat/TimelineUserMessageRow.tsx: media, context chips,
// guest/agent/automation attribution, steer markers, revert and prompt links are dropped. The bubble, its
// grouping corners and the hover actions (time, copy) stay. Attachments are the upload paths a sent message
// ends with: images as thumbnails (read through the bridge's `file`), other files as t3code's file card.
import { FileIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { basename, isImageName, splitUploads } from "../../shared/attachments";
import { api } from "../../lib/api";
import { useGT } from "../../lib/i18n";
import { cn } from "../../lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { TimelineRow } from "./MessagesTimeline.logic";
import { MessageCopyButton } from "./MessageCopyButton";
import { MessageAuthorHeading, formatTimestamp, formatTimestampTooltip } from "./TimelineRowParts";

const ACTIONS_REVEAL_CLASS_NAME =
  "items-center text-xs tabular-nums opacity-0 transition-opacity duration-200 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover:opacity-100";

// The thumbnails' data URLs, by path: a transcript reload re-renders every row.
const images = new Map<string, Promise<string>>();
function uploadedImage(path: string): Promise<string> {
  let p = images.get(path);
  if (!p) images.set(path, (p = api.file ? api.file(path) : Promise.reject(Error("This client cannot read uploads."))));
  return p;
}

function UploadedImage({ path }: { path: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    uploadedImage(path).then(
      (url) => live && setSrc(url),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [path]);
  if (failed) return <UploadedFile path={path} />;
  return (
    <div
      data-user-message-image=""
      className="h-32 w-32 overflow-hidden rounded-lg border border-border/80 bg-message sm:h-40 sm:w-40"
    >
      {src ? <img src={src} alt={basename(path)} title={path} className="h-full w-full object-cover" /> : null}
    </div>
  );
}

function UploadedFile({ path }: { path: string }) {
  const gt = useGT();
  const name = basename(path).replace(/^\d{8}-\d{6}-(\d+-)?/, ""); // saveUpload's time prefix
  const extension =
    /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toUpperCase() ??
    gt({ context: "file type badge when the name has no extension" })`File`;
  return (
    <div
      data-user-message-file=""
      title={path}
      className="flex w-64 max-w-full items-center gap-3 rounded-2xl bg-message py-2 ps-2 pe-3 text-message-foreground"
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-background/60">
        <FileIcon aria-hidden className="size-4 text-muted-foreground" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{name}</span>
        <span className="block text-xs text-muted-foreground">{extension}</span>
      </span>
    </div>
  );
}

/** status: a line under the bubble, always shown (a send not in the transcript yet). */
export function UserMessageRow({ row, status }: { row: Extract<TimelineRow, { kind: "message" }>; status?: ReactNode }) {
  const gt = useGT();
  const { message } = row;
  const { text, paths } = splitUploads(message.text);
  return (
    <div className="group @container flex flex-col items-end gap-1">
      {paths.length > 0 ? (
        <div className="flex max-w-[80%] flex-wrap items-start justify-end gap-2">
          {paths.map((p) => (isImageName(p) ? <UploadedImage key={p} path={p} /> : <UploadedFile key={p} path={p} />))}
        </div>
      ) : null}
      {text ? (
        <div
          className={cn(
            "relative min-w-0 max-w-[80%] rounded-2xl bg-message p-3 text-message-foreground",
            row.groupedWithPrevious && "rounded-tr-md",
            row.groupedWithNext && "rounded-br-md",
          )}
          data-user-message-bubble=""
        >
          <MessageAuthorHeading>{gt({ context: "author of the user's own message" })`You`}</MessageAuthorHeading>
          <div dir="auto">
            <ChatMarkdown text={text} className="text-message-foreground user-message-markdown" />
          </div>
        </div>
      ) : null}
      {status ? <div className="flex max-w-[80%] justify-end pe-1 text-xs">{status}</div> : null}
      <div className={cn("flex w-full max-w-[80%] justify-end pe-1", ACTIONS_REVEAL_CLASS_NAME)}>
        <div className="flex shrink-0 items-center justify-end gap-x-2 gap-y-0.5">
          {message.at ? (
            <SharedTooltipTrigger
              render={<p className="text-muted-foreground text-xs tabular-nums" />}
              label={formatTimestampTooltip(message.at)}
            >
              {formatTimestamp(message.at)}
            </SharedTooltipTrigger>
          ) : null}
          <div className="flex items-center gap-0.5">
            <MessageCopyButton text={message.text} variant="ghost" />
          </div>
        </div>
      </div>
    </div>
  );
}
