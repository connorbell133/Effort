# Wire contract generation and checks

The v1 manifest is authoritative for operation names, capabilities, recovery, and schema references. The wire schema and its referenced Draft 2020-12 definitions are authoritative for payloads and envelopes. The generator resolves references locally and emits the SDK's wire types, operation metadata, and runtime schemas for replies and incoming events. A digest records the schema inputs, including constraints that TypeScript cannot express.

From the repository root, regenerate after changing the manifest or a referenced schema.

~~~sh
node packages/client-ts/scripts/contract-generate.mjs
node packages/client-ts/scripts/contract-generate.mjs --check
~~~

The checked-in output ships with the client package. Generate it with Node's standard library and build or use the SDK from the package alone. The generated declarations are wire shapes. The SDK may retain compatible named types for existing callers. The contract tests compare their named fields and prove failure by changing a handwritten Board block identity.

Run the contract checks after installing the SDK and Node engine development dependencies.

~~~sh
pnpm --dir packages/client-ts build
node --test packages/client-ts/test/contract-types.test.mjs
node --test engine/protocol/contract-check.test.mjs engine/protocol/node-conformance.test.mjs
~~~

The Node checks compare accepted and rejected request fixtures, missing and unexpected fields, capability flags, and rejection order. The SDK and the schema checks share a validator for the supported Draft 2020-12 keywords and Effort constraints. Domain policy, transport recovery, and UI view models remain handwritten.
