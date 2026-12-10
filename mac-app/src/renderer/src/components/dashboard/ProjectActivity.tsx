import { useMemo, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import type { ActivitySource, EffortSummary, ProjectActivity } from "../../../../shared/effort";
import { Button } from "../ui/button";
import { activityView, delivery, shortDay, type Delivery } from "./projectActivity.logic";

const muted = "text-xs leading-relaxed text-muted-foreground";
const section = "min-w-0 space-y-3 border-t border-border/70 pt-5";
const title = "text-base font-semibold tracking-tight";
const tones = ["bg-muted/60 text-muted-foreground", "bg-success/15", "bg-success/30", "bg-success/50", "bg-success/70"];
const tint = (n: number) => tones[n === 0 ? 0 : n === 1 ? 1 : n <= 3 ? 2 : n <= 6 ? 3 : 4];
const time = (at: string, zone: string) =>
  new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: zone,
    timeZoneName: "short",
  }).format(new Date(at));

function SourceLink({ url, children }: { url: string; children: React.ReactNode }) {
  return /^https?:\/\//i.test(url) ? (
    <a
      className="break-words underline decoration-border underline-offset-4 hover:decoration-current"
      href={url}
      target="_blank"
      rel="noreferrer"
    >
      {children}
    </a>
  ) : (
    <span>{children}</span>
  );
}

export function Outcome({ item, zone }: { item: Delivery; zone: string }) {
  return (
    <div className="min-w-0 space-y-1">
      <p className="break-words text-sm font-medium">
        <SourceLink url={item.url}>{item.title}</SourceLink>
      </p>
      <p className={muted}>
        {item.reference} · {item.detail} · {time(item.at, zone)}
      </p>
    </div>
  );
}

function coverage(sources: ActivitySource[]) {
  const available = sources.some((s) => s.status === "ok" || s.status === "partial");
  const complete = sources.length > 0 && sources.every((s) => s.status === "ok");
  return { available, complete };
}

function SourceStatus({
  name,
  sources,
  zone,
  settings,
}: {
  name: string;
  sources: ActivitySource[];
  zone: string;
  settings: () => void;
}) {
  return (
    <div className="min-w-0 space-y-1">
      <h3 className="text-sm font-medium">{name}</h3>
      {!sources.length && (
        <p className={muted}>
          {name === "GitHub" ? "No repository mapped." : "No Linear project mapped."}{" "}
          <button className="cursor-pointer underline underline-offset-2" onClick={settings}>
            Project settings
          </button>
        </p>
      )}
      {sources.map((s) => (
        <p key={s.id} className={muted}>
          <span className="font-medium text-foreground">
            {s.name}
            {s.branch && " · " + s.branch}
          </span>
          {" · " +
            { ok: "Checked", partial: "Partial coverage", disconnected: "Disconnected", error: "Check failed" }[
              s.status
            ]}
          {" · " + time(s.checked_at, zone)}
          {s.detail && <span className="block">{s.detail}</span>}
        </p>
      ))}
    </div>
  );
}

type Selection =
  { day: string; kind: "prs" | "issues" } | { day: string; kind: "folder"; repo: string; folder: string };

