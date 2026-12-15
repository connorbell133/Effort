# Independent protocol peer

Run from the repository root with Node 24, pnpm 10 and Python 3.8 or newer.

~~~sh
pnpm --dir engine/node install --frozen-lockfile
pnpm --dir packages/client-ts install --frozen-lockfile
pnpm --dir engine/node build
node engine/node/scripts/smoke.mjs --external-peer=engine/protocol/peers/node-driver.mjs
node engine/protocol/peers/sdk-driver.mjs
~~~

The Python peer uses the standard library and the public JSON corpus. The harness
stages both in a fresh directory. The peer talks JSONL to a separately extracted
Node engine with scripted Rex and real Git. It discovers the engine, reads its
portfolio, Board and terminal data, checks a burst and verifies coded refusals.
A relay drops the real launch reply while forwarding the Board patch and Rex
event. The client reconnects and looks up the original receipt. The harness
counts one dispatch and one Rex block creation.

In the other direction, a fresh consumer installs the SDK tarball offline and uses
only the public package exports. It resolves live and archived terminal resources
before reading the Board. It applies a scoped block patch, receives a summary
and a Rex event, then checks and submits one burst. The Python owner commits the
receipt before closing the connection. The harness starts a new owner process
with that receipt and Rex down. The SDK reconciles it, refreshes the Board when
the link comes up in a new epoch and sends no second launch.

The host advertises `portfolio`, `board`, `caller.resolve`, `archived`,
`terminal.history`, `terminal.capture`, `burst.check`, `burst.create`,
`operation.lookup` and `checkout.touched` after the v1 greeting and
unversioned ping. Both directions verify safe refusal. A separate scenario
changes the Board name to a number and verifies that the installed SDK
rejects it with an `EngineContractError`. The peer uses fixed data and supports one immediate burst
for the representative workflows.

To run the substitute host from the repository root, pass the public corpus,
an unused socket path and a state file in a temporary directory. Add `--audit`
with a file path to record received frames and their outcomes.

~~~sh
python3 engine/protocol/peers/peer.py --contract engine/protocol server \
  --socket "$scratch/peer.sock" --state "$scratch/receipt.json" --audit "$scratch/requests.jsonl"
~~~

The fixture effort is `Shared`, with live block `block:worker` and archived
block `block:archived`. Edit checks for the live block and optional harness
session `fixture-thread` allow
`/fixture/src/example`, return a structured denial for `/fixture/src/denied`
and refuse other scopes. Start with `--ambiguous-touch` to return a malformed
response for an otherwise allowed edit. These controls let the installed-hook
harness test its fail-closed behavior against a known wire response.
