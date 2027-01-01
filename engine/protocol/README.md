# Effort engine protocol

The local Unix socket and the `rex-effort serve --connect` relay exchange UTF-8 JSON objects, one per newline in each direction. The relay uses stdin and stdout. A connection may have several requests in flight. Replies can arrive out of order and events can arrive between them.

- [Version 1 envelopes and operation names](wire-v1.schema.json) use JSON Schema 2020-12. Each operation owns its parameter and result semantics.
- [Fixtures](wire-v1.fixtures.json) show discovery, legacy capabilities, requests, replies and pushes. Clients and engines can read them in any language.

## Wire compatibility

### Negotiation

1. The peer greets the client with the v1 link frame, for example
   `{"version":1,"link":"down","engine":"typescript"}`. The client waits
   for the greeting, then sends the unversioned `{"id":1,"op":"ping"}`.
   The peer replies in the unversioned discovery envelope with the same ID
   and `result.runtime: "typescript"`. Each frame ends with a newline.
   The literal `typescript` in both `engine` and `result.runtime` identifies
   the deployed dialect for all implementations. An unidentified peer is
   unavailable. A binary name does not establish wire compatibility.
   Report the implementation separately in `result.implementation`. The
   supplied Node engine reports `effort-node`. Another implementation reports
   its own non-empty name and must not reuse `effort-node`. Owners released
   before the field existed omit it.
2. If `result.protocol` is absent, use only the fixture's `legacyOperations`
   list. Legacy requests carry parameters alongside `id` and `op`.
   If `result.protocol` is present, require `version: 1` and an array of string
   operation names. Malformed capabilities or an unknown version yield
   `unsupported_version` with no downgrade on that connection. Ignore unknown
   advertised names.
