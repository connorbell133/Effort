# Effort engine protocol

The local Unix socket and the `rex-effort serve --connect` relay exchange UTF-8 JSON objects, one per newline in each direction. The relay uses stdin and stdout. A connection may have several requests in flight. Replies can arrive out of order and events can arrive between them.

- [Version 1 envelopes and operation names](wire-v1.schema.json) use JSON Schema 2020-12. Each operation owns its parameter and result semantics.
- [Fixtures](wire-v1.fixtures.json) show discovery, legacy capabilities, requests, replies and pushes. Clients and engines can read them in any language.

## Discovery and compatibility

Wait for the link message, then send unversioned `{"id":1,"op":"ping"}`. The reply's `result.runtime` is the compatibility tag `typescript`. The runtime and link tags are part of the deployed protocol. `result.protocol` advertises a version, operation names and optional `traceContext: "w3c"`. Send a versioned request only for an advertised operation. For an identified older peer without a `protocol` object, the negotiated client limits itself to the fixture's `legacyOperations` list. Legacy requests carry parameters alongside `id` and `op`.

Version 1 uses positive safe-integer request IDs. Use a unique ID for each in-flight request on the connection. The response carries the same ID and either a result or a rejection code and message. A rejected request with an invalid ID can have a null response ID. The optional W3C trace parent travels in the request envelope. The engine rejects unknown envelope keys and unexpected operation parameters.

## Events and recovery

The link push can report Rex as down while the engine is reachable. Some operations, including receipt lookup and configuration reads, can still answer. Rex events and Board patches are unsolicited. A client applies a patch against the matching Board revision and requests a fresh Board when it detects a gap or reconnects.

The transport ID correlates a reply. A burst's `params.requestId` identifies the durable mutation and survives disconnects. A timeout or disconnect after dispatch can leave the outcome uncertain. Look up the same request ID with `operation.lookup` and surface the receipt. A separately negotiated unsupported operation can use the legacy path before dispatch. An uncertain mutation must never silently run through a fallback.

## Portable operation contracts

Copy just this directory and run `node --test portable.test.mjs` with Node 24.
The runner reads JSON and uses only standard library modules. In a full checkout,
`node --test engine/protocol/node-conformance.test.mjs` also compares requests,
rejection codes and Rex requirements with the deployed validator.

[The manifest](operations-v1.json) is keyed by operation. Resolve each `params`
and `result` reference relative to the manifest using JSON Schema Draft 2020-12.
Check the [wire envelope](wire-v1.schema.json) first. Match the reply by ID and
use the original operation to select the result schema. A rejection uses the
wire rejection schema instead.

Each fixture file contains independent `accepted` request/reply pairs,
`rejected` requests with the expected code and `invalidResults` with just
the offending result payload. Keep the envelope valid when isolating a parameter
failure. Include an unknown field test. The portable runner implements the
schema keywords used here and fails on unsupported keywords it encounters.

### Negotiation

1. Emit the existing v1 link greeting and answer the unversioned ping with
   the same ID. Any implementation speaking this dialect uses the literal
   `typescript` for both compatibility tags. These bytes identify the
   deployed dialect and say nothing about the language used to build the peer.
   An unidentified peer is unavailable. Never infer compatibility from its binary name.
2. If `protocol` is absent, use only entries marked `legacy` in this manifest
   or other operations in the wire fixture's legacy list. Otherwise require the
   supported version and an array of string operation names. Malformed capabilities
   or an unknown version yield `unsupported_version`. Do not downgrade that
   connection to unversioned requests. Ignore unknown advertised names.
3. Require the manifest's `advertise` name in that list for a versioned
   request. A missing name yields `unsupported_operation`. Honor `needsRex`
   separately from discovery. Use a trace parent only when the peer advertises
   W3C support. Discover again on reconnect.
4. For a versioned request check version first, then envelope shape
   (`invalid_request`), operation membership (`unsupported_operation`),
   then parameters (`invalid_request`). Execution failures use
   `operation_failed`. Treat diagnostic text as opaque.

