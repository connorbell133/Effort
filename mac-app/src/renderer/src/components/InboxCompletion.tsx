import { Link, useNavigate } from "@tanstack/react-router";
import { ArchiveIcon, ArchiveRestoreIcon, FileTextIcon, MailIcon, MailOpenIcon } from "lucide-react";
import type { EffortHome, InboxItem } from "../../../../../engine/node/src/shared/effort";
import { markVisited, notificationArchived, notificationRead, setNotificationArchived, setNotificationRead, useSeenVersion } from "~/lib/blockSeen";
import { notificationKey } from "~/lib/blockSeen.logic";
import { FileLinksContext, FilePathText, useFileLinks, useKnownFiles } from "~/lib/fileLinks";
import { ThreadDetailsControl } from "./chat/ThreadDetailsControl";
import { ThreadDetailsMeta } from "./chat/ThreadDetailsSection";
import { Button } from "./ui/button";
import { cn } from "~/lib/utils";
import { WorkReviewActions } from "./WorkReviewActions";

export function InboxNotificationActions({ home, item }: { home: EffortHome; item: InboxItem }) {
  const read = notificationRead(home, item);
  const archived = notificationArchived(home, item);
  const key = notificationKey(home, item);
  const canRead = item.kind === "done" ? item.block !== null : key !== null;
  const label = read ? "Mark unread" : "Mark read";
  const archiveLabel = archived ? "Restore" : "Archive";
  return (
    <div className="flex flex-wrap items-center gap-1.5 ps-9 pe-2.5 pt-1.5">
      <Button size="xs" variant="outline" disabled={!canRead} aria-label={`${label}: ${item.title}`} onClick={() => setNotificationRead(home, item, !read)}>
        {read ? <MailIcon /> : <MailOpenIcon />}
        {label}
      </Button>
      <Button size="xs" variant="ghost" disabled={key === null} aria-label={`${archiveLabel}: ${item.title}`} onClick={() => setNotificationArchived(home, item, !archived)}>
        {archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
        {archiveLabel}
      </Button>
      {key === null ? <span className="text-xs text-muted-foreground">Archive unavailable</span> : null}
    </div>
  );
}

/** Completion success is independent of whether the human has read the report. */
export function InboxCompletion({ home, item }: { home: EffortHome; item: InboxItem }) {
  const navigate = useNavigate();
  const fileLinks = useFileLinks();
  useSeenVersion();
  const id = item.block;
  const block = home.blocks.find((candidate) => candidate.id === id);
  const known = useKnownFiles(home.name, id, [item.text]);
  const file = known.values().next().value;
  const read = notificationRead(home, item);
  const params = { host: home.host, effort: home.name, block: id ?? "" };
  const openFile = (path: string) => {
    if (!id) return;
    markVisited({ id, generation: item.generation });
    if (fileLinks) fileLinks.open(path, id);
    else void navigate({ to: "/$host/$effort/$block", params, search: { file: path } });
  };

  return (
    <div className="pb-1.5">
      <div className="flex min-w-0 items-start gap-2.5 px-2.5 pt-1.5">
        <FileTextIcon className="mt-px size-3.5 shrink-0 text-muted-foreground" />
        <span className={cn("min-w-0 flex-1 text-[13px] leading-4.5", read ? "text-muted-foreground" : "font-medium text-foreground/80")}>
          {item.title}
        </span>
      </div>
      <ThreadDetailsMeta className="flex-wrap">
        <span>{read ? "Read" : "Unread"}</span>
        {id ? (
          <ThreadDetailsControl
            part="meta"
            onClick={(event) => {
              if (file) {
                event.preventDefault();
                openFile(file);
              } else markVisited({ id, generation: item.generation });
            }}
            render={<Link to="/$host/$effort/$block" params={params} search={file ? { file } : {}} />}
          >
            {file ? "View report" : "Open conversation"}
          </ThreadDetailsControl>
        ) : null}
      </ThreadDetailsMeta>
      <ThreadDetailsMeta className="items-start">
        <span className="line-clamp-3 min-w-0 flex-1 whitespace-normal">
          <FileLinksContext.Provider value={{ open: openFile }}>
            <FilePathText effort={home.name} blockId={id} text={item.text} />
          </FileLinksContext.Provider>
        </span>
      </ThreadDetailsMeta>
      <InboxNotificationActions home={home} item={item} />
      {block ? <WorkReviewActions key={JSON.stringify([block.work_round, item.at])} effort={home.name} block={block} reportAt={item.at} /> : null}
    </div>
  );
}
