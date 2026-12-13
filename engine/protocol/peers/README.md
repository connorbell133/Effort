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
copies both into fresh temporary directories. The peer talks JSONL to the engine,
which runs from a separate copy of its standalone artifact with scripted Rex and
real Git. A relay drops one real launch reply while forwarding the Board patch.
The Python client reconnects, discovers the engine, and looks up the original
request ID. The harness counts one dispatch and one Rex block creation.

In the other direction, a fresh consumer installs the SDK tarball offline and uses
only the public package exports. A substitute Python host serves the public
Board, patch, preflight and receipt examples. It closes on the first launch and
answers a lookup after reconnect with Rex down. The check also verifies that the
SDK refuses an unadvertised operation before dispatch. A separate scenario
changes the published Board name field to a number and requires the consumer's
public-contract assertion to fail.

The scripted peer checks the wire behavior. It does not implement a production
engine, start a real Rex session, or cover every published operation.
