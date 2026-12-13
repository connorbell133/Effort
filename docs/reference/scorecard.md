# Weekly scorecard

The weekly product and release scorecard and publishing it to PostHog. [Reference index](README.md)

## Contents

- Weekly product and release scorecard
  - Publish a weekly scorecard to PostHog

## Weekly product and release scorecard

Run `rex-effort scorecard` to summarize this device’s local observations for the last completed UTC week. The command runs with Effort and Rex stopped. Use `--week YYYY-MM-DD` for a seven-day period starting on that date, `--release VERSION` for a specific release, and `--json` for the same aggregates in JSON. Use `--as-of` with a UTC timestamp to fix the observation cutoff. The report excludes records with unknown release metadata when a release is selected and gives the excluded count.

Launch timing comes from confirmed desktop submissions. The report distinguishes visible started blocks from visible queue feedback and labels unconfirmed, pending, and excluded presentations. Its recovery count includes unconfirmed desktop displays and their later confirmations. Ask and queue timings use retained Rex activity and local queue evidence. Pending queue age uses each entry’s last retained observation. The report includes a mean, median and p90 only when it has measured samples.

Burst work timing clips each burst to the selected week and observation cutoff. It pools per-burst working, waiting, observed, and unknown durations across local efforts. Coverage divides observed agent time by total retained agent time, and the report gives the number of bursts still open at the cutoff. The timing history has no release labels, so a filtered report shows this source as missing and reports how many bursts were excluded.

Verified completions and 24-hour PR conversion use local work evidence. Conversion counts matured PR-intended launches, gives the number with unknown outcomes, and reports distinct attributed PRs separately. A known rate always states the size of its denominator. Missing sources and zero known outcomes leave rates unavailable. Renderer incidents count retained desktop observations rather than inferring a rate from crash reports. Browser-only observations need an explicit input. Timing and work-outcome history carries unknown release labels today. A release-specific report excludes those rows and shows the number with unknown release. Older records may also lack start times or a verified outcome.

Command outcomes use settled CLI invocations and separate interactive, automation and unknown callers. The scorecard carries cohort sizes, pending or unknown results, and source coverage. Bounded local records can make a week partial. Sampled trace rows never contribute to product counts or rates. Output contains aggregates and safe command names, with no identifiers, paths, prompt text, messages or tokens.

To reproduce the labeled fixture from a checkout, run

```sh
bin/rex-effort scorecard --week 2026-12-07 --as-of 2026-12-14T00:00:00Z --release 0.3.0 --input tests/fixtures/weekly-scorecard.json --json
```

`--input FILE` or `--input -` reads only a supplied version 1 observation document. Its `observations` array takes durable rows with `evidence: "durable"`, a metric `kind`, a stable opaque `id`, epoch milliseconds `at` and `observedAt`, `origin` and a `release` or null. Metric fields follow the labeled fixture. `at` anchors the weekly cohort, and the latest observation for a subject available at the cutoff supplies its outcome. Use `evidence: "sampled-trace"` to identify any diagnostic rows in a mixed input. The report counts them as excluded.

### Publish a weekly scorecard to PostHog

Enable local usage consent and set `REX_EFFORT_POSTHOG_PROJECT_TOKEN` to the ingestion token for your PostHog project. Choose US Cloud, EU Cloud, or an explicitly configured loopback PostHog instance in the local consent file. Run `rex-effort scorecard --posthog`. Add `--json` to print the local report as JSON after acknowledgement. You can publish an earlier complete Monday-to-Sunday UTC week with `--week YYYY-MM-DD`. `--input` and `--release` remain local report options. [Consent and configuration](../effort-telemetry-privacy.md#change-consent-on-this-machine)

An acknowledged publication keeps the ordinary report output. Failed or unacknowledged publication exits 1 with a short error. Run `rex-effort scorecard` for the offline report. You can retry after a timeout even if PostHog received the first request.

Each publish sends one `effort_weekly_scorecard` event with the week, observation cutoff, aggregate counts, sample sizes, duration summaries, and coverage. Effort keeps a 32-byte owner-only `telemetry-publisher.key` in its state directory. The key derives an anonymous `distinct_id` scoped to the destination and week. Retries use the same ID for that week. Rotating the project token, changing the origin, or replacing the key creates a new publisher identity for the week. Effort keeps no publication spool or copy of the sent report. [PostHog Capture API](https://posthog.com/docs/api/capture)

For charts, select the latest snapshot for each `distinct_id` and `week_start` before aggregating. Retries and newer measurements can both appear as raw events. The example counts launch duration samples. Use the same latest-row filter for other scalar metrics. Compute rates from the aggregate numerators and denominators. Device medians, p90s and distinct PR counts cannot be combined into exact cross-device values. [PostHog SQL insights](https://posthog.com/docs/product-analytics/sql)

```sql
SELECT week_start, sum(launch_samples) AS measured_launches
FROM (
    SELECT
        toString(properties.week_start) AS week_start,
        toInt(properties.launch_samples) AS launch_samples,
        row_number() OVER (
            PARTITION BY distinct_id, toString(properties.week_start)
            ORDER BY toInt(properties.observed_through_ms) DESC, timestamp DESC, uuid DESC
        ) AS snapshot_rank
    FROM events
    WHERE event = 'effort_weekly_scorecard' AND toInt(properties.schema_version) = 1
)
WHERE snapshot_rank = 1
GROUP BY week_start
ORDER BY week_start
```
