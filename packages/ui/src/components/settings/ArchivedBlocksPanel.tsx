// Ported from t3code apps/web/src/components/settings/ArchivedThreadsPanel.tsx: archived threads → the blocks each
// effort closed (`rex-effort archived`), grouped by effort with its monogram. Unarchive and delete are dropped (a
// closed Rex block does not come back, and transcripts are never deleted), as are scopes and chunked mounting; a row
// opens the block's chat, read-only.
import { Link, useNavigate } from "@tanstack/react-router";
import { ArchiveIcon, MessageSquareIcon } from "lucide-react";

import type { ArchivedBlock, EffortSummary } from "../../shared/effort";
import { api, useEfforts, useLive } from "../../lib/api";
import { isEffort } from "../../lib/effortState.logic";
import { effortIconColor } from "../../projectIconColors";
import { ProjectMonogram } from "../ProjectMonogram";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

function EffortArchive({ effort, archived }: { effort: EffortSummary; archived: ArchivedBlock[] }) {
  const navigate = useNavigate();
  const open = (a: ArchivedBlock) =>
    void navigate({ to: "/$host/$effort/$block", params: { host: effort.host, effort: effort.name, block: a.id } });
  return (
    <SettingsSection
      title={`${effort.session}${effort.live ? "" : " (closed)"}`}
      icon={<ProjectMonogram text={effort.session.slice(0, 1).toUpperCase()} color={effortIconColor(effort.name)} className="size-4" />}
    >
      {archived.map((a) => (
        <SettingsRow
          key={a.id}
          className="rounded-none not-first:border-t not-first:border-border/50"
          title={a.name}
          description={
            <>
              {a.profile ?? a.role} · Closed {when(a.closed_at)}
              {a.task ? ` · ${a.task}` : ""}
              {a.report ? (
                // Opens in the block's read-only chat, in the panel's File tab.
                <Link
                  to="/$host/$effort/$block"
                  params={{ host: effort.host, effort: effort.name, block: a.id }}
                  search={{ file: a.report }}
                  className="block truncate font-mono text-info-foreground hover:underline"
                  title={a.report}
                >
                  {a.report}
                </Link>
              ) : null}
            </>
          }
          control={
            <>
              {a.prs.map((p) => (
                <a
                  key={p.url}
                  href={p.url}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                >
                  #{p.n} {p.state}
                </a>
              ))}
              <Button size="sm" variant="outline" onClick={() => open(a)}>
                <MessageSquareIcon />
                Open
              </Button>
            </>
          }
        />
      ))}
    </SettingsSection>
  );
}

export function ArchivedBlocksPanel() {
  const efforts = useEfforts();
  const list = (efforts ?? []).filter((e) => isEffort(e));
  // Every effort's archive in one load, so the page can say when there is none at all.
  const all = useLive<ArchivedBlock[][]>(
    efforts ? list.map((e) => e.name).join("\n") : null,
    () => Promise.all(list.map((e) => (api.archived ? api.archived(e.name).catch(() => []) : Promise.resolve([])))),
    { onFocus: true }, // only closing blocks changes an archive: not reloaded on every Rex event
  );
  const groups = all ? list.map((effort, i) => ({ effort, archived: all[i] ?? [] })).filter((g) => g.archived.length) : [];
  return (
    <SettingsPageContainer>
      {groups.length === 0 ? (
        <SettingsSection title="Archived">
          <SettingsRow
            title={
              <span className="inline-flex items-center gap-2">
                {all === null ? <Spinner size="sm" tone="muted" /> : <ArchiveIcon className="size-3.5 text-muted-foreground" />}
                {all === null ? "Loading archived blocks" : "No archived blocks"}
              </span>
            }
            description={
              all === null
                ? "Reading every effort's archive."
                : "Blocks an effort closes (retire, sweep, close effort) appear here, their chats still readable."
            }
          />
        </SettingsSection>
      ) : (
        groups.map((g) => <EffortArchive key={`${g.effort.host}:${g.effort.name}`} effort={g.effort} archived={g.archived} />)
      )}
    </SettingsPageContainer>
  );
}
