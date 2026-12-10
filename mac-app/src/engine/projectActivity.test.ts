import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProjectConfig } from "../shared/effort.ts";
import { linearCredential } from "../node/linearCredential.ts";
import { githubHistory } from "./activityGithub.ts";
import { linearHistory } from "./activityLinear.ts";
import { activitySnapshot } from "./projectActivity.ts";

const start = "2026-11-13T00:00:00.000Z", end = "2026-12-10T16:00:00.000Z", signal = new AbortController().signal;
const lastPage = { hasNextPage: false, endCursor: null };
const connection = (nodes: unknown[], hasNextPage = false, endCursor = "next") => ({ nodes, pageInfo: { hasNextPage, endCursor } });
const pr = (number: number, mergedAt: string, files = [{ path: "README", changeType: "MODIFIED" }]) => ({
  number, title: "PR " + number, mergedAt, updatedAt: end, author: { login: "bot" }, url: "https://github.com/a/b/pull/" + number,
  mergeCommit: { oid: "sha" }, changedFiles: files.length, files: { nodes: files, pageInfo: lastPage },
});
const issue = (id: string, completedAt: string | null, type = "completed") => ({
  id, identifier: "EFT-" + id, title: "Issue", url: "https://linear.app/example/issue/EFT-" + id,
  completedAt, state: { type }, projectMilestone: { name: "Launch" },
});

test("default-branch merges include all authors, exact date boundaries, both renamed folders and subsequent file pages", async () => {
  const first = pr(1, start, [{ path: "new/a", changeType: "RENAMED" }]);
  first.changedFiles = 101;
  const result = await githubHistory("a/b", start, end, signal, async args => {
    if (args[0].endsWith("page=1")) return Array.from({length: 100}, (_, i) => i === 0 ?
      {filename:"new/a", previous_filename:"old/a",status:"renamed"} : {filename:"new/" + i,status:"added"});
    if (args[0].endsWith("page=2")) return [{filename:"third/a",status:"added"}];
    const document = args.find(arg => arg.startsWith("query="))!;
    if (document.includes("defaultBranchRef")) return { data: {repository:{defaultBranchRef:{name:"trunk"}}} };
    assert.ok(args.includes("branch=trunk"));
    assert.match(document, /states:MERGED, baseRefName:\$branch/);
    assert.doesNotMatch(document, /author:/);
    const page = args.includes("after=next") ? connection([first, pr(2, "2026-12-10T08:00:00-08:00")]) :
      connection([first, pr(3, "2026-11-12T23:59:59.999Z"), pr(4, "2026-12-10T16:00:00.001Z")], true);
    return { data: {repository:{pullRequests:page}} };
  });
  assert.equal(result.source.status, "ok");
  assert.deepEqual(result.rows.map(p => [p.n,p.folders,p.folders_complete,p.merged_at]), [
    [1,["new","old","third"],true,start],[2,["."],true,end],
  ]);
});

test("source failure, partial files, pagination cap and verified empty have distinct coverage", async () => {
  let pages = 0;
  const capped = await githubHistory("a/b", start, end, signal, async args => {
    if (args[0] !== "graphql") throw Error("file lookup failed");
    if (args.some(s => s.includes("defaultBranchRef"))) return { data: {repository:{defaultBranchRef:{name:"main"}}} };
    const row = pr(++pages, end, [{ path: "new/a", changeType: "RENAMED" }]);
    return { data:{repository:{pullRequests:connection([row], true, "page" + pages)}} };
  });
  assert.equal(pages, 4);
  assert.equal(capped.source.status, "partial");
  assert.match(capped.source.detail!, /scan limit/);
  assert.match(capped.source.detail!, /file lists/);
  assert.ok(capped.rows.every(p => !p.folders_complete));
  const empty = await githubHistory("a/b", start, end, signal, async () => ({data:{repository:{isEmpty:true}}}));
  assert.equal(empty.source.status, "ok");
  assert.deepEqual(empty.rows, []);
  const broken = await githubHistory("a/b", start, end, signal, async () => ({data:{repository:null}}));
  assert.equal(broken.source.status, "error");
});

test("mapped Linear completions require the actual completion time and preserve links, milestone and partial results", async () => {
  const mapping = { id: "project-one", name: "Mapped" };
  const result = await linearHistory(mapping, "key", start, end, signal, async (_token, query, variables) => {
    assert.equal(variables?.id, mapping.id);
    assert.deepEqual(variables?.filter.completedAt, {gte:start, lte:end});
    assert.match(query, /includeArchived:true/);
    if (variables?.after) throw Error("Linear query failed");
    return { project: { issues: connection([
      issue("1", start), issue("2", null), issue("3", end, "started"), issue("4", "2026-12-10T16:00:00.001Z"),
    ], true) }};
  });
  assert.equal(result.source.status, "partial");
  assert.deepEqual(result.rows.map(i => [i.id,i.completed_at,i.url,i.milestone]), [["1",start,"https://linear.app/example/issue/EFT-1","Launch"]]);
  const missing = await linearHistory(mapping, undefined, start, end, signal);
  assert.equal(missing.source.status, "disconnected");
});

test("a project snapshot coalesces all mapped sources, deduplicates issue UUIDs, expires and rolls at UTC midnight", async t => {
  t.mock.method(linearCredential, "read", async () => "key");
  const project: ProjectConfig = {key:"x",root:"/",host:"local",name:"X",burst:{},conflicts:[],
    folders:["a/b","A/B","c/d"].map(repo => ({path:"/",repo})),linear_projects:[{id:"one"},{id:"two"}]};
  let ghReads = 0, liReads = 0;
  const snap = (time: string) => activitySnapshot(project, Date.parse(time),
    (repo, s, e, signal) => {
      ghReads++;
      return githubHistory(repo, s, e, signal, async () => ({ data:{repository:{isEmpty:true}} }));
    },
    (p, token, s, e, signal) => {
      liReads++;
      return linearHistory(p, token, s, e, signal, async () => ({project:{issues:connection([issue("1", end)])}}));
    });
  const [a,b] = await Promise.all([snap(end),snap(end)]);
  assert.deepEqual(a,b);
  assert.deepEqual(a.github.map(s => s.id), ["a/b","c/d"]);
  assert.deepEqual(a.linear.map(s => s.id), ["one","two"]);
  assert.equal(a.issues.length, 1);
  assert.equal(a.start, start);
  assert.equal((await snap("2026-12-10T16:04:59Z")).end, end);
  assert.equal((await snap("2026-12-10T16:05:00Z")).end, "2026-12-10T16:05:00.000Z");
  await snap("2026-12-10T23:59:59Z");
  assert.equal((await snap("2026-12-11T00:00:00Z")).start, "2026-11-14T00:00:00.000Z");
  assert.deepEqual([ghReads,liReads], [8,8]);
});
