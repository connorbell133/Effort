import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkoutOf, ticketIds } from "./gitinfo.ts";

test("relative worktree gitfiles resolve nested folders to the shared repository", () => {
  const root = mkdtempSync(join(tmpdir(), "effort-git-"));
  try {
    mkdirSync(join(root, "main/.git/worktrees/topic"), { recursive: true });
    mkdirSync(join(root, "topic/nested"), { recursive: true });
    writeFileSync(join(root, "topic/.git"), "gitdir: ../main/.git/worktrees/topic");
    writeFileSync(join(root, "main/.git/worktrees/topic/commondir"), "../..");
    const [tree, common] = checkoutOf(join(root, "topic/nested"));
    assert.ok(tree?.endsWith("/topic"));
    assert.ok(common?.endsWith("/main/.git"));
    assert.deepEqual(ticketIds("[A-Z]+-[0-9]+", "BURST-31 DEV-42"), ["DEV-42"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("paged GitHub results include body-owned tickets, proofs and stale shared caches after an outage", async t => {
  const { fetchPrs } = await import("./gitinfo.ts");
  const { chmodSync, readFileSync, readdirSync } = await import("node:fs");
  const temp = mkdtempSync(join(tmpdir(), "effort-gh-")),
    cacheDir = join(temp, "cache"),
    fake = join(temp, "gh");
  const oldPath = process.env.PATH;
  const { default: processModule } = await import("node:process");
  try {
    writeFileSync(
      fake,
      `#!${processModule.execPath}
const {existsSync,appendFileSync}=require('node:fs')
const dir=__dirname
if (existsSync(dir+'/down')) process.exit(1)
const args=process.argv.slice(2),query=args.find(a=>a.startsWith('query='))
appendFileSync(dir+'/calls',args.join(' ')+'\\n')
const url='https://github.com/owner/r/pull/1', title='fix', headRefName='topic'
const node={id:'P1',number:1,url,title,headRefName,state:'OPEN',isDraft:false,closedAt:null,updatedAt:'2026-12-09T01:00:00Z',headRefOid:'a'.repeat(40),repository:{nameWithOwner:'owner/r'}}
if (query.includes('query($b:')) {
 console.log(JSON.stringify({data:{b:args.includes('b[]=P1')?[{url,body:'DEV-77'}]:[],c:args.includes('c[]=P1')?[{url,comments:{nodes:[{body:'Head '+'a'.repeat(40)+'\\nattachment!',url:url+'#c'}]}}]:[]}}))
} else {
 const open=query.includes('reviewDecision')
 const item=open?{...node,reviewDecision:'APPROVED',commits:{nodes:[{commit:{statusCheckRollup:{state:'SUCCESS'}}}]}}:node
 if (open && existsSync(dir+'/updated')) {
  if (query.includes('headRefOid')) item.headRefOid='b'.repeat(40)
  if (query.includes('updatedAt')) item.updatedAt='2026-12-09T02:00:00Z'
 }
 const closed={...node,id:'P2',number:2,url:url.replace(/1$/,'2'),title:'DEV-77 closed',state:'CLOSED'}
 console.log(JSON.stringify([{data:{search:{nodes:[]}}},{data:{search:{nodes:open?[item]:[item,closed]}}}]))
}`,
    );
    chmodSync(fake, 0o755);
    process.env.PATH = temp + ":" + oldPath;
    const cache: { dir: string; ttl: number; stale?: string; at?: number } = { dir: cacheDir, ttl: 60 };
    const memo = {};
    const lookup = () =>
      fetchPrs(new Set(["owner/r"]), "[A-Z]+-[0-9]+", 7, "attachment!", new Set(), cache, new Set(["DEV-77"]), memo);
    const [pr, closed] = await lookup();
    assert.deepEqual(pr.tickets, ["DEV-77"]);
    assert.equal(pr.ci, "SUCCESS");
    assert.equal(pr.updated, "2026-12-09T01:00:00Z");
    assert.equal(pr.review, "APPROVED");
    assert.equal(pr.rec.sha, "a".repeat(40));
    const calls = readFileSync(join(temp, "calls"), "utf8");
    await lookup();
    assert.equal(readFileSync(join(temp, "calls"), "utf8"), calls);
    writeFileSync(join(temp, "down"), "");
    const at = Math.floor(Date.now() / 1000) - 3600;
    for (const f of readdirSync(cacheDir)) {
      const path = join(cacheDir, f);
      writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), at }));
    }
    assert.deepEqual(await lookup(), [{ ...pr, observedAt: at }, closed]);
    assert.equal(cache.at, at);
    assert.match(cache.stale!, /PRs from 60m ago/);
    rmSync(join(temp, "down"));
    writeFileSync(join(temp, "updated"), "");
    cache.ttl = 0;
    const later = Date.now() + 10_000;
    t.mock.method(Date, "now", () => later);
    const [updated, memoizedClosed] = await lookup();
    assert.deepEqual([updated.head, updated.updated], ["b".repeat(40), "2026-12-09T02:00:00Z"]);
    assert.equal(updated.observedAt, later / 1000);
    assert.equal(memoizedClosed.observedAt, closed.observedAt);
    assert.equal(readFileSync(join(temp, "calls"), "utf8").match(/repository\{nameWithOwner\}/g)?.length, 1);
  } finally {
    process.env.PATH = oldPath;
    rmSync(temp, { recursive: true, force: true });
  }
});

test("the nearest workspace owns the writer and secondary jj workspaces share a project", async (t) => {
  const { realpathSync } = await import("node:fs");
  const { repoOf, branch, worktrees } = await import("./gitinfo.ts");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "effort-jj-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const main = join(root, "main"), second = join(root, "second");
  for (const path of [".git", "main/.jj/repo", "second/.jj", "second/src", "second/sub/.git"])
    mkdirSync(join(root, path), { recursive: true });
  writeFileSync(join(second, ".jj/repo"), "../../main/.jj/repo");
  assert.deepEqual(checkoutOf(join(second, "src")), [second, null]);
  assert.deepEqual(repoOf(second), [main, null]);
  assert.deepEqual(checkoutOf(join(second, "sub")), [join(second, "sub"), join(second, "sub/.git")]);
  assert.equal(branch(second), "");
  assert.equal(Object.keys(worktrees(second)).length, 0);
  const mixed = join(root, "colocated-secondary");
  mkdirSync(join(mixed, ".jj"), { recursive: true });
  mkdirSync(join(main, ".jj/repo/store/git/worktrees/secondary"), { recursive: true });
  writeFileSync(join(mixed, ".git"), "gitdir: ../main/.jj/repo/store/git/worktrees/secondary");
  writeFileSync(join(main, ".jj/repo/store/git/worktrees/secondary/commondir"), "../..");
  assert.deepEqual(repoOf(mixed), [main, null]);
  assert.equal(checkoutOf(mixed)[0], mixed);
  mkdirSync(join(root, "external/.git/worktrees/secondary"), { recursive: true });
  writeFileSync(join(root, "external/.git/worktrees/secondary/commondir"), "../..");
  writeFileSync(join(mixed, ".git"), "gitdir: ../external/.git/worktrees/secondary");
  writeFileSync(join(mixed, ".jj/repo"), "../../main/.jj/repo");
  assert.deepEqual(repoOf(mixed), [main, null]);
  assert.deepEqual(checkoutOf(mixed), [mixed, join(root, "external/.git")]);
  writeFileSync(join(second, ".jj/repo"), "../../.git");
  assert.deepEqual(repoOf(second), [second, null]);
});
