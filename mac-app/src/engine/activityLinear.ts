import type { ActivityIssue, ActivitySource } from "../shared/effort.ts";
import { linear } from "./tickets.ts";

const query = `query($id:String!, $after:String, $filter:IssueFilter!) {
  project(id:$id){issues(first:100,after:$after,includeArchived:true,filter:$filter){
    nodes{id identifier title url completedAt state{type} projectMilestone{name}}
    pageInfo{hasNextPage endCursor}
  }}
}`;

export async function linearHistory(mapping: {id: string; name?: string}, token: string | undefined, start: string, end: string,
  signal: AbortSignal, api = linear) {
  const source: ActivitySource = { id: mapping.id, name: mapping.name || mapping.id, status: "ok", checked_at: end };
  const rows: ActivityIssue[] = [];
  if (!token) {
    source.status = "disconnected";
    source.detail = "Linear credential is unavailable.";
    return { source, rows };
  }
  try {
    let after: string | null = null;
    const seen = new Set<string>();
    for (let page = 0; page < 4; page++) {
      const data = await api(token, query, { id: mapping.id, after, filter: {
        state: { type: { eq: "completed" } }, completedAt: { gte: start, lte: end },
      } }, signal);
      const list = data.project?.issues;
      if (!Array.isArray(list?.nodes) || typeof list.pageInfo?.hasNextPage !== "boolean") throw Error("Linear project data is unavailable.");
      for (const issue of list.nodes) {
        if (issue?.state?.type !== "completed" || !issue.completedAt) continue;
        const date = Date.parse(issue.completedAt);
        if (!Number.isFinite(date) || !issue.id || !issue.url || !issue.identifier) throw Error("Linear returned an incomplete issue.");
        if (date < Date.parse(start) || date > Date.parse(end)) continue;
        rows.push({ id: issue.id, identifier: issue.identifier, project: mapping.id, title: issue.title, url: issue.url,
          completed_at: new Date(date).toISOString(), milestone: issue.projectMilestone?.name ?? null, efforts: [] });
      }
      if (!list.pageInfo.hasNextPage) break;
      after = list.pageInfo.endCursor;
      if (!after || seen.has(after)) throw Error("Linear returned an incomplete pagination cursor.");
      seen.add(after);
      if (page === 3) { source.status = "partial"; source.detail = "Reached the 400-issue scan limit."; }
    }
  } catch (e) {
    source.status = rows.length ? "partial" : /HTTP 401/.test(String(e)) ? "disconnected" : "error";
    source.detail = signal.aborted ? "Linear request timed out." : (e as Error).message;
  }
  return { source, rows };
}
