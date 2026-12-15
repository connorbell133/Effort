# Effort package boundaries

The engine artifact, CLI, desktop, browser, gateway, SDK and shared UI each have isolated build or install checks. The engine remains independent of all clients. Desktop compiles against the published UI, SDK and gateway packages before it stages prebuilt engine and CLI artifacts. The browser renderer is a static web artifact served by the installed gateway. The CLI builds from its command catalog and compiled SDK. The desktop layouts serve headless HTTP through the public gateway entry and retain the established launcher paths.

The boundary check scans runtime modules and artifact build entry points. It checks imports, re-exports, dynamic imports, CommonJS requires and type imports against each package's manifest and published entry points. It refuses application-to-application dependencies and client filesystem calls that reference engine-owned state. Test suites can import source fixtures for cross-client and protocol checks. Runtime entry points cannot import those fixtures. The isolated build and install checks exercise resources, paths and dependencies that cannot be verified from import declarations alone.

Run the boundary and portable protocol checks after installing desktop dependencies.

~~~sh
node --test apps/desktop/scripts/check-package-boundaries.test.mjs .github/scripts/verify-package-resources.test.mjs
node apps/desktop/scripts/check-package-boundaries.mjs
node --test engine/protocol/node-conformance.test.mjs
~~~

The CI producers upload the tested archives, an `artifact.json` with the full Git revision and archive checksum, and a `resources.json` with package versions and checksums for required installed files. The desktop job verifies the five supplied archives from the same workflow run and includes their evidence with the desktop archive. These records describe local CI artifacts. Publishing and signing use the separate release workflow.
