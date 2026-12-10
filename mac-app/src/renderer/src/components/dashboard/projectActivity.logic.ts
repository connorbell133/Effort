import type { ActivityIssue, ActivityPR, ProjectActivity } from "../../../../shared/effort.ts";

export const shortDay = (day: string) =>
  new Intl.DateTimeFormat(undefined, {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  }).format(new Date(day + "T00:00:00Z"));

export type FolderRow = { repo: string; folder: string; count: number; days: Map<string, ActivityPR[]> };
export type Delivery = { title: string; url: string; at: string; reference: string; detail: string; efforts: string[] };

export function delivery(item: ActivityPR | ActivityIssue): Delivery {
  if ("merged_at" in item)
    return {
      title: item.title,
      url: item.url,
      at: item.merged_at,
      reference: item.repo + "#" + item.n,
      detail: ["Merged", item.author && "@" + item.author, item.sha?.slice(0, 8)].filter(Boolean).join(" · "),
      efforts: item.efforts,
    };
  return {
    title: item.title,
    url: item.url,
    at: item.completed_at,
    reference: item.identifier,
    detail: ["Completed", item.milestone].filter(Boolean).join(" · "),
    efforts: item.efforts,
  };
}

export function activityView(data: ProjectActivity, zone: string, effort: string | null) {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
  const dayOf = (iso: string) => fmt.format(new Date(iso));
  const start = Date.parse(data.start),
    end = Date.parse(data.end);
  const belongs = (at: string, efforts: string[]) =>
    Date.parse(at) >= start && Date.parse(at) <= end && (effort === null || efforts.includes(effort));
  const prs = [...new Map(data.prs.filter((p) => belongs(p.merged_at, p.efforts)).map((p) => [p.url, p])).values()];
  const issues = [
    ...new Map(data.issues.filter((i) => belongs(i.completed_at, i.efforts)).map((i) => [i.id, i])).values(),
  ];
  const days: string[] = [];
  // Iterate calendar labels. A local day at a DST boundary can have 23 or 25 hours.
  const first = Date.parse(dayOf(data.start) + "T00:00:00Z"),
    last = Date.parse(dayOf(data.end) + "T00:00:00Z");
  for (let time = first; time <= last; time += 86_400_000) days.push(new Date(time).toISOString().slice(0, 10));
  const daily = new Map(days.map((day) => [day, { prs: [] as ActivityPR[], issues: [] as ActivityIssue[] }]));
  const rows = new Map<string, FolderRow>();
  for (const pr of prs) {
    const day = dayOf(pr.merged_at);
    daily.get(day)?.prs.push(pr);
    // A PR contributes once to each ancestor even when several changed paths share it.
    const folders = new Set<string>();
    for (const path of pr.folders) {
      let folder = path;
      while (!folders.has(folder)) {
        folders.add(folder);
        const separator = folder.lastIndexOf("/");
        if (separator < 0) break;
        folder = folder.slice(0, separator);
      }
    }
    for (const folder of folders) {
      const key = JSON.stringify([pr.repo, folder]);
      const row = rows.get(key) ?? { repo: pr.repo, folder, count: 0, days: new Map<string, ActivityPR[]>() };
      const items = row.days.get(day) ?? [];
      items.push(pr);
      row.count++;
      row.days.set(day, items);
      rows.set(key, row);
    }
  }
  for (const issue of issues) daily.get(dayOf(issue.completed_at))?.issues.push(issue);
  const outcomes = [...prs.map(delivery), ...issues.map(delivery)].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return {
    days,
    daily,
    prs,
    issues,
    outcomes,
    rows: [...rows.values()].sort(
      (a, b) => b.count - a.count || a.repo.localeCompare(b.repo) || a.folder.localeCompare(b.folder),
    ),
  };
}
