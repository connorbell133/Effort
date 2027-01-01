// The right panel's two tab sets. A burst or shell: Details, Changes, Report. An orchestrator: Details for its
// own block, then Checkouts, Work and Notes for the whole effort. Both take plain data, so the gallery and the
// live panel draw the same thing.
import { useState, type ReactNode } from "react";

import type { DiffFile } from "../../shared/effort";
import { filterFiles } from "../chat/ChangesSurface.logic";
import { Button } from "./Button";
import { Menu, MenuCheckItem, MenuItem, MenuPopup, MenuTrigger } from "./Floating";
import { SectionHead, ZoneLabel } from "./Labels";
import { Meter } from "./Meter";
import { Panel, PanelLoading, PanelMessage, PanelPane } from "./Panel";
import { fileView, parsePatch, type BurstDetails, type EffortDetails, type LaneView, type PanelWork, type VerdictState } from "./Panel.logic";
import { ChangesSummary, CheckoutLane, LaneAgent, NoteField, NoteRow, TaskBlock, VerdictBar } from "./PanelParts";
import { DetailList, DetailRow, DiffLine, FileRow, WorkRow } from "./PanelRows";
import { PixelSymbol } from "./PixelSymbol";
import { Prose } from "./Prose";
import { SearchField } from "./SearchField";
import { MoreButton } from "./TreeRow";

type Failure = { title: string; text?: string; onRetry?: () => void };
type Shell = { framed?: boolean; onCollapse?: () => void; onOpenLink: (url: string) => void; error?: Failure | null };

const failed = (error: Failure) => <PanelMessage title={error.title} text={error.text} action={error.onRetry ? { label: "Try again", onClick: error.onRetry } : undefined} />;

/** Only a pull request that waits on you gets a button. */
function WorkRows({ rows, onOpenLink }: { rows: PanelWork[]; onOpenLink: (url: string) => void }) {
  return rows.map(({ key, url, ...row }) => (
    <WorkRow key={key} {...row} action={url && row.tone === "needs" ? { label: "Open pull request", onClick: () => onOpenLink(url) } : undefined} />
  ));
}

export type PanelChanges = { files: DiffFile[]; compared: string };

function Changes({ files, compared }: PanelChanges) {
  const [filtering, setFiltering] = useState(false);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [wrap, setWrap] = useState(false);
  const shown = filterFiles(files, query, "");
  const allOpen = shown.length > 0 && shown.every((f) => open.has(f.path));
  const clear = () => {
    setQuery("");
    setFiltering(false);
  };
  const toggle = (path: string) => {
    const next = new Set(open);
    if (!next.delete(path)) next.add(path);
    setOpen(next);
  };
  const count = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;
  return (
    <>
      <ChangesSummary
        files={query ? `${shown.length} of ${count(files.length)}` : count(files.length)}
        added={shown.length ? files.reduce((n, f) => n + f.additions, 0) : undefined}
        removed={shown.length ? files.reduce((n, f) => n + f.deletions, 0) : undefined}
        compared={shown.length ? compared : undefined}
        filter={filtering}
        onFilter={() => (filtering ? clear() : setFiltering(true))}
        divider={!filtering}
        menu={
          shown.length ? (
            <Menu>
              <MenuTrigger render={<MoreButton label="More view options" />} />
              <MenuPopup width={200} align="end">
                <MenuItem label={allOpen ? "Collapse all files" : "Expand all files"} onClick={() => setOpen(allOpen ? new Set() : new Set(shown.map((f) => f.path)))} />
                <MenuCheckItem label="Wrap long lines" checked={wrap} onCheckedChange={setWrap} />
              </MenuPopup>
            </Menu>
          ) : null
        }
      />
      {filtering ? (
        <SearchField
          autoFocus
          className="mx-(--space-pad) mb-1.5 shrink-0"
          placeholder="Filter by file name or folder"
          aria-label="Filter files"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => event.key === "Escape" && clear()}
        />
      ) : null}
      {shown.length ? null : <PanelMessage title={`No changed file matches “${query}”`} text="The filter looks at file names and folders." action={{ label: "Clear filter", onClick: clear }} />}
      {shown.map((file) => {
        const { path, ...view } = fileView(file);
        const isOpen = open.has(path);
        return (
          <div key={path} className="flex shrink-0 flex-col">
            <FileRow {...view} open={isOpen} onToggle={() => toggle(path)} />
            {isOpen ? (
              file.patch ? (
                <div className="overflow-x-auto pt-1.5 pb-2.5">
                  {parsePatch(file.patch).map((row, i) => (
                    <DiffLine key={i} {...row} wrap={wrap} />
                  ))}
                  {file.truncated ? <p className="px-(--space-pad) pt-1.5 text-fact text-quiet">Too large to show in full. The counts include every change.</p> : null}
                </div>
              ) : (
                <p className="px-(--space-pad) py-1.5 text-fact text-quiet">{file.binary ? "A binary file." : "Too large to show."}</p>
              )
            ) : null}
          </div>
        );
      })}
    </>
  );
}

