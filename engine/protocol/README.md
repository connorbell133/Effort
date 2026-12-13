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
