import type { PrChecksResult, PrOpenResult, ProofPostResult } from "./finishOperations.ts";
import { fill } from "./template.ts";

export function formatPrOpen(result: PrOpenResult, texts: Record<string, string>): string {
  if (!("branch" in result)) throw Error(result.message);
  const after = result.uncommitted ? "\n" + fill(texts.pr_uncommitted, { n: result.uncommitted }) : "";
  return fill(result.status === "created" ? texts.pr_opened : texts.pr_updated, { branch: result.branch, ...result.pr }) + after;
}

export function formatPrChecks(result: PrChecksResult, json: boolean, texts: Record<string, string>): { text: string; left: number } {
  if (result.status !== "checked") throw Error(result.message);
  const { pr, checks, finish, merge_gates, left, availability, name, dir } = result;
  if (json) {
    const legacyPr = pr && { n: pr.n, url: pr.url, state: pr.state, ci: pr.ci, head: pr.head, proof: pr.proof, proof_ok: pr.proof_ok };
    return { text: JSON.stringify({ pr: legacyPr, checks, finish, merge_gates, left }), left: left.length };
  }
  const out: string[] = [
    pr ? `#${pr.n} ${pr.state.toLowerCase()}${pr.draft ? " draft" : ""}, checks ${pr.ci.toLowerCase() || "none"}: ${pr.url}`
    : availability === "local_only" ? fill(texts.no_remote, { name, dir })
    : availability === "missing" ? texts.no_pr : fill(texts.no_branch, { name }),
  ];
  for (const r of checks) {
    out.push(`  ${r.bucket.padEnd(8)} ${r.workflow ? r.workflow + " / " : ""}${r.name}${r.link ? "  " + r.link : ""}`);
    if (r.log) out.push(...r.log.split("\n").map((line) => "      " + line));
  }
  for (const f of finish) out.push(`${f.ok ? "✓" : "✗"} ${f.name}${f.left ? ": " + f.left : ""}`);
  for (const g of merge_gates) out.push(`${g.ok ? "✓" : "✗"} ${g.name} (merge gate)${g.output ? ": " + g.output : ""}`);
  out.push(left.length ? fill(texts.left_summary, { left: left.join("; ") }) : texts.nothing_left);
  return { text: out.join("\n"), left: left.length };
}

export function formatProofPost(result: ProofPostResult, texts: Record<string, string>): string {
  if (!("head" in result)) throw Error(result.message);
  return fill(texts.proof_posted, { ...result.pr, head: result.head.slice(0, 7) });
}