function BurstDetailsPane({ details, onOpenLink, onStop }: { details: BurstDetails; onOpenLink: (url: string) => void; onStop?: () => void }) {
  const [setup, setSetup] = useState(false);
  const { port } = details;
  return (
    <>
      <TaskBlock label={details.shell ? "Command" : "Task"} text={details.text} finish={details.finish} code={details.shell}>
        {details.shell && (port || onStop) ? (
          <div className="flex items-center gap-(--space-gap) pt-1.5">
            {port ? <Button onClick={() => onOpenLink(`http://localhost:${port}`)}>Open localhost:{port}</Button> : null}
            {onStop ? (
              <Button tone="text" onClick={onStop}>
                Stop
              </Button>
            ) : null}
          </div>
        ) : null}
      </TaskBlock>
      {details.work.length ? (
        <>
          <ZoneLabel label="Work" />
          <div className="pt-0.5">
            <WorkRows rows={details.work} onOpenLink={onOpenLink} />
          </div>
        </>
      ) : null}
      {details.context ? (
        <>
          <ZoneLabel label="Context" />
          <Meter className="my-1" label="Used" value={`${details.context.used}%`} fill={details.context.used} low={details.context.low} />
        </>
      ) : null}
      {details.subagents.length || details.finishedSubagents ? (
        <>
          <ZoneLabel label="Subagents" />
          <ul className="pt-1">
            {details.subagents.map((agent) => (
              <li key={agent.id} className="flex min-h-(--size-row) items-center gap-(--space-gap) px-(--space-pad) py-1">
                <PixelSymbol kind="burst" status="running" />
                <span className="min-w-0 truncate text-row leading-5 text-text">{agent.name}</span>
                {agent.model ? <span className="shrink-0 text-fact leading-5 text-quiet">{agent.model}</span> : null}
              </li>
            ))}
            {details.finishedSubagents ? <li className="py-1.5 pr-(--space-pad) pl-[calc(var(--space-pad)+1rem+var(--space-gap))] text-row leading-5 text-quiet">{details.finishedSubagents} finished</li> : null}
          </ul>
        </>
      ) : null}
      {details.setup.length ? (
        <>
          <ZoneLabel label="Setup" fold={{ open: setup, onToggle: () => setSetup(!setup) }} />
          {setup ? (
            <DetailList className="pt-1.5 pb-2">
              {details.setup.map((fact) => (
                <DetailRow key={fact.label} {...fact} />
              ))}
            </DetailList>
          ) : null}
        </>
      ) : null}
    </>
  );
}

/**
 * A burst's or a shell's panel. details: null while it loads. changes: the tab shows once a file changed.
 * report: the tab shows once the burst wrote one, and comes last, so Details and Changes never move.
 * verdict: the line under the report; leave onAccept or onReject out to hide its button. initialTab: where it
 * opens, Details unless something else is the reason it opened.
 */
export function BurstPanel({
  details,
  changes,
  report,
  verdict,
  onAccept,
  onReject,
  onStop,
  initialTab = "details",
  error,
  ...shell
}: Shell & {
  details: BurstDetails | null;
  changes?: PanelChanges | null;
  report?: string | null;
  verdict?: { state: VerdictState; reason: string } | null;
  onAccept?: () => void;
  onReject?: () => void;
  onStop?: () => void;
  initialTab?: string;
}) {
  const [tab, setTab] = useState(initialTab);
  const tabs = [
    { key: "details", label: "Details" },
    ...(changes?.files.length ? [{ key: "changes", label: "Changes", count: changes.files.length }] : []),
    ...(report ? [{ key: "report", label: "Report" }] : []),
  ];
  return (
    <Panel framed={shell.framed} onCollapse={shell.onCollapse} tabs={tabs} open={tabs.some((t) => t.key === tab) ? tab : "details"} onOpen={setTab}>
      <PanelPane tab="details">{error ? failed(error) : details ? <BurstDetailsPane details={details} onOpenLink={shell.onOpenLink} onStop={onStop} /> : <PanelLoading />}</PanelPane>
      {changes?.files.length ? (
        <PanelPane tab="changes">
          <Changes {...changes} />
        </PanelPane>
      ) : null}
      {report ? (
        <PanelPane tab="report" foot={verdict ? <VerdictBar {...verdict} onAccept={onAccept} onReject={onReject} /> : null}>
          <Prose text={report} className="px-(--space-pad) pt-2.5 pb-(--space-pad)" />
        </PanelPane>
      ) : null}
    </Panel>
  );
}