Before dispatch, a client can choose a supported legacy or standalone path if
discovery reports an unsupported version or operation, or the engine is
unavailable. Cancellation before dispatch stops the request without fallback.
Once the client writes the operation, cancellation cannot establish whether
it ran. There is no v1 cancellation frame. Do not replay after dispatch, even
when a late rejection carries an otherwise eligible fallback code.

### Worked examples

- [Board](board-v1.fixtures.json) needs Rex up. A legacy peer receives
  `{"id":2,"op":"board","effort":"Fixture"}`. A v1 peer receives the effort
  in `params`. The result is a snapshot. When a revision is available, use
  its host, epoch and sequence to detect gaps before applying patches.
- [Receipt lookup](lookup-v1.fixtures.json) works on an identified host even
  when Rex is down and has no legacy operation. Match both the effort and the
  original durable request ID. A null result means no receipt was found.
  Neither a missing receipt nor missing Rex evidence proves a launch failed.
  Surface uncertainty for reconciliation without starting another burst.

### Remaining gaps

Only these two operations have parameter and result contracts. All other
names in the wire inventory, including burst submission, queue mutations,
checkout, signals and reviews, still need their own examples. Board row
contents, timestamp formats, full patch/event schemas, timing, durable state
and cancellation races need separate coverage. The examples cannot certify
live transport behavior or replace mixed-version and recovery tests.

## Read and Board publication contracts

[Read schemas](reads-v1.schema.json) cover portfolio, archive, handoff, profiles, settings, project configuration, notes and the restricted Rex reads. The manifest includes the status-returning poll and local Linear credential notification. A client may display arbitrary settings values, so it treats JSON in those fields as opaque. Optional fields can be absent in a version 1 reply. The operation inventory does not change the gateway's caller policy. For example, socket credential notifications remain local and the typed Rex call only supports session listing.

[Stream fixtures](board-stream-v1.fixtures.json) show snapshots without revisions for old hosts, two independent hosts with the same effort name, dropped and replayed patches, epoch changes, replacement snapshots and the Rex link going down and up. Revision ordering is scoped to host, effort and daemon epoch. A patch for the last applied sequence can be ignored. A later partial patch with a gap or changed epoch requires a scoped snapshot. A fresh Board response can establish a new epoch and retire its previous epoch. Every streamed patch, including one containing a full Board, still uses the ordinary patch ordering rules. Preserve the latest available view for unrelated hosts.

Observation times represent when the host saw the data. A stale GitHub result cannot prove a PR is absent, and a disconnected Rex link does not imply that recovery lookups are unavailable. Preserve the independent capability and time information instead of converting missing data into empty evidence.

## Burst, delivery and review contracts

The [workflow schemas](workflow-v1.schema.json) cover burst preflight and creation, sends, signals, verdicts and queue operations. They describe the wire shape. The selected host separately checks checkout policy, caller authority, dependent placements and current work identity. The `x-effort-maxUtf16CodeUnits` assertion is required alongside ordinary schema validation. For each Unicode code point, count one unit in the Basic Multilingual Plane and two units above U+FFFF. Enforce the limit of 1,024 units on each skill name. Ordinary JSON Schema `maxLength` counts code points.

A fresh connection ID only correlates a reply. The caller retains the durable request ID with its qualified host and effort. Scope a write to the original selection and never issue a replacement write after uncertain dispatch. For a lost create reply, use operation.lookup with the original effort and request ID. The host can return a pending or uncertain receipt and compare an explicit repeat against its stored input fingerprint. Reusing a request ID for different inputs fails. A confirmed admission failure can occur before a persistent receipt exists.

Queued and starting receipts have queue identity. Started receipts identify a Rex block and report harness settlement separately. A missing Rex acknowledgement does not justify discarding a checkout or sending another request. For a send whose outcome is unknown, inspect the exact recipient instead of repeating the message. Wait can finish with exit code 124.

Verbatim rejection messages are for display. Acceptance is bound to a work round and expected checkout. The host rechecks both before handing the checkout to a successor. Duplicate DONE signals and queue reordering must not authorize a second start. Caller binding and actor fields on the private socket do not grant permission to use these operations from the HTTP surface.