3. Require the [v1 manifest's](operations-v1.json) `advertise` name in that
   list before sending a versioned request. A missing name yields
   `unsupported_operation`. Honor `needsRex` separately from discovery.
   Send a trace parent only when the peer advertises `traceContext: "w3c"`.
   Send `finishedOnly: true` on `upkeep.preview` or `upkeep.apply` only when
   the same current owner advertises both the operation and `upkeepFinishedOnly: true`.
   It requires an exact `block:` ID, `exactBlock: true`, `action: "retire"`,
   and, at apply, exactly one reviewed resource ID/fingerprint. A plain retirement's
   preview cannot confirm this operation. An unavailable capability never permits a fallback.
   The owner rechecks Finished eligibility, current block identity and PRs under its upkeep/work
   locks before closing the exact block. Rex itself does not offer an atomic compare-and-close.
   With `sendRefusals: true`, any rejection of `block.send` means that nothing
   reached the recipient, so a client can say the message was not sent. The
   owner reports every other doubt as a result with status `unknown`. Without
   it, treat `operation_failed` on a send as unconfirmed. A lost reply is
   unconfirmed either way, and the client never repeats the send itself.
   Send `audience: "app"` in the request envelope only when the peer lists
   `app` in `audiences`. The engine then words refusals and errors for the
   app's own choices instead of CLI flags and commands. The rules and results
   are the same for every audience.
   Discover again on reconnect.
4. For a versioned request check version first, then envelope shape
   (`invalid_request`), operation membership (`unsupported_operation`),
   then parameters (`invalid_request`). Execution failures use
   `operation_failed`. A verdict that the owner refuses before recording
   anything, such as one on a changed checkout, uses `invalid_request` with
   the reason; treat `operation_failed` on a verdict as unconfirmed. A command refused before it started because the
   engine had no free slot for it uses `busy`; it is safe to send again.
   Treat diagnostic text as opaque.

Version 1 uses positive safe-integer request IDs. Use a unique ID for each in-flight request on the connection. The response carries the same ID and either a result or a rejection code and message. A rejected request with an invalid ID can have a null response ID. The optional W3C trace parent travels in the request envelope. The engine rejects unknown envelope keys and unexpected operation parameters.

Before dispatch, a client can choose a supported legacy or standalone path if
discovery reports an unsupported version or operation, or the engine is
unavailable. Cancellation before dispatch stops the request without fallback.
Once the client writes the operation, follow its recovery class. The
pre-dispatch requirement for fallback also applies after a late rejection.

A client must not run another engine implementation in place of the owner.
Desktop's private Node helpers stand in for an operation only when a connected
owner refused it with `unsupported_operation` and identifies as `effort-node` or
reports no implementation. An unavailable owner, an unsupported version or any
other implementation gets the error. The SDK's `canUseNodeHelper` applies this
rule, and the helper repeats the check against the live owner before it acts.

## Executable and packaging requirements

An engine that can be started or attached to by desktop or the gateway
implements the published [engine launcher interface](../../docs/reference/engine.md#engine-launcher).
The executable accepts `serve --connect` to attach to or start the local
owner and `serve --connect-only` to attach to an existing owner. The relay
uses stdin and stdout for JSON lines and stderr for diagnostics. Concurrent
starts share a single owner, and closing a relay detaches its client while
the owner keeps running. For gateway startup, the executable and gateway
must agree on the Unix socket selected by `REX_EFFORT_ENGINE_SOCKET`.

Desktop can run a separately installed executable selected by
`REX_EFFORT_ENGINE_EXECUTABLE` or on PATH. Desktop bundles provide
`bin/rex-effort-engine` at the resource root. The [bundled engine artifact
layout](../../docs/reference/engine.md#supply-engine-and-cli-packages-to-the-desktop)
and the [Node artifact's runtime resources](../node/README.md#running-the-artifact)
are packaging requirements for those distributions. Existing Node entry
overrides and private offline helper commands are described with the launcher.
Support for the relay and the advertised operations only establishes the
launch and wire behavior those interfaces cover.

### Runtime identity metadata

Publish any new implementation name or build version as optional metadata: in
the engine's artifact manifest, and in the ping reply's `result.implementation`
and `result.build`. `build` may carry the desktop `release` and source
`revision` the running engine was built from, for people and diagnostic
tooling. Launch and negotiation accept packages and owners without this
metadata. Keep the rest of the v1 greeting and ping reply unchanged, including
both `typescript` tags. Select compatible wire operations from the advertised
protocol version and names, never from the build.

## Events and recovery

The link push can report Rex as down while the engine is reachable. Some operations, including receipt lookup and configuration reads, can still answer. Rex events and Board patches are unsolicited. A client applies a patch against the matching Board revision and requests a fresh Board when it detects a gap or reconnects.

The transport ID correlates a reply on one connection. A durable `params.requestId` identifies a mutation on its owning host across reconnects. A timeout, disconnect or local cancellation after dispatch can leave the outcome uncertain. Version 1 has no cancellation frame. Disconnecting ends the client's wait and does not confirm that work stopped or that effects were rolled back.

The app-only `archived.report` read runs on the private Local owner socket. It takes the bare effort name, the
archived Rex block ID, and the expected recorded path as an equality guard. The owner looks up the saved row and
chooses the recorded cwd and path, applies the file policy, and returns at most 1 MiB of UTF-8 text. A saved report
can be read with Rex down. An unavailable row or file yields a sanitized refusal. Desktop peers keep their
existing scoped `readFile` method. No browser or general filesystem route is added.

Each operation in the [v1 manifest](operations-v1.json) has one `recovery` class. This field is contract metadata for callers and implementers. The v1 envelopes and capability negotiation carry no recovery fields. After reconnecting, negotiate again on the original host and follow the operation's class.

| Recovery class | Caller behavior after a lost reply |
| --- | --- |
| Read (`read`) | Retry on the owning host with the same resource selection and any requested revision or cursor. Treat the result as a new observation. Check continuity before merging it with existing data and refresh the snapshot if needed. |
| Idempotent write (`idempotent-write`) | Repeat the identical parameters only while the documented target, scope and conditions still hold. Confirm that a repeat would preserve intervening work. The new reply reflects current state. |
| Receipted write (`receipted-write`) | Keep the original request ID, host, parameters and resource identity. Use the operation's lookup or documented same-ID recovery. Report pending, missing or uncertain evidence and reconcile it before starting a new mutation. |
| External effect with uncertain outcome (`external-effect-uncertain`) | Surface uncertainty and inspect the exact original target and state before deciding on a new action. For a send, check the recipient's terminal and available delivery evidence. For PR or proof work, check the repository, branch, head and PR involved. Delivery may have happened even when the caller had no confirmation. |
| Long-running work (`long-running`) | Use any progress the operation provides for display and use the final reply for its outcome. If the reply is lost, consult the operation's status or inspect the original resources. Progress, a timeout and a closed connection give no confirmation of cancellation or completion. |

The classes describe recovery after dispatch. A receipted operation can also be slow or invoke an external service. A receipt records the host's evidence, and external delivery can remain uncertain even when the host saved an intent.

Reads can refresh derived state such as a cached handoff. When a projection invokes configured finish or merge checks, its retry safety also depends on what those commands do. The `pr.checks` operation explicitly runs configured checks and can save evidence against a work round. Check the original work round, checkout and PR head for effects before rerunning it.

### Idempotent write scope

- For `settings.set`, `settings.patch` and `settings.unset`, use the same global or effort scope, key and values. For `project.config.update`, confirm the effort still resolves to the same canonical project and use the same field changes. For `prompt.write`, use the same host and named prompt override, including the original text or reset. Read back the relevant settings, project or prompt before repeating if another edit could have changed it.
- For `checkout.hold`, `checkout.tryHold` and `checkout.release`, verify the same effort, resolved Rex block and items. A name or predecessor ID can resolve to a different block. A release with an empty list removes all of that block's holds, so confirm there are no newly acquired holds to preserve. A repeated hold still observes current conflicts.
- For `project.git`, omitting `expectedProject` only reads Git status. Initialization requires the same confirmed canonical project root. Recheck its Git status and project identity before repeating. An already initialized root keeps its existing head.

### Receipt recovery

- For `burst.create` and `burst.cli.create`, use `operation.lookup` with the original effort and request ID. A pending receipt calls for further observation. A missing receipt or unavailable Rex evidence leaves launch status unresolved. Progress from `burst.cli.create` uses the transport request ID and does not confirm a launch.
- For `effort.create`, `effort.init`, `effort.project.assign` and `project.lead.open`, use `provisioning.lookup` on the original host with the same request ID. Where applicable, `provisioning.resume` uses that same ID to reconcile recorded creation evidence.
- For `window.run`, use `window.run.lookup` on the original private owner connection when that owner advertises it. Pass the exact `effort`, `requestId`, and lowercase SHA-256 of the original `window.run` parameters. Hash the UTF-8 bytes of compact JavaScript JSON with keys in this order: `block`, `command`, `effort`, `requestId`, `requireCwd` (omit the last key if absent in the original request). Match those selectors, the owner and the operation on any returned receipt before using its resource IDs. This read works when Rex is down. A null or pending result leaves the attempt unresolved, and the client must send no automatic replacement or repeated Run. No browser or peer route exposes the lookup.
- For `recorder.request` and `recorder.answer`, receipt recovery requires the original request to have supplied a durable ID on an owner that advertises `recorder.lookup`. Match the operation, effort, request ID and caller block. Without receipt support or an original ID, inspect the original PR and recorder as for an uncertain external effect.
- For the terminal mutations (`terminal.key`, `terminal.answer`, `terminal.approve`, `terminal.place`, `terminal.detach`, `terminal.reopen`), `port.lease`, `service.start` and `notes.append`, use the documented explicit repeat with the same ID and inputs. This request can perform the write when the host never recorded the original intent. A terminal or service request can report `in_progress` while the original worker holds the request or `uncertain` if the host cannot confirm its effect. Inspect the original resource before any replacement request.

### Long-running status

`signal.wait` observes a selected block and can finish with exit code 124 when its observation deadline expires. A new wait re-observes that target and has its own deadline. After a lost `queue.start` or `queue.defer` reply, inspect the original queue entry and relevant Rex blocks. After lost cleanup, checkout or harness work, inspect the original resource selection and its current state, including any partial changes. V1 provides no generic progress stream or durable status lookup for these workflows.

### Local provisioning

The `effort.create`, `effort.init`, and `project.lead.open` operations use a caller-generated request ID. Inspect a folder with `project.inspect`, then bind creation to the returned canonical project key. These private socket operations require explicit local host selection. Desktop filesystem pickers and approval remain with the trusted client.

Look up a request with `provisioning.lookup`. `provisioning.resume` can complete bookkeeping only for an exact existing Rex creation. If the target could have been created without a recorded identity, the host returns `uncertain` for operator inspection and does not issue a second Rex create. Reusing an ID with different inputs is invalid.

### Private project assignment

`effort.project.inspect` reads one registered effort on its own host: its recorded Rex session, its current project, and the owner's existing projects or why every assignment would be refused now (`problem`, with no projects). Offered projects have a saved root whose folder is still present: a saved project setup, or another effort's saved project or checkout. A project known only through another effort's block folder is not offered.

Each project carries a `revision` and either its own `problem` or the `effect` of joining, computed by the code that resolves settings for launches and Boards: `adopted` (settings the project takes from this effort, for every effort in it), `changed` (project-owned settings whose value changes for this effort, `from` null where it had none), `dropped` (settings nothing would set any more) and `checkout` (checkout policy fields that change). Values are text for display.

`effort.project.assign` takes `effort`, `session`, the chosen `project` key and that project's `revision`, with a request ID. It joins an effort without a project to one that already exists. It never moves an effort that has a project, creates a project, or reads a project from a block's folder.

The owner checks again under its locks that the effort's recorded session is live and claimed by no other effort, that the project's folder still exists, and that the effort's association and the effect of joining still match the revision. It refuses an assignment that would leave the project's efforts with conflicting settings, since that stops every one of them from resolving its settings. It also refuses while the project already has such a conflict, and names the efforts that hold it. It then saves the association and the request ID in one atomic write of the effort's config. Sessions, blocks, checkouts, state and history are not touched.

A refusal is a `failed` receipt whose `problem.code` is `session_unrecorded`, `session_changed`, `session_shared`, `already_assigned`, `project_unusable`, `project_missing`, `settings_conflict` or `revision_conflict`, and it changed nothing. Assigning the project an effort already has completes with `disposition: "reused"`. A new choice after a refusal needs a new request ID. Neither operation has a browser or peer HTTP route.

### Private owner folder selection

`project.folders` is a v1 read on the selected private Node owner connection and works when Rex is down. Pass exactly `{ "path": string | null }`; null selects that owner's home. Absolute Unix paths are normalized lexically. No host field or routing suffix is interpreted. The owner lists one level of visible directories, including directory symlinks, and flags Git and Jujutsu checkouts. It uses its existing filesystem permissions. The reply carries the lexical path, parent (null at root), home, checkout flag, and immediate children. Match the selected owner connection and revision, request ID, browse generation, and returned path before using the result. The lookup is absent from browser and peer HTTP routes and does not authorize project creation.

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

- [Archived screen](archived-screen-v1.fixtures.json) takes a block ID. A host can return its saved terminal tail even when Rex is down. A null result means it has no saved screen for that block.

### Remaining gaps

Every v1 operation now has parameter and result examples. Board row
contents, backend-specific checkout output, timestamp formats, durable state
and cancellation races still need separate coverage. The examples cannot
certify live transport behavior or replace mixed-version and recovery tests.

## Read and Board publication contracts

[Read schemas](reads-v1.schema.json) cover portfolio, archive, handoff, profiles, settings, project configuration, notes and the restricted Rex reads. The manifest includes the status-returning poll and local Linear credential notification. A client may display arbitrary settings values, so it treats JSON in those fields as opaque. Optional fields can be absent in a version 1 reply. The operation inventory does not change the gateway's caller policy. For example, socket credential notifications remain local and the typed Rex call only supports session listing.

[Stream fixtures](board-stream-v1.fixtures.json) show snapshots without revisions for old hosts, two independent hosts with the same effort name, dropped and replayed patches, epoch changes, replacement snapshots and the Rex link going down and up. Revision ordering is scoped to host, effort and daemon epoch. A patch for the last applied sequence can be ignored. A later partial patch with a gap or changed epoch requires a scoped snapshot. A fresh Board response can establish a new epoch and retire its previous epoch. Every streamed patch, including one containing a full Board, still uses the ordinary patch ordering rules. Preserve the latest available view for unrelated hosts.

## Read-only Rex observer

The `rex-effort live` and `rex-effort-read` clients use a separate owner-only socket. Its JSON-lines frames keep the original unversioned envelope. `ping` reports the observer process and remains available during Rex outages. `sessions`, `blocks` and `screen` require a live Rex link. Block and session requests identify the exact Rex resource. `watch` listens to link and event frames on that connection. The observer never starts Rex, acquires an automation lease, or accepts mutation operations. [Observer schema](observer-v1.schema.json) · [Observer fixtures](observer-v1.fixtures.json)

Observation times represent when the host saw the data. A stale GitHub result cannot prove a PR is absent, and a disconnected Rex link does not imply that recovery lookups are unavailable. Preserve the independent capability and time information instead of converting missing data into empty evidence.

## Burst, delivery and review contracts

The [workflow schemas](workflow-v1.schema.json) cover burst preflight and creation, sends, signals, verdicts and queue operations. They describe the wire shape. The selected host separately checks checkout policy, caller authority, dependent placements and current work identity. The `x-effort-maxUtf16CodeUnits` assertion is required alongside ordinary schema validation. For each Unicode code point, count one unit in the Basic Multilingual Plane and two units above U+FFFF. Enforce the limit of 1,024 units on each skill name. Ordinary JSON Schema `maxLength` counts code points.

Trusted local callers use `burst.caller.resolve` with `caller.cwd`, optional block and session IDs, an optional
effort and an intent of `check` or `create`. Send the selected effort, mode and caller from its result to
`burst.caller.check` or `burst.caller.create`. The owner rechecks the scope and any live caller block before
fresh work. Approval and actor attribution come from trusted host context. Create accepts brief text with
a `file` or `stdin` source and uses the existing `burst.create` receipt journal and progress frames.
[Caller burst schemas](workflow-burst-caller-v1.schema.json)

The caller-aware CLI uses `burst.cli.resolve` to choose an effort or standing session. It supplies
its working directory, original in-effort block and typed options to `burst.cli.check` or
`burst.cli.create`. Creation can include brief bytes from a file or stdin. The launch shares the
`burst.create` receipt journal and carries the same request ID across retries by the caller. A
`burst.cli.create` request can emit progress messages with its wire request ID before its final
receipt. A progress message does not confirm a launch. Use `operation.lookup` after a lost reply.

The caller retains the durable request ID with its qualified host and effort. Scope a write to the original selection and never issue a replacement write after uncertain dispatch. For a lost create reply, use `operation.lookup` with the original effort and request ID. The host can return a pending or uncertain receipt and compare an explicit repeat against its stored input fingerprint. Reusing a request ID for different inputs fails. A confirmed admission failure can occur before a persistent receipt exists.

Queued and starting receipts have queue identity. Started receipts identify a Rex block and report harness settlement separately. A missing Rex acknowledgement does not justify discarding a checkout or sending another request. For a send whose outcome is unknown, inspect the exact recipient instead of repeating the message. Wait can finish with exit code 124.

Verbatim rejection messages are for display. Acceptance is bound to a work round and expected checkout. The host rechecks both before handing the checkout to a successor. Duplicate DONE signals and queue reordering must not authorize a second start. Caller binding and actor fields on the private socket do not grant permission to use these operations from the HTTP surface.

## Local desktop operations

[Local schemas](local-v1.schema.json) cover what only a client on the same machine
asks the owner for. Each operation is `localOnly`, and no gateway route builds one.

- `setup.skills` reports whether the default Claude or Codex harness can see the
  Effort skills.
- `effort.diagnosis` returns Doctor's findings for one configured effort. Without
  Rex it still reports settings problems and says session status is unavailable.
- `settings.editor.set`, `settings.editor.patch` and `settings.editor.unset` take the
  same parameters as `settings.*` but accept any key the CLI's `config` command
  accepts. The `settings.*` operations keep their narrower scope.
- `hosts.routes.set` replaces the saved list of other-host connections. Passwords
  never travel in it. Each name is unique, and `local` is reserved.

### Private connection owner

Negotiate `hosts.connections.read` on the device owner's private socket. It takes
`{}` and returns `{status:"disabled"}` until the owner has a provisioned private
snapshot. Once provisioned, the owner advertises `hosts.connections.edit` and
`hosts.connections.lookup`. A successful read returns
`{status:"ready",ownerId,rows:[{name,revision,url,passwordPresent}]}`. A removed name
has `url:null` and keeps its revision. A name with no row has revision zero.

Submit one edit with `{ownerId,requestId,name,expectedRevision,action}`.
`action` is `{kind:"remove"}` or `{kind:"add"|"edit",url,credential}`.
Use a normalized HTTP(S) origin. `credential` is `{kind:"keep"}`,
`{kind:"forget"}`, or `{kind:"change",value}`. Submit a new UUID for each explicit
user action. The owner checks the selected name again under its lock after any
peer validation. A credential-only edit advances that name's revision. The host
emits its existing configuration refresh event after a confirmed commit.

A known result is `{status:"known",receipt:{version:1,ownerId,requestId,name,revision,outcome}}`.
Outcomes are `committed`, `conflict`, `password_rejected`, and `limit_reached`.
Conflicts report the revision observed by the owner. An edit may also return
`disabled`, `wrong_owner`, `request_id_reused`, or `ambiguous` status.
For an ambiguous result, disconnect, or timeout, send
`hosts.connections.lookup` with the original `{ownerId,requestId}` on that device.
Lookup returns the original known result, `unknown`, `disabled`, or `wrong_owner`.
An unknown receipt does not authorize replay. A reused ID for a credential
replacement returns `request_id_reused`, even when the public intent is identical.
Use lookup for its original result. Other duplicate edits with the original
public intent return the recorded result. Different public intent under the same
ID is refused. Passwords are absent from reads, receipts, events and recovery metadata.

The internal snapshot commits the connection and receipt in one file replacement.
A provisioned owner refuses the legacy whole-list writer and legacy settings
writes to `hosts`. Current gateway and Rune relay discovery hide the legacy
pair, and the Electron legacy action refuses before contacting a peer. Updated Node
relays consume the exact owner, name and revision from the committed snapshot.
Their handle exports no credential, and stale selectors cannot dispatch another
request. Reconciliation replaces or stops only changed peer bindings.
Offline import and export are internal migration primitives exercised with
disposable state. There is no automatic migration or shipped migration command.
Keep legacy clients and daemons stopped during conversion. Older binaries do
not understand the authority switch. Export while quiesced before downgrading.

## Checkout, delivery, cleanup and harness operations

[Delivery schemas](delivery-v1.schema.json) describe the private socket.
For these operations, `localOnly: true` means only a trusted local caller
may issue the request. A false value means an existing bridge handler can
construct the operation under its own policy. It grants no new remote access.
Keep local caller context, checkout writer identity, cleanup actor and
interrupt controls out of requests supplied by remote users.

- An empty item list is valid for release only. Keep path, writer, claims,
  observed changes and ownership areas separate. The touch hook can return
  `use-local` when a file falls outside the host registry.
- The Board selects an absolute checkout path and can supply the entire
  expected identity. Compare main, branch, head, parent, base commit and
  fork before execution. On [identity mismatch](delivery-outcomes-v1.fixtures.json)
  refresh the selection. Only local `checkout.run` accepts command-specific
  options, checkpoint and caller cwd. Inspect exit code, conflicts and
  state even when a reply is successful.
- For PR, proof and recording operations distinguish refusal, unavailability
  and uncertainty from a wire rejection. A confirmed push can coexist with
  an unknown PR outcome. Reconcile against the original branch, PR and head.
  Checks are a snapshot and the private request rejects `wait: true`.
- Preview cleanup against one effort, session, action and exact block selection.
  Send just each resource ID and fingerprint back as `expected` for apply.
  The private host also supports an omitted selection by previewing under its
  cleanup lock. `x-effort-uniqueBy` requires distinct IDs even if fingerprints
  differ. Apply `x-effort-maxUtf16CodeUnits` to the host’s bounded text fields.
  Duplicate IDs and malformed paths fail request validation. The host
  separately reserves block selection for retirement and skip lists for sweep.
  Report applied, stale, kept and failed resources individually. Refresh the
  preview before acting on changed or newly discovered resources.
- The bridge switches an exact live block. Local callers can also name a target
  or predecessor. Check the skill plan first and retain both block IDs, session,
  checkout and warnings after replacement.
- Cancellation before dispatch sends no operation. Cancellation after the write
  can leave a partial change. Keep a reply when available, otherwise reconcile
  before any new action. There is no cancellation frame or automatic replay.

## Maintain compatibility

Conformance checks require a portable contract and one recovery class for every advertised operation. Add the parameter and result definitions and include a successful call, rejected request and rejected result when changing capabilities. Keep the legacy set and minimum operation names in [the v1 compatibility floor](v1-compatibility-floor.json). A new name can be advertised independently. Changes that break an existing v1 peer require explicit negotiation.

Run `node --test engine/protocol/portable.test.mjs` with only the protocol files present. The Node conformance suite runs this corpus plus the engine validator and inventory checks. Shape, authorization and retry behavior have separate coverage.

## Terminal and service operations

[Terminal contracts](terminal-v1.schema.json) cover exactly scoped terminal capture, paged conversation history, key presses, placement, reopen, service startup and port leasing. Capture can read archived scrollback and history can be inspected while Rex is unavailable. Both use the configured effort's state and never accept a client-supplied file path. Capture returns up to 64 Ki characters. The host caps requested transcript pages at 100 messages.

These operations are for authorized local engine clients. A gateway must separately enforce its existing method and host policies. In particular, service startup accepts the local service command and lease context. It must not become a generic command route. Keep terminal rendering, shell formatting and native actions at the client.

Use one durable requestId for a terminal mutation. A recorded result can be read again by repeating the exact parameters with the same ID. A pending intent after an interruption returns uncertain, without making another key press, service start, relocation or lease. On an older engine, use a supported compatibility path only when capability negotiation failed before dispatch.

## Desktop transcripts and diagnostics

The [transcript contract](transcript-v1.schema.json) works while Rex is unavailable. Use
`transcript.resolve` to look up the configured effort for a recorded block when the client
only has a block ID. A duplicate match is refused. Pass the exact effort and block to
`transcript.slice`, `transcript.image` and `transcript.session`. This works for archived
blocks as well as live blocks. Paths and host-qualified IDs are not accepted by the owner.

A slice or session read observes the selected transcript on that connection. The owner sends
`{"version":1,"event":{"event":"transcript.changed","effort":"Demo","block":"block:agent"}}`
only on the observing connection. The owner retains up to 64 observed targets per connection
and closes the observations at disconnect. After reconnect, read again to begin observing.
Slice revisions and log IDs belong to one connection. A continuity token may restore the
visible page when the saved content matches. `terminal.history` remains an independent
snapshot operation.

The [diagnostics contract](diagnostics-v1.schema.json) is local-only. It is available with Rex
down and does not add browser methods. The owner handles bounded incident history, redaction
and export consent. `diagnostics.trace.begin` may return a trace parent, a disabled result or
null. Pass the returned span to `diagnostics.trace.end` on the same connection. Disconnect
closes unfinished spans as failed and drains accepted diagnostic writes. After a lost incident
write reply, read the history before taking further action. Clients must not replay a diagnostic
write or move a trace end to another connection.

Desktop chooses its v0.1.3 or partial-v1 compatibility helper only for a positively negotiated,
local owner missing the corresponding capability. It chooses before dispatch and checks that
the same link still owns the request at invocation. Unknown versions, forwarded requests and
explicit substitute executables cannot authorize these helpers.

## Scoped edits

The [edit contracts](config-v1.schema.json) are local-only. A peer must
advertise each name. The authenticated browser bridge gains no new method.
File edits use a registered effort name, never a config path. Settings
select either an effort or the global burst file. Global keys include
the `burst.` prefix. Pass a JSON-encoded value or plain string to
`settings.set`, a string-valued field map to `settings.patch`, and no value
to `settings.unset`. Replies contain the matching refreshed setting rows.

Use `project.config.update` for project-owned keys. A null change removes
the override. A prompt's effort supplies context, while the named Markdown
override belongs to the user's prompts directory. Pass literal text including
newlines from stdin. A null prompt write restores the built-in when present.
Keep credentials, command templates and trusted host settings outside the
generic settings editor. The offline CLI retains its existing command paths.

A `notes.append` request ID identifies one append in the effort state.
Persist the ID at the caller before dispatch. If the reply is lost, an
explicit recovery using the same ID, effort and exact text returns the
current list without adding a second entry. A different payload for that
ID fails. The host saves ID and input hashes in the same locked atomic
state write as the note. Receipts survive note removal and remain with
the effort state. They do not survive deletion of that state.

`settings.patch` preserves literal text for string fields. Boolean, numeric, and list fields use their JSON form inside the wire field string. The engine validates the whole patch before applying it.

## Harness discovery

Hosts explicitly advertise `harness.commands`, `harness.models`, `harness.profileModels` and `harness.catalog`.
The first two resolve the qualified block through Rex on the host. An optional Board
harness hint takes precedence over process detection. A shell returns an empty command
list and a null model picker. A recognized harness without a catalog retains its empty picker.
Profile catalogs use the host's home directory and need no live Rex connection.
`harness.profileModels` returns the model array required by existing v1 clients.
Clients needing effort levels opt in by calling `harness.catalog`, which returns
`{ models, efforts }`. When the host only advertises `harness.profileModels`, use
its model array and omit effort levels.
Clients supply no process ID, command line, working directory, transcript path or session ID.
See the [parameter and result schemas](harness-v1.schema.json).

### Recorder receipt recovery

Clients can supply a `requestId` to `recorder.request` and `recorder.answer` when the owner advertises `recorder.lookup`. After a lost reply, look up the same operation, effort, request ID and caller block. Reusing a request ID with the original inputs returns its saved result or `uncertain`. The host rejects reuse with different inputs. If a Rex reply was lost, inspect the recorder’s terminal while the request is uncertain.

### Final handoff snapshot

A private app connection to the Effort owner can negotiate `handoff.snapshot`.
The request has one field, `effort`, using the exact registered bare name on
that owner. A registered name can contain spaces, Unicode, or punctuation such
as `@` or `:`. The owner matches the name literally, with no alias, host suffix,
or Rex ID interpretation. The app chooses the owner through the connection and
supplies no host or path in the request. The operation has no legacy or browser route and
requires no active Rex session.

Success returns `{text, at, final: true}`. The owner reads at most 256 KiB from
the existing regular `handoff.md` in that effort's canonical state directory.
`at` is the file's modification time in UTC. The result schema permits null
for an unknown timestamp. This owner requires a readable file and returns its
timestamp. Missing, open, ambiguous, or concurrently changed records fail the
read. The owner checks the recorded close, recognizes an observed live session
or a reused label, and verifies that the config, state and handoff file identities
stayed stable across the read. The config and saved handoff must predate the
recorded close. The owner accepts both Node and retired Python UTC close
timestamps. A later config rewrite can be a session rebind. The existing
reopen lock file persists after use and the older reopen path leaves the close
marker intact, so the owner also refuses a record with that file. Those records
can still appear as archived in other views. The operation never calls the live
handoff generator or creates a lock. A retry uses the same
owner and exact effort and reads the then-current saved snapshot.
