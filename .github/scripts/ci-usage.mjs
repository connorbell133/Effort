// Use one read-only request from the existing runtime job. No separate scheduled runner.
export const dailyRunWarning = 200;

export async function recentRunCount({ api, repository, token, now = Date.now(), request = fetch }) {
  const url = new URL(`repos/${repository}/actions/runs`, api.endsWith("/") ? api : api + "/");
  url.searchParams.set("created", ">=" + new Date(now - 24 * 60 * 60 * 1000).toISOString());
  url.searchParams.set("per_page", "1");
  const response = await request(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
  const count = (await response.json()).total_count;
  if (!Number.isSafeInteger(count) || count < 0) throw new Error("Run count unavailable");
  return count;
}

export function usageNotice(count) {
  const prefix = count >= dailyRunWarning ? "::warning::" : "";
  return `${prefix}GitHub Actions: ${count} workflow runs created in the last 24 hours (review threshold ${dailyRunWarning}).`;
}

if (import.meta.main) {
  try {
    const count = await recentRunCount({
      api: process.env.GITHUB_API_URL,
      repository: process.env.GITHUB_REPOSITORY,
      token: process.env.GH_TOKEN,
    });
    console.log(usageNotice(count));
  } catch {
    // Account billing and runner availability are independent of this advisory signal.
    // An API outage must never bypass or block the required runtime checks.
    console.log("::notice::GitHub Actions volume check unavailable; runtime verification continues.");
  }
}