export type PanelNote = { key: string | number; time: string; text: string };

/**
 * An orchestrator's panel. details: its own block, null while it loads. The other tabs cover the whole effort.
 * notes: null while they load. onAddNote: leave out where notes cannot be added. handoff.actions: Copy, Rewrite.
 */
export function EffortPanel({
  details,
  checkouts,
  showFinished,
  onShowFinished,
  work,
  notes,
  onAddNote,
  handoff,
  initialTab = "details",
  error,
  ...shell
}: Shell & {
  details: EffortDetails | null;
  checkouts: { lanes: LaneView[]; finished: number; trouble: number };
  showFinished: boolean;
  onShowFinished: (show: boolean) => void;
  work: PanelWork[];
  notes: PanelNote[] | null;
  onAddNote?: (text: string) => Promise<void> | void;
  handoff?: { text: string; written: string; actions: { label: string; onClick: () => void }[] } | null;
  initialTab?: string;
}) {
  const [tab, setTab] = useState(initialTab);
  const tabs = ["Details", "Checkouts", "Work", "Notes"].map((label) => ({ key: label.toLowerCase(), label }));
  const open = checkouts.lanes.length - (showFinished ? checkouts.finished : 0);
  let body: ReactNode = <PanelLoading />;
  if (error) body = failed(error);
  else if (details)
    body = (
      <>
        <SectionHead title="Orchestrator" note={details.status} />
        {details.task ? <p className="px-(--space-pad) pt-0.5 pb-(--space-gap) text-menu leading-5 break-words text-body">{details.task}</p> : null}
        <DetailList>
          {details.rows.map((fact) => (
            <DetailRow key={fact.label} {...fact} />
          ))}
        </DetailList>
        {details.context ? <Meter label="Context" value={`${100 - details.context.used}% left`} fill={100 - details.context.used} low={details.context.low} /> : null}
      </>
    );
  return (
    <Panel framed={shell.framed} onCollapse={shell.onCollapse} tabs={tabs} open={tab} onOpen={setTab}>
      <PanelPane tab="details">{body}</PanelPane>
      <PanelPane tab="checkouts">
        {checkouts.lanes.length || checkouts.finished ? (
          <>
            <SectionHead
              title={`${open} ${open === 1 ? "checkout" : "checkouts"}`}
              note={checkouts.trouble ? `${checkouts.trouble} ${checkouts.trouble === 1 ? "needs" : "need"} a look` : undefined}
              action={checkouts.finished ? { label: showFinished ? "Hide finished" : `Show finished (${checkouts.finished})`, onClick: () => onShowFinished(!showFinished) } : undefined}
            />
            <ul>
              {checkouts.lanes.map(({ key, agents, ...lane }) => (
                <CheckoutLane key={key} {...lane}>
                  {agents.length ? agents.map((agent) => <LaneAgent key={agent.id} name={agent.name} status={agent.status} />) : null}
                </CheckoutLane>
              ))}
            </ul>
          </>
        ) : (
          <PanelMessage title="No checkouts yet" text="A checkout shows here once a block of this effort works in one." />
        )}
      </PanelPane>
      <PanelPane tab="work">
        {work.length ? <WorkRows rows={work} onOpenLink={shell.onOpenLink} /> : <PanelMessage title="No tickets or pull requests yet" text="They show here once a burst opens a pull request or the effort names a ticket." />}
      </PanelPane>
      <PanelPane tab="notes">
        {onAddNote ? <NoteField onAdd={onAddNote} /> : null}
        {notes ? (
          <ul>
            {notes.map(({ key, ...note }) => (
              <NoteRow key={key} {...note} />
            ))}
          </ul>
        ) : null}
        {handoff?.text ? (
          <>
            <SectionHead title="Handoff" note={handoff.written ? `Written ${handoff.written}` : undefined} action={handoff.actions} />
            <Prose small text={handoff.text} className="px-(--space-pad) py-0.5" />
          </>
        ) : null}
      </PanelPane>
    </Panel>
  );
}