export function DeliveryActivity({
  data,
  members,
  openSettings,
}: {
  data: ProjectActivity;
  members: EffortSummary[];
  openSettings: () => void;
}) {
  const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const [zone, setZone] = useState("UTC");
  const [effort, setEffort] = useState("");
  const [allFolders, setAllFolders] = useState(false);
  const [week, setWeek] = useState(0);
  const [selection, select] = useState<Selection | null>(null);
  const view = useMemo(() => activityView(data, zone, effort || null), [data, zone, effort]);
  const topFolders = view.rows.filter((row) => !row.folder.includes("/")).slice(0, 6);
  const folderGroups = new Map<string, typeof view.rows>();
  for (const row of allFolders ? view.rows : topFolders) {
    const group = folderGroups.get(row.repo) ?? [];
    group.push(row);
    folderGroups.set(row.repo, group);
  }
  const git = coverage(data.github),
    linear = coverage(data.linear);
  const until = Math.max(1, view.days.length - week * 7);
  const days = view.days.slice(Math.max(0, until - 7), until);
  const cell = selection && days.includes(selection.day) ? selection : null;
  const picked =
    cell?.kind === "folder"
      ? view.rows
          .find((r) => r.repo === cell.repo && r.folder === cell.folder)
          ?.days.get(cell.day)
          ?.map(delivery)
      : cell && view.daily.get(cell.day)?.[cell.kind].map(delivery);
  const gitPartial = !git.complete || view.prs.some((p) => !p.folders_complete);
  const controlClass = "max-w-full rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground";
  const cellClass =
    "w-full min-w-0 rounded-sm py-1.5 text-center text-xs tabular-nums focus-visible:outline-2 focus-visible:outline-ring aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-foreground";
  const labelClass = "pr-3 text-left text-xs font-medium";
  const columns = days.map((day) => (
    <th
      key={day}
      scope="col"
      className="whitespace-nowrap px-1 pb-1 text-center text-[11px] font-normal text-muted-foreground"
      title={shortDay(day)}
    >
      <span className="hidden sm:inline">{shortDay(day)}</span>
      <span className="sm:hidden">{Number(day.slice(-2))}</span>
    </th>
  ));
  const pace = (kind: "prs" | "issues", label: string, source: ReturnType<typeof coverage>) => (
    <tr>
      <th scope="row" className={labelClass}>
        {label}
      </th>
      {days.map((day) => (
        <td key={day} className="p-0.5">
          <button
            disabled={!source.available}
            aria-label={
              shortDay(day) +
              ", " +
              label +
              ", " +
              (source.available ? view.daily.get(day)![kind].length + " observed" : "unavailable")
            }
            aria-pressed={cell?.kind === kind && cell.day === day}
            className={cellClass + " bg-muted/60 hover:bg-muted"}
            onClick={() => select({ kind, day })}
          >
            {source.available ? view.daily.get(day)![kind].length : "—"}
          </button>
        </td>
      ))}
    </tr>
  );
  const countLabel = (count: number, status: ReturnType<typeof coverage>) =>
    status.available ? String(count) + (status.complete ? "" : "+") : "—";
  return (
    <section className={section} aria-labelledby="project-delivery">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className={title} id="project-delivery">
            Delivery pace
          </h2>
          <p className={muted}>
            {time(data.start, zone)} – {time(data.end, zone)}
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <select
            aria-label="Activity scope"
            className={controlClass}
            value={effort}
            onChange={(e) => {
              setEffort(e.target.value);
              select(null);
            }}
          >
            <option value="">Whole project</option>
            {members.map((e) => (
              <option key={e.name} value={e.name}>
                {e.isProjectLead ? "Team lead" : e.session}
              </option>
            ))}
          </select>
          <select
            aria-label="Date grouping"
            className={controlClass}
            value={zone}
            onChange={(e) => {
              setZone(e.target.value);
              setWeek(0);
              select(null);
            }}
          >
            <option value="UTC">UTC</option>
            {localZone !== "UTC" && <option value={localZone}>{localZone.replaceAll("_", " ")}</option>}
          </select>
        </div>
      </div>
      <div className="flex flex-wrap gap-x-10 gap-y-3 py-1">
        <div>
          <span className="text-3xl font-semibold tracking-tight tabular-nums">{countLabel(view.prs.length, git)}</span>
          <p className={muted}>Merged PRs · default branches</p>
        </div>
        <div>
          <span className="text-3xl font-semibold tracking-tight tabular-nums">
            {countLabel(view.issues.length, linear)}
          </span>
          <p className={muted}>Completed Linear issues</p>
        </div>
      </div>
      {effort && <p className={muted}>Only records linked to this effort are included.</p>}
      {(!git.complete || !linear.complete) && (
        <div className="grid gap-3 rounded-lg bg-muted/35 px-3 py-2.5 sm:grid-cols-2">
          <SourceStatus name="GitHub" sources={data.github} zone={zone} settings={openSettings} />
          <SourceStatus name="Linear" sources={data.linear} zone={zone} settings={openSettings} />
        </div>
      )}
      {(git.available || linear.available) && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <h3 className="text-sm font-semibold">Daily activity</h3>
            <div className="flex items-center gap-2">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Earlier dates"
                disabled={until <= 7}
                onClick={() => {
                  setWeek(week + 1);
                  select(null);
                }}
              >
                <ChevronLeftIcon />
              </Button>
              <span className={muted}>
                {shortDay(days[0]!)} – {shortDay(days.at(-1)!)}
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Later dates"
                disabled={!week}
                onClick={() => {
                  setWeek(week - 1);
                  select(null);
                }}
              >
                <ChevronRightIcon />
              </Button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full table-fixed" style={{ minWidth: 285 }}>
              <caption className="sr-only">Daily delivery in {zone}</caption>
              <thead>
                <tr>
                  <th className="w-[28%]" />
                  {columns}
                </tr>
              </thead>
              <tbody>
                {pace("prs", "Merged PRs", git)}
                {pace("issues", "Completed issues", linear)}
              </tbody>
            </table>
          </div>
          {git.available && (
            <div className="space-y-2 pt-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold">Code touched</h3>
                <span className={muted}>Distinct PRs per folder, including subfolders</span>
              </div>
              {gitPartial && (
                <p className="text-xs text-warning-foreground">Folder coverage is partial. Cells show observed PRs.</p>
              )}
              {view.rows.length ? (
                <div className="max-h-80 overflow-auto">
                  <table className="w-full table-fixed" style={{ minWidth: 285 }}>
                    <caption className="sr-only">Folder activity in {zone}</caption>
                    <thead className="sticky top-0 z-10 bg-background">
                      <tr>
                        <th className={labelClass + " w-[28%]"}>Folder</th>
                        {columns}
                      </tr>
                    </thead>
                    {[...folderGroups].map(([repo, rows]) => (
                      <tbody key={repo}>
                        <tr>
                          <th
                            scope="rowgroup"
                            colSpan={days.length + 1}
                            className="pt-2 pb-1 text-left text-xs font-medium text-muted-foreground"
                          >
                            {repo}
                          </th>
                        </tr>
                        {rows.map((row) => (
                          <tr key={JSON.stringify([row.repo, row.folder])}>
                            <th scope="row" className={labelClass + " break-all py-1"}>
                              <span className="font-mono">{row.folder === "." ? "(root)" : row.folder}</span>
                            </th>
                            {days.map((day) => {
                              const n = row.days.get(day)?.length ?? 0;
                              return (
                                <td key={day} className="p-0.5">
                                  <button
                                    className={cellClass + " " + tint(n)}
                                    aria-label={
                                      row.repo + " " + row.folder + ", " + shortDay(day) + ", " + n + " observed PRs"
                                    }
                                    aria-pressed={
                                      cell?.kind === "folder" &&
                                      cell.repo === row.repo &&
                                      cell.folder === row.folder &&
                                      cell.day === day
                                    }
                                    onClick={() => select({ day, kind: "folder", repo: row.repo, folder: row.folder })}
                                  >
                                    {n}
                                  </button>
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    ))}
                  </table>
                </div>
              ) : (
                <p className={muted}>No touched folders observed in this period.</p>
              )}
              {view.rows.length > 0 && (
                <div
                  className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground"
                  aria-label="Distinct merged PR count scale"
                >
                  <span>PRs per cell</span>
                  {["0", "1", "2–3", "4–6", "7+"].map((label, i) => (
                    <span key={label} className={"rounded-sm px-1.5 py-0.5 text-foreground " + tones[i]}>
                      {label}
                    </span>
                  ))}
                </div>
              )}
              {view.rows.length > topFolders.length && (
                <Button size="xs" variant="ghost-muted" onClick={() => setAllFolders(!allFolders)}>
                  {allFolders ? "Show top folders" : "Show all " + view.rows.length + " folders"}
                </Button>
              )}
            </div>
          )}
          {cell && (
            <section
              aria-live="polite"
              aria-label="Selected activity"
              className="space-y-3 rounded-lg border border-border bg-muted/30 p-4"
            >
              <h3 className="text-sm font-semibold">
                {cell.kind === "folder"
                  ? cell.repo + " / " + cell.folder
                  : cell.kind === "prs"
                    ? "Merged PRs"
                    : "Completed issues"}{" "}
                · {shortDay(cell.day)} · {zone}
              </h3>
              {picked?.length ? (
                picked.map((item) => <Outcome key={item.url} item={item} zone={zone} />)
              ) : (
                <p className={muted}>No matching records observed.</p>
              )}
            </section>
          )}
        </>
      )}
      {git.complete && linear.complete && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer py-1">Sources and freshness</summary>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <SourceStatus name="GitHub" sources={data.github} zone={zone} settings={openSettings} />
            <SourceStatus name="Linear" sources={data.linear} zone={zone} settings={openSettings} />
          </div>
        </details>
      )}
    </section>
  );
}
