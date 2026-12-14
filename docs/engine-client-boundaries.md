# Effort package boundaries

Milestone 9 requires the engine artifact, clients and HTTP gateway to install independently. The engine's existing check still rejects Electron and application imports. The package audit reports new source dependencies the other way and records existing exceptions while clients move to public interfaces.

| Source owner | Existing edges to reduce |
| --- | --- |
| Engine and protocol | The engine test and build tools use private engine files. The Node conformance test links the published protocol to the Node validator. Portable tests run independently. |
| Desktop | IPC, development and packaging still share renderer and bridge code. Main handlers and scripts directly import engine modules and invoke domain commands. |
| Web | Renderer types and helpers still live in the engine tree. The headless entry point still reaches into desktop handlers. |
| CLI | The shell and Terminal Board use the public SDK. Local administration uses named private engine helpers, and `serve --http` delegates to the installed gateway. The CLI builds from its command catalog and compiled SDK. |
| SDK, gateway and UI | These packages should declare public dependencies explicitly when added. The boundary audit already scans these roots if present. |

The check covers ordinary imports, imports used as types, re-exports, dynamic imports and CommonJS require calls. It maps the renderer alias, follows resolvable symlinks, and checks bare package references against the importing package's manifest. Checking each edge also catches a dependency that passes through an intermediate module in a scanned package. Direct references to operational state files in recognized filesystem calls and literal Rex, Effort, Git and GitHub CLI invocations are tracked separately. These checks cannot infer every computed path or tool invocation. Independent source-free installs and runtime tests remain required.

Run the checks after installing desktop dependencies.

~~~sh
node --test apps/desktop/scripts/check-package-boundaries.test.mjs
node apps/desktop/scripts/check-package-boundaries.mjs
~~~

The checked-in JSON records existing occurrences by source file, kind and reference. Reduce the matching count when removing an exception. During a move, inspect any relocated allowances and preserve only the dependencies already present in the code being moved. Review new computed imports and use public package entry points. To inspect the current inventory, run the checker with `--print`.
