# Effort telemetry and privacy

Effort keeps telemetry on the machine by default. The optional `REX_EFFORT_TRACE_FILE` JSONL sink records local OpenTelemetry spans. Remote diagnostics and remote usage require separate local permission.

## Change consent on this machine

Open `~/.rex-effort/telemetry-consent.json` in a local text editor. Use the equivalent file under `REX_EFFORT_HOME` if it is set. The file must belong to the current account and must disallow writes by other accounts. Choose which data to send by setting its value to `true`.

```json
{
  "diagnostics": false,
  "usage": false,
  "region": "us"
}
```

Use `"eu"` for a PostHog EU Cloud project. The default is US Cloud. Supply the project's `phc_` token to the sending process through `REX_EFFORT_POSTHOG_PROJECT_TOKEN`. Configure it on the machine that runs the process and restart that process to pick up an environment change. Use the local consent file for approvals and the environment variable for the token.

For a PostHog instance already running on the same machine, set `"region": "local"` and add an `"origin"` such as `"http://127.0.0.1:8000"`. An IPv6 loopback address also works. Use the locally running project's token. Each permission applies independently to the selected destination. Product events use the Capture API. Remote diagnostic logs and operation traces require the instance's respective OTLP endpoints. `REX_EFFORT_TRACE_FILE` controls local trace output independently.

To revoke a permission, set it to `false` or remove the file. Each new item and each send rechecks consent. While a request or queue exists, a 50 ms check watches for removal. Effort discards queued records for a revoked destination and aborts its active request. Data the destination already received may still be there. Removing one permission leaves the other permission in place.

## Exported fields

| Permission | Signal | Fields |
| --- | --- | --- |
| Diagnostics | OTLP/HTTP JSON log named `effort.incident` | UTC time, static service and scope, severity, and an allowed incident kind. The owner that records and deduplicates a local incident calls the export boundary once. |
| Diagnostics | OTLP/HTTP protobuf operation spans | Registered CLI, IPC, client and engine operation names, static service and scope, span kind, start and end times, coarse success or failure, and pseudonymous trace, span, and parent span IDs. Same-host processes retain parent links by using the same private Effort state directory and ingestion destination. |
| Usage | PostHog event named `effort_command_outcome` | UTC time, registered CLI command, coarse outcome, and a random process-scoped anonymous ID. Person profiles and GeoIP enrichment are disabled in the event. The local command outcome recorder supplies the outcome independently of trace sampling. |
| Usage and explicit `scorecard --posthog` | PostHog event named `effort_weekly_scorecard` | Completed UTC week, observed-through time, aggregate counts and durations, source coverage, and an anonymous ID scoped to this publisher, destination and week. [Publish a weekly scorecard](reference/scorecard.md#publish-a-weekly-scorecard-to-posthog) |

The provider sees ordinary connection information. Payloads exclude task text, arguments, answers, terminal output, transcript contents, checkout paths, repository identifiers, request IDs, and credentials other than the project ingestion token. Trace export uses a private per-host seed to remap all SDK trace and span IDs before sending. Raw propagated IDs remain local, and the exported spans carry no baggage, span attributes, links, events, exception text or automatically collected third-party spans. Effort uses no PostHog SDK, autocapture, session replay, or person identification.

Each signal has a separate in-memory queue of up to 64 records, including at most one active request. Each trace request carries up to 16 spans. Transport failure, rejection, timeout, revocation and overflow count as drops. At process exit, remote and local trace flushes share the same 250 ms budget. The process-local `telemetryDeliveryStats()` and `operationTraceStats()` snapshots report sent, pending and dropped records for their respective signals. Use the durable local operation records for analytics denominators.

## Protocol evidence

| Signal | Ingest and read surfaces | Verification in Effort |
| --- | --- | --- |
| OTLP logs | `POST /i/v1/logs` with the project token as a bearer header. PostHog Logs web UI and `GET /api/projects/:project_id/logs/` use separate read authorization. | Loopback HTTP accepted the documented JSON envelope and returned the saved record from a fake project. Tests cover partial rejection, oversized or invalid responses, offline operation and consent revocation. |
| Product usage | Anonymous `POST /i/v0/e/` with `api_key` and `$process_person_profile: false`. PostHog can read these events through Insights or `POST /api/projects/:project_id/query/` with separate read authorization. | Loopback HTTP accepted the anonymous event and returned it through a fake project's query endpoint. Tests cover independent consent, payload exclusion and unchanged CLI output on failure. |
| Native OTLP traces | `POST /i/v1/traces` with HTTP protobuf and the project token as a bearer header. PostHog offers a Distributed Tracing view. | A loopback receiver independently decoded the wire fields and verified cross-process parent linkage, partial acknowledgement, queue bounds and revocation. The mounted macOS package smoke also exercises the bundled CLI and trace dependencies with a synthetic loopback request. |
| Native OTLP metrics | Effort keeps work timings and command outcome measurements locally. | Use durable local measurements for counts and durations. |
| Raw exceptions and replay | Effort projects an owned incident to the static diagnostic log event above. | Keep full diagnostic context on the machine and inspect the local incident record. |

The HTTP fixture uses synthetic credentials and data to verify wire behavior and local queue and consent rules. Live PostHog persistence, indexing, retention, and dashboard availability remain unverified.

- Log endpoints and query options are documented in the PostHog Node and Logs API guides. The official OpenTelemetry Node exporter shows the JSON serializer. [PostHog Node logs](https://posthog.com/docs/logs/installation/nodejs) · [PostHog Logs API](https://posthog.com/docs/logs/surfaces/api) · [OpenTelemetry Node OTLP/HTTP logs exporter](https://github.com/open-telemetry/opentelemetry-js/blob/main/experimental/packages/exporter-logs-otlp-http/src/platform/node/OTLPLogExporter.ts)
- The native trace endpoint and protobuf format are documented in PostHog's Node trace guide and the OpenTelemetry protocol. [PostHog distributed tracing for Node.js](https://posthog.com/docs/distributed-tracing/installation/nodejs) · [OpenTelemetry Protocol](https://opentelemetry.io/docs/specs/otlp/)
- Event capture uses PostHog's documented anonymous profile option and the project query API. [PostHog Capture API](https://posthog.com/docs/api/capture) · [PostHog Query API](https://posthog.com/docs/api/queries)

Run the local fixture and CLI checks with:

```sh
node --test engine/node/src/node/telemetry{,Export,Traces}.test.ts
```
