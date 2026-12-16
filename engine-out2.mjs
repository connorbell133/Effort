// Usage: node engine-out.mjs TREE > out.json — the tree's real engine on an effort whose orchestrator writes its checkout.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const tree = process.argv[2];
const root = realpathSync(mkdtempSync(join(tmpdir(), "proof-")));
const repo = join(root, "Effort"), checkout = join(root, "worktrees", "Effort-qa-s2-beta-v2-x");
Object.assign(process.env, { HOME: root, PATH: root + ":/usr/bin:/bin", REX_EFFORT_HOME: root, REX_EFFORT_STATE: root, REX_BLOCK: "" });
const git = (dir, ...a) => execFileSync("git", ["-C", dir, "-c", "user.name=F", "-c", "user.email=f@e.x", ...a], { stdio: "pipe" });
mkdirSync(repo, { recursive: true });
git(repo, "init", "-q"); git(repo, "commit", "--allow-empty", "-qm", "one");
git(repo, "worktree", "add", "-qb", "qa", checkout);
mkdirSync(join(root, "efforts"));
writeFileSync(join(root, "efforts/Demo.json"), JSON.stringify({ session: "session:selected", orchestrators: ["Orchestrator"],
  burst: { worktrees: join(root, "worktrees"), profiles: { default: { agent: "claude" } } } }));
const snap = { blocks: [{ block: { creator_name: "com.superlogical.terminal", block_id: "block:lead", label: "Orchestrator" },
  status: { records: [{ app: "claude" }] }, process: { foreground: { cwd: checkout } } }] };
writeFileSync(join(root, "rex"), `#!${process.execPath}
const a = process.argv.slice(2);
if (a[0] === "do" && a[2] === "session:selected") console.log(${JSON.stringify(JSON.stringify(snap))});
else if (a[0] === "do" && a[1] !== "-s") console.log("{}");
else process.exit(2);`, { mode: 0o700 });
const { burstCheck } = await import(tree + "/engine/node/src/engine/burstCheck.ts");
const { createBurst } = await import(tree + "/engine/node/src/engine/launch.ts");
const { loadConfig } = await import(tree + "/engine/node/src/engine/core.ts");
const a = { profile: "default", dir: checkout, approved: true, from_orchestrator: true, audience: "app" };
// The tree's own audience, when it has one: the app's request, as the desktop relay sends it.
const app = await import(tree + "/engine/node/src/engine/audience.ts").then(m => m.withAudience, () => (_who, work) => work());
const check = await app("app", () => burstCheck(loadConfig("Demo", { allowPath: false }), a));
const launched = await createBurst(loadConfig("Demo", { allowPath: false }), { ...a, prompt: "Fix the flaky test" },
  { requestId: "r1", cwd: root, actor: "app" }).then((r) => r, (e) => ({ phase: "failed", message: e.message }));
console.log(JSON.stringify({ checkout, check, launched }, null, 1));
