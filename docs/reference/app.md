# The app

The desktop and browser app: dashboards, sidebar, chat, right panel, notifications, and the HTTP bridge. [Reference index](README.md)

## Contents

- Dashboards
- HTTP bridge, phone and attachments
- Dictation in the composer
- Chat
- Sidebar and right panel
- Changes and Jujutsu patches
- Notifications
- Chat and terminal
- Dictation
- Desktop setup and project recovery
- Live Rex check: the app with the engine stopped

## Dashboards

The Project dashboard (`/projects/<projectKey>`, using the raw backend project key) opens without creating a lead.
The project sidebar lists Team lead first, Dashboard second, then the Efforts and Bursts folds. The eye beside Efforts (Show active efforts only / Show all efforts, with `aria-pressed`) keeps only the efforts that are working, need you, have problems or have an unread report, each opened so its bursts show; the Bursts fold stays. Dashboard opens without creating a lead and only its route selects that row. Team lead selects only its conversation. Shared main uses the sidebar Team lead and Dashboard leaves instead of a project header toggle; named efforts keep Dashboard | Orchestrator. The picker also offers a separate Dashboard link before a lead exists. Chooser synchronization never starts a lead; explicit item presses, including keyboard commits, do.
It shows project-wide asks and merge decisions separately from unread completion reports, plus named effort links.
Project setup edits the project name, context folders with optional repository and Linear prefixes, Linear project mappings,
and shared burst profiles/default through `projectConfig` / `projectConfigUpdate`. The profile model picker and Reset
operate at project scope; Settings → Agents → Every effort retains global defaults. Folder prefixes provide context,
not exclusive ticket ownership. Adding a folder or renaming the project keeps its route identity.
Save stays disabled, with the reason under the field, while a value breaks the engine's rules: an empty name or one over
128 characters, no context folder, a folder path that does not start with `/` or climbs with `..`, the same folder twice
(`/work/app/` is `/work/app`), a repository not in `owner/repository` form or over 140 characters, a prefix that is not a
Linear key, a Linear project ID with other than letters, digits, `-` and `_`, the same Linear project twice, or an ID or
display name over 128 characters. The rules are one module, `engine/node/src/shared/projectSetupRules.ts`, which the
engine applies on save and the form shows from its copy in `packages/ui/src/shared/` (`projectSetupParity.test.ts` keeps
them equal). The engine stores the normalised setup (names, paths and IDs trimmed, trailing slashes gone, each prefix once,
empty optional fields dropped) and the form shows what was stored. A new local folder must exist on the host; the engine
refuses one that does not, and a saved folder that has since gone does not block other edits.
A save carries the `setup_revision` the form loaded (a hash of name, folders and Linear projects). If another client saved
the setup since, the engine refuses it, and the form keeps the edits and offers Load saved setup or Keep my edits (then
Save replaces the newer setup knowingly). After every settings or project setup save the owner pushes an
`effort.config_changed` event; desktop and the gateway pass it to every window as a `{config: true}` change, so a Project
setup or Settings page with no edits shows the new values, and a Settings field being edited says the saved value
changed. While it says so, leaving the field writes nothing and keeps the edit: only Enter saves the edit over the
newer value, and Escape takes the saved value. `apps/desktop/scripts/config-sync.test.mjs` drives
two windows against the engine code. Leaving the
page with unsaved setup edits asks first (Keep editing / Discard edits). In the browser client, closing or reloading the
tab gets the browser's own prompt; the desktop app doesn't hold its window open, because Electron shows no prompt for a
cancelled unload. `apps/desktop/scripts/project-setup.test.mjs` checks both against the built renderer.

The Project dashboard's Needs you lists every effort of the project, the Team Lead included, that has an open ask, a
merge decision or a problem (a lost connection, a failed collect, a session that is gone), with its first problem; its
**Problems** count says how many have one. It says "Nothing needs you" only when no effort has either.

The Effort dashboard keeps one effort's current work, asks, unread reports, bursts, linked tickets and PRs. It links back
to its Project dashboard for shared setup; effort settings retain execution controls.

Every view reads one status per block (`engine/node/src/shared/blockStatus.ts`): the sidebar, the dashboard's Blocks table
and At a glance counts, the checkout map, the right panel's Bursts tab and the handoff. **Needs you** means an open ask
or merge decision for it is in the inbox; Rex's blocked state alone is not (the engine makes it an ask unless that
question was answered). Then **Working**, **Accepted** (the orchestrator accepted it and nothing new has happened since),
**Unfinished** (finish checks unmet), **Done** (Rex's state or a verified DONE report for the current work round), **Exited** and idle. A report stays done when its notification is read or filtered; a newer work round can invalidate that completion. **Done** counts Done
and Accepted bursts; **Live bursts** counts the rest that have not exited, a burst whose PR waits for your merge
included, and the portfolio's `live_bursts` counts the same. A block row shows its open PR only (a merged
one is under Work), and a **Changes** link points only at a block the Blocks table lists. Archive effort is an explicit action
in More actions, with the existing preview and confirmation. No completion automatically archives an effort.

The effort dashboard ends with its Handoff: the notes (newest first, add one inline) and the handoff as markdown, with
its time and a copy button. It is written when the page opens, on Regenerate and after a note, not on every Rex event (it
runs a collect); an archived effort shows its last handoff and notes, read only. The sidebar's + beside the search starts
a new effort (`new`): a name, a working directory (suggestions: where the live efforts' orchestrators, shells and services
work) and the orchestrator's harness and model, from the same list as the model picker (its marks and favourites; only
harnesses that are installed and ready, from the global settings), with an Effort where the harness has levels; nothing
picked is Claude Code on its default model. The new effort's dashboard opens.

The app runs every command without `$REX_BLOCK`, so a burst it starts records the parent it passes (`--parent`), none
by default.

Electron uses the TypeScript client SDK over the installed private relay to observe the local Board and portfolio, check and submit bursts, and look up launch receipts. The app can quit while the engine keeps running. After a reload, **Check request** looks up the saved request ID on its original host even while Rex is disconnected. If capability discovery fails before dispatch, the desktop can use the same typed operation in its installed engine.

Each desktop keeps its saved state (settings, theme, drafts, pending-burst recovery, seen markers, the setup journal)
in its profile folder under `~/Library/Application Support`: `rex-effort-mac` for the installed app and
`rex-effort-mac-dev` for a run from a checkout (`electron-vite dev` or `preview`); `REX_EFFORT_USER_DATA` names another
folder for either. One desktop runs per profile. A second desktop started on a profile already open prints why on
stderr, exits and brings the open window forward, because Chromium's Local Storage can only be opened by one process
and a second one would keep its storage in memory and lose it on quit. A checkout's desktop and the installed app can
run side by side; the second one to start finds the bridge port taken, logs it and serves its window over IPC only.

## HTTP bridge, phone and attachments

The app's main process serves its bridge over HTTP on 127.0.0.1 (`REX_EFFORT_HTTP_PORT`, default 5199).
On a desktop installation `rex-effort serve --http` starts the packaged `@effort/gateway` executable. The gateway serves the packaged renderer and connects to the local engine, starting it if needed. The gateway owns the HTTP port while the desktop continues using IPC. The `--install` and `--uninstall` flags manage the gateway launchd agent (`com.rex-effort.bridge`, log in `bridge.log`).
A browser on the gateway can open the Team Lead (`projectProvider`, `leadBinding`) and run the setup check (`setupStatus`: Rex, the engine link, GitHub and the default harness, on this host only). The Linear key, the setup terminal, dictation, file reads and live terminal control stay in the desktop app. `browserUnsupported` in `packages/gateway/src/browserRoutes.ts` lists every such method, and the shared UI says the operation is unavailable in this client instead of failing. The UI decides from the methods the client lists (`/bridge` for a browser): the renderer mounts once the client is known, and from then on `api` in `packages/ui/src/lib/bridge.ts` is the client itself, so `api.x` is undefined for a method it does not offer and every `api.x` check (and `supports()`) answers for this client. Each method the gateway leaves out is optional in the UI's `Bridge` type, which `apps/desktop/src/main/browserBridgeTypes.ts` checks at compile time, so TypeScript asks every caller to check. A caller that names what is missing uses `need("x")`, which rejects with `UnsupportedBridgeMethod`. In a browser the right panel has no Session or Changes tab and opens on Inbox, the terminal peek shows no key buttons, the composer has no attach button and refuses pasted or dropped files at once, Doctor is not offered, and Open in Rex says it works in the desktop app.

Settings are checked per key as well. `rex-effort serve --http` answers `settingsWrites: "scoped"` in `/bridge/info`: its config writes take only the keys of the scoped settings policy (`packages/ui/src/shared/settingsPolicy.ts`, the same code as the engine's `engine/node/src/shared/settingsPolicy.ts`; `apps/desktop/src/main/policyParity.test.ts` keeps them equal). `canWriteSetting()` in `packages/ui/src/lib/settingWrites.ts` reads both, so in such a browser Settings → Agents shows harness commands, flags and dialogs read-only, without add, duplicate, remove or reset, and says they change on the host. Profiles, the default profile and the checkout policy stay editable. The desktop app's own bridge omits `settingsWrites` and writes every key.
A write for an effort on another host is forwarded there and that host's policy applies, so the rule follows the
effort's host, not the client: each connection keeps the `settingsWrites` its host's `/bridge/info` gives
(`packages/gateway/src/peers.ts`, shown in its `hosts()` status), and Settings → Agents and the dashboard setup rows
ask `useCanWriteSetting(effort)`. In the desktop app, an effort on a `serve --http` host shows its harness keys
read-only; until the connections are known, nothing on another host is offered.

While this host's engine is away, the bridge says why instead of leaving a browser waiting. For the first 5 seconds after the bridge starts or loses the engine, a Board or portfolio read answers 202 (loading) and other hosts' efforts still list. After that, reads and actions that need the engine answer 503 with `code` `engine_stopped` (no engine), `rex_unavailable` (an engine that can't reach Rex) or `engine_starting`, and a message the dashboard, the sidebar and the Team Lead page all show with Retry. The bridge sends a change event when the grace ends and when the engine returns, so open screens read again by themselves. An engine that took a call and gave no answer before the deadline (frozen, asleep, overloaded), or dropped its link first, answers 503 `engine_unresponsive` (a change may have been made), and a call for an effort on another host that can't be reached answers 503 `host_unreachable` with that host's reason. The setup check's Rex link row says the engine is not running rather than pointing at Rex. `packages/gateway/src/engineAvailability.ts` holds the rule for the gateway and the desktop bridge.

For a separate installation, set `REX_EFFORT_GATEWAY_ENTRY` to the mounted `rex-effort-gateway.mjs` executable.
The desktop and standalone compatibility CLI resolve `rex-effort serve --http` and `serve --password` through
that executable. Start `rex-effort-engine serve --daemon` first. The gateway connects to
`REX_EFFORT_ENGINE_SOCKET` or `serve.sock` in Effort's state directory. Set `REX_EFFORT_WEB_ROOT` to the
web build directory containing `index.html`. The executable also accepts `--socket`, `--web-root` and
`--port`. Omit the web root to serve the API and event stream on their own. Gateway shutdown closes its
connections and leaves the engine running. The gateway reads the configured host connections and their stored
passwords. Edit these through the desktop bridge or the host configuration.

Rune can edit saved connections through its local private owner when that owner already serves
committed connections and the desktop gateway supports them. Add, Edit, and Remove require
confirmation. Edit keeps the saved bridge password when the field is blank and also offers
Forget. A changed revision sends the user back to the saved row. If the edit reply is lost, Rune
checks the original receipt on the same owner. The result refreshes the saved list, and the
gateway reconnects only the affected peer. Rune never converts legacy connection settings.


Run `node apps/web/scripts/build-isolated.mjs /path/to/empty-directory` from a checkout to build the renderer
from the web, UI, and SDK packages. Set `REX_EFFORT_WEB_ROOT` to that directory's `apps/web/dist`. The
installed-browser fixture uses this build to exercise sign-in, burst submission, and event recovery.
[Reproduce the isolated installation](../../packages/gateway/README.md#verify-an-isolated-build)

The same selection applies to `serve --http --install` and `serve --http --uninstall` on macOS.
The gateway login job stores the installed entry, socket, port and web path in the existing bridge plist.
The engine has a separate login job. [Gateway login configuration](../../packages/gateway/README.md)

The independent gateway serves the Board, archive and terminal output, scoped recorded history,
handoff, settings and notes, poll, burst preflight and submission, receipt lookup, and message sending.
Project edits and provisioning use the host selected directly in the browser. Terminal approvals and keys,
review actions, file and attachment access, dictation, host administration, and native setup use the desktop
bridge. Gateway discovery lists the methods available at each bridge, and a named peer can refuse a method
it lacks. Remote calls route by their effort and block IDs. A missing acknowledgement keeps the original
burst request ID for receipt lookup on that host. The gateway does not replay it.

A direct block link can open recorded chat on a fresh standalone gateway. For a block-only read, the gateway asks
the selected host to resolve the live block or find it in the archive. It refuses a block that matches more than
one effort on that host. A block no effort holds now, such as one in a plain Rex session, is read from the effort
whose state recorded its transcript (the engine's `transcript.resolve`, as the desktop app reads it), and a block on
the host that no effort recorded answers an empty chat, as in the desktop app.

That block-only read also watches the conversation, as the desktop app does: each later change is a `{"block":…}`
event on `GET /bridge/events`, at most one each 250 ms, and a relay passes it on. The engine keeps the 64 blocks read
last on the gateway's connection and closes those watches with it. After the engine restarts, the gateway sends the
event for each of them, so a reader reads again and is watched again. An engine without `transcript.slice` answers the
read with no watch.

On the standalone gateway, `POST /bridge/transcriptSlice` accepts
`[{"effort":"main@studio","block":"block:agent@studio"},{"limit":20}]` and `POST /bridge/capture`
accepts `[{"effort":"main@studio","block":"block:agent@studio"}]`. Both IDs select the same host.
Use this form for recorded history or saved scrollback when the owner is running and Rex's archive inventory is unavailable.
It reads once and sets no watch.
The desktop bridge uses its existing block ID calls for these reads.

`GET /bridge` lists the signed-in methods, `GET /bridge/info` reports the Effort version, password requirement
and method names, and `POST /bridge/NAME` takes arguments as a JSON array. `GET /bridge/events` streams changes
as Server-Sent Events. The independent gateway also reports its package version as `artifactVersion`.
A call about a Rex session, effort or block the host does not have answers 404 with `{"error", "code": "not_found"}`,
not 500, so a stale link reads differently from a failing engine. Asking a plain Rex session for its project
(`inspectProject`) is the same case: the session has no effort config, so it answers 404. A block id no Rex session
has reads "no Rex session has block ID", never as a session's name. The app then shows "No effort named …" with a
way home, and unknown pages, Settings sections and project links ("Project not found" for a key that names no known
project) get their own not-found pages. A `/<host>/<effort>`
link opens only when its host segment is the host its ids name (`main@studio` is studio's, `main` This Mac's): an
unconnected host shows "Host not found", and This Mac's effort under another host's name shows "Effort not found",
never that effort's page and actions.
A malformed request answers 400 with `{"error", "code": "invalid_request"}`: a body that is not JSON or not an
array of arguments, or input the engine refuses, such as a setting of the wrong type. A host that is away answers 503
(below). 500 is left for a request that failed on a host that answered.
Both bridges listen on loopback, validate Host and Origin, and require JSON for POST requests. Configure a bridge
password with `rex-effort serve --password show` or `REX_EFFORT_BRIDGE_PASSWORD`. Browser sign-in uses a
session cookie and named peers send a bearer password. The dev server proxies `/bridge` to the listening
bridge. [Gateway package](../../packages/gateway/README.md)

A browser holds one `/bridge/events` stream for all its tabs on a host, not one per tab: the bridge speaks HTTP/1.1 on
loopback, where a browser allows 6 connections per host across every tab, so a stream per tab let a few tabs hold
them all and every other request in every tab waited (EFT-287). The tabs elect a leader with a Web Lock; it holds the
stream and passes each event to the other tabs over a BroadcastChannel. When it closes, the next tab opens the stream
and every tab refetches what it shows; a visible tab takes the stream from a leader that does not answer within 1.5 s
(a suspended background tab). Where the page lacks Web Locks (plain HTTP on another name than localhost), each tab
keeps its own stream. A poll of every host (`poll` with no effort, on window focus) answers once this host is asked and
does not wait for the other hosts.

A page whose bridge does not answer, or answers with a server error, says "Can't reach Effort on this host" and keeps
trying, with "Try again now"; the app mounts once the bridge answers. A page whose origin has no bridge at all (a 404 or
the app's HTML for `/bridge`) says so. Sample data (fixtures, badged "Sample data") only shows on purpose, with `?sample`
in the address, never as a fallback. Over HTTP the bridge leaves out what needs the desktop: Keychain writes for the
Linear key and setup commands in Terminal.

The bridge serves the built renderer (the supplied web root or the desktop's `apps/desktop/out/renderer`; its own page's Origin
`http://localhost:5199` passes too): any GET outside `/bridge` is a file from it, or `index.html` for an app route like
`/local/<Effort>/<block>`. What is a file comes from the build, not from the path: a missing file is a 404 only under one
of the build's folders (`assets/`, unless the browser is opening a page there) or when the browser fetches a subresource
(`Sec-Fetch-Dest`), so `/local/v1.2` and a link with broken percent-encoding open the app. `..` and dotfiles are refused, hashed `assets/` are cached for a year, `index.html` is
revalidated. Responses over 1 KB are compressed (brotli, else gzip, when the browser accepts it); the event stream is
not. For another device, prefer it to the dev server (about 16 requests and 420 KB on first load, not 290 and 18.5 MB):
run `pnpm live` in `apps/desktop` instead of `pnpm dev`: the built app, rebuilt on every change and pull (about 1.5 s; reload
the page) and restarted when main-process code changed (`pnpm build:watch` only rebuilds, beside an app you run
yourself), then point
`tailscale serve` at the bridge port instead of the dev port, for example `tailscale serve --bg --https=8445
http://127.0.0.1:5199`. The dev server and its `/bridge` proxy stay for development (live reload).

Added to the Home Screen (iPhone: Share → Add to Home Screen; Android: Install), that URL opens as its own app: the
page links `manifest.webmanifest` (scope and start `/`, standalone) and the Effort icons from `packages/ui/public`.
A chat link to the app's own origin (a block, `?file=` included) opens in place; GitHub and other sites still open in
the browser. No service worker: offline, it shows nothing.

Files attached in a block's chat (attach button, paste, drop) are saved by the bridge's `upload` under
`~/.local/state/rex-effort/<effort>/uploads/<block-short>/<time>-<name>` (name sanitized, 25 MB each, never
overwritten; a POST body over the limit gets 413), and the message carries their absolute paths, one per line, after
the text: agents read them by path, and Claude Code attaches an image whose path is in the message. The chat shows
those lines as thumbnails (`file`, which serves only images under an `uploads` dir) and file cards.

## Dictation in the composer

**Dictation.** A mic button in the composer (and in the burst task box and the prompt editor) turns speech into text
with Whisper `small.en` on this Mac, through `transcribe-cpp` (pinned) in the app's main process. Tap to start and stop,
or hold to talk; while recording, Enter stops (it does not send) and Esc discards. The page records 16 kHz mono PCM,
cuts it at pauses (0.6 s of quiet after 2 s of speech, or at 28 s) and sends each segment to the bridge's `dictate`, so
text lands at the caret about half a second after each pause; recording stops by itself after 10 s of quiet or 5
minutes. The model is biased by a glossary the main process builds from the effort: its name, block names, branches
and repos, the `dictation_vocabulary` setting, and the files the block changed (never sent by the page). `dictate`
takes only base64 of 0.3 to 30 s of 16-bit PCM (checked before and after decoding), runs one transcription at a time
with at most 3 waiting (more: "this Mac is busy"), answers silence with nothing, and writes nothing to disk. Nothing
of the library is loaded until the first dictation (about 135 MB then), and the model is freed after 10 minutes idle.
The model file (257 MB) is downloaded once, when the button is first pressed ("Download speech model"), from a pinned
Hugging Face revision, checked against its SHA-256, to `~/.local/state/rex-effort/models/whisper-small.en-Q8_0.gguf`;
delete that file to free the space (the button then offers the download again). The button shows only where
recording can work (a secure context, so `https://*.ts.net` or localhost, with `getUserMedia`, and a bridge with
`dictate`), and says when the microphone is denied or missing, the download failed, or the Mac is busy. The Electron
window grants the microphone to its own page only, and no camera or screen capture. The operating system's own
dictation still works in every box.

A native client on this Mac (the Rune preview) uses the same transcriber through the app's private dictation helper,
`out/main/dictate-helper.js` (`dictateHelper.ts`), run as `ELECTRON_RUN_AS_NODE=1 Effort.app/Contents/MacOS/Effort
…/dictate-helper.js`. It reads one JSON request per line on stdin (`hello`, `state`, `models`, `transcribe` with the
client's PCM, glossary terms and `dictation_model`) and answers each on stdout after an `@effort-dictate ` marker. It
validates every field, logs no audio, glossary or text, and is not part of the engine's protocol. `hello` names helper
protocol 1; a client refuses any other, and an app without the helper offers no dictation to it.

## Chat

Desktop message delivery, terminal keys, prompt choices, approvals, reopen, reviews, and confirmed cleanup run through the local engine. The engine checks the exact block and current prompt or harness question before acting. The engine can preview and revalidate cleanup using its own Rex commands when the Rex event link is down. A lost delivery acknowledgement remains uncertain. Check the block before sending again. An older Node engine can use the supplied engine's pre-dispatch helper for supported checkout and harness changes. When the engine is unavailable or is another implementation, desktop shows the error instead. Operations requiring exact confirmation or delivery binding ask for a compatible engine when the current host lacks them.

A message Effort or another block typed into a block (its kickoff, a nudge, a notice, a `rex-effort send`) shows as a
labelled row, not the person's bubble: the transcript read names its sender from the effort's sent ledger (engine.md,
Sent ledger). A kickoff or handoff is folded to its first line until opened.

A file an agent names in its chat (an absolute, `~/` or cwd-relative path, in text, `inline code` or a markdown link)
is a link when it is there: the bridge's `findFiles` checks a chat's paths in one batch. A click opens it in the right
panel's File tab (a sheet on a phone; `?file=PATH` in the block's URL): markdown rendered, with a rendered / source
toggle, its relative links and images read the same way. HTML files open in an isolated preview with a source toggle. HTML fences in chat have a Preview HTML button. Inline scripts, CSS, embedded images and local downloads work. External resources and access to the Effort bridge are restricted. Truncated HTML and other text files open as highlighted source. The report in a
DONE inbox item (right panel or dashboard) and an archived block's report (its read-only chat, Settings → Archived) open
there too. The bridge's `readFile` serves only real paths (symlinks resolved) inside the block's cwd or its git
checkout (never the home folder itself), the effort's state dir and the configured prompts directory (`$REX_EFFORT_HOME/prompts`, default `~/.rex-effort/prompts`); text up to 1 MiB (cut
there, `truncated`), images as data URLs; never `.env*`, `*.pem`, `*.key`, `id_*` keys, `credentials*`, `.netrc` or
anything under `.ssh`, `.aws`, `.gnupg` or `.git` (`apps/desktop/src/main/files.ts`).

What the chat reads of a block's agent depends on its harness `kind` (the board's `harness`): one module per kind in
`engine/node/src/adapters/harness/` (`claude.ts`, `codex.ts`, `opencode.ts`, looked up in `index.ts`) says how that kind's
transcript is read into chat rows, its slash commands and its models; a function a kind does not have yet is `null`
and the block is treated as a shell there. Which kind wrote a transcript comes from its session record in effort
state (`kind`; a record without one is Claude Code's SessionStart hook's). Claude Code and Codex have a chat; opencode
has none yet.

A Codex chat is its thread's items as Codex records each one when it completes (`engine/node/src/adapters/harness/rollout.ts`):
your messages, its messages, reasoning summaries (when Codex keeps one), commands with their output and exit code, file
changes (a row per file, with its diff), MCP calls, web searches, image views (the image itself, from the rollout),
subagents started and ended, compactions, errors and interrupted turns; an exec script that ran nothing of these
(interrupted, or JavaScript only) is a row of its own. The rollout's tool-call lines repeat these for the model and are
skipped; a line or item it does not know shows raw. Not shown yet: a command while it runs (Codex writes it when it
ends), plan updates, approvals. The slash commands that open terminal controls are per kind too
(`TERMINAL_COMMANDS` in `engine/node/src/shared/effort.ts`; Codex and opencode use Claude Code's list for now).

Typing `/` at the start of a block's chat opens its harness's slash commands (arrows or tap to pick, Enter or Tab
inserts, Enter again sends; `send` types it into the block). The bridge's `commands` reads the block's foreground
process (`rex block call process`) for the folder, and for the harness when the board names none (a burst's harness
`kind`, else Rex's status, comes first). Claude Code: the built-ins that work typed in
(`engine/node/src/adapters/harnessCommands.ts`), then the skills and commands it loads: `~/.claude/{skills,commands}`,
`.claude/{skills,commands}` in the block's folder and its parents, and the enabled plugins (`installed_plugins.json`
and `enabledPlugins`, synced plugins, and any `--plugin-dir` on its command line) as `plugin:name`, each with its
SKILL.md `description`; `user-invocable: false` is left out. Codex: its 0.174.0 built-ins, then its skills as `$name`
(typed `$` opens the menu on them alone): `.agents/skills` and `.codex/skills` in the block's folder and its parents,
`~/.agents/skills`, `~/.codex/skills` and its bundled `.system` skills (`~/.codex/prompts` is gone from Codex and not
read). A shell gets none. A message you send shows in the chat the moment you press Enter, marked Sending,
then Queued until the transcript records it (mid-turn, when Claude Code takes it from its queue), and the block's row
reads Working at once; a send that fails stays with its error and Retry. Text typed into a block (a send from the app, and the engine's nudges, notices and
answers) gets its Enter at once, except in Codex: there Enter waits 300 ms, since Codex reads an Enter that follows input within
about 120 ms as a newline. A Codex block whose TUI is a client of Codex's app-server daemon (a burst started on its own
thread, above) is not typed into: a send is a `turn/start` on its recorded thread over the daemon's socket
(`engine/node/src/adapters/harness/appserver.ts`, `codexLive.ts`), which starts a turn, or joins the running one (a steer); the
TUI shows it as if typed. A slash command is still typed (it is the TUI's). The bridge's `models` says which way a block
goes (`channel`: `send` `"server"` or `"typed"`, `steer`, `approvals`, `live`; the UI reads these, never the kind), and the composer's placeholder says "to
its thread, not typed" when it is the server. The daemon not there, the thread not loaded in it (a block started the old
way, its TUI gone) or a request refused: typed, as before. Since a refused request is typed, unsent text at the block's
prompt refuses the send before the server is asked to take it. A send that got no answer in time fails with an error
instead, so it is never typed a second time. Only a thread recorded for a block of one of your efforts is ever asked.
Such a block also gets, above the composer, its approval questions as cards (a command to run, or a file change, from a
burst in an approval mode: a harness whose `thread` has `approvalPolicy: untrusted` or `on-request`; the starter's
bypass bursts never ask) with Yes / Yes, don't ask again / No, answered over the daemon (bridge `approve`); the same
question stays in its terminal, and an answer in either place closes both. And the message it is writing, as it
streams (`item/agentMessage/delta`); the settled row still comes from the rollout, and the streamed text goes when it
lands. Both are the bridge's `live` (`BlockLive`): what the daemon says now, not history; the app subscribes to a
block's thread (`thread/resume` without turns) only when the daemon already holds it, and the daemon replays a question
asked before then. A question for any thread the app did not subscribe to is never read or answered. A chat opens on its last 100 messages (the
bridge's `transcriptSlice`); scrolling up, or Earlier messages, loads the page before, and each change sends only the
messages appended or changed since. The desktop reads the transcript, tool images and session details through a
read-only process from the supplied engine. Until a chat's first messages arrive, it shows the Effort mark with a progress line, as the Terminal view does while it connects. It watches only recorded files and keeps transcript cursors for the
desktop connection. Quitting the desktop closes that reader and leaves the engine owner running. A picker or prompt
the harness shows in its terminal (`/model`, a permission question) is outside the transcript. The native local
conversation's **Terminal** view gives keyboard access to the existing Rex block. Opening it or refreshing its
stream asks the local Effort engine to verify the selected session and block. The desktop uses the authorized Rex
socket for input, output and resize. If the engine lacks native attachment support, start or update it and reopen
the view. Browser and remote views offer screen capture and navigation keys (arrows, Enter, Esc, Tab and 1–5
through `rex send-key`).

The effort's recorded actions ([Action log](engine.md#action-log)) show as cards. In the chat of the block that ran one (`by`), its card
attaches to the tool call whose run holds the action's time (from the call to its result; a call still running holds
everything after it; of parallel calls, a command before a Read), with the call itself (command and output, one click to open) under it, whatever the command
printed. An action with no such call, and in the orchestrator's chat one no block ran (the app, the Board, a plain
shell), is a card of its own at its time. One action, one card; a closed block's chat keeps its cards while the action
is among the effort's last 200. Cards: Burst started (the harness mark, name, profile, branch, and the block's
state, PR and CI as the board has them now; a click opens its chat, a closed one's from the archive; brief and report
as file links), Sent (to whom, the text clamped, a click expands it), Swept (retired / removed / kept with the reason /
forgotten), Retired, Effort archived, Note added, New effort, Done and Needs you (a block's signal: the block, its
report as a file link or its question). A signal is a card on the `rex-effort done` / `ask` call in the block's own
chat, and a card at its time in the orchestrator's; the line the engine typed there for it (exactly
`texts.notice_done` / `notice_ask` filled, `board --json`'s `notices`) is not shown again, so one signal is one card.
Any other message shows as before.

A tool result that carries an image (a Read of a .png / .jpg / .gif / .webp, an MCP screenshot) shows the file name and
size with an image mark; opened, the image itself, fit to the column, and a click shows it full size. Only a
reference comes with the transcript (`ToolImage`: tool_use id, index, media type, size): the bridge's `toolImage(block,
tool, index)` reads that one image out of the block's transcript (a closed block's too, and after the file is gone),
for a valid block id and tool id, image media types only, up to 10 MB, as a data URL.

A chat block running Claude Code or Codex has a model picker at the composer's bottom right: a chip with the current
model and effort ("Opus 5.5 · High", a bolt in fast mode) beside the harness's mark, that opens a searchable model
list (⌘1-⌘9 pick a row; each row has its harness's mark and a star), an Effort column and a Standard / Fast toggle; on a
phone it is a bottom sheet. A star makes a model a favourite (it does not pick it): once there is one, the favourites of
every harness, and the current model, are the list, and the rest folds under "All models" (closed, grouped by harness);
a search lists every match. Favourites are the global `model_favorites` setting (burst.json), so the Mac and the phone
show the same; the bridge's `favorites` reads them and `favorite(kind, model, on)` toggles one (a plain kind and model
id only). A bare `/model` or `/effort` typed in the
composer opens it instead of being sent; `/model opus` is sent as typed. A pick sends one command line through `send`:
Claude Code `/model <id>`, `/effort <level>`, `/fast on|off` (each applies without Claude Code's own picker, and Claude
Code also saves it as the default for new sessions); Codex `/model <model>`, and an effort as `/model <current model>
--reasoning=<level>` (the bridge's `effortLine`; Codex has no fast from the line). A Codex `/model` line in a TUI that is
the daemon's client changes its thread's model for the next turn, whoever sends it; there is no request that changes it
outside a turn, so a pick stays typed. The bridge's `models` answers the block's list and current choice: Claude Code's
aliases and older models (`engine/node/src/adapters/harnessModels.ts`), Codex's from the daemon's `model/list` with the
thread's model and effort now (`thread/read`) when it is the daemon's client, else from `~/.codex/models_cache.json`
and the rollout, plus the model on the block's command
line (its profile's) when the list lacks it. The current model and effort come from the transcript (Claude Code: an
assistant turn's model, what `/model`, `/effort` and `/fast` printed; Codex: the rollout's last `turn_context`), else the block's `--model` / `--effort`, else the harness's saved
defaults (`~/.claude/settings.json`, `~/.codex/config.toml`). The chip shows a pick at once and settles on what the
transcript records.

## Sidebar and right panel

The sidebar's project selector above Search uses real project identity, qualified by host. It shows one project
without a project folder level; matching project names do not merge unrelated checkouts. Duplicate names show
their host and checkout in the chooser. Other sessions and Archived remain accessible there. Rune distinguishes configured unassigned efforts from unmanaged Rex sessions, keeps their display labels, and lists ordinary shells, services and recorders by role. Each project has a
**Team lead** row: it opens the dedicated lead or starts one through the normal launch path. It is one agent leaf,
with a Bot icon, no chevron and no children. An existing ordinary effort is never promoted to lead. The selected
project shows Team lead, **Dashboard**, **Efforts**, then **Bursts** at the first depth. The two groups fold independently even
when empty. Project Bursts holds only that lead's direct bursts and their nested bursts; named efforts keep their
own orchestrator and bursts. The lead's Dashboard keeps services and other lead blocks reachable. Tiny muted
parallelograms identify real efforts, lightning identifies bursts independently of harness, and plain sessions use a
terminal mark. Group labels have no glyph.
True bursts retain the left lightning mark and show their registered effective harness as muted trailing metadata
before status. It replaces secondary profile text when known; row tooltips/accessibility labels and the existing chat
model picker expose full names. Unknown harnesses use the existing named generic mark; absent harnesses omit it.
Named efforts sit in the Efforts section, even when their title matches the project name. Click an effort title
to open its orchestrator and fold the previously selected named effort; its separate chevron expands or folds its
blocks without navigating or folding siblings. Expanded, a named effort lists its Orchestrator first, as its dashboard
does, so a new effort with only its Orchestrator never reads "No blocks"; on the Orchestrator's page that row, not the
effort's, is the current one. A newly created lead opens its orchestrator conversation directly.
A block page in a plain Rex session names the session in its header with a muted "Not an effort" note (Effort doesn't
manage it); the same goes for a block that has left such a session. Its dashboard says the same under the session's name, offers Make this an
effort, and has no Sweep, Retire, Archive effort or Effort settings. Every view takes "effort or plain session" from the
one answer the engine puts on the session's portfolio row (`effort`, read through `sessionKind` in
`packages/ui/src/lib/effortState.logic.ts`), and offers neither the effort actions nor Make this an effort until the row
is listed. Repeating registration of the same recorded Rex session returns its existing effort. The **Open** sidebar filter includes idle and unfinished bursts; **Working** focuses on the running workers and keeps the current conversation, actionable decisions and unread reports accessible. Other workers remain in the fold. The block breadcrumb (effort / parent / block)
keeps the current block whole: the effort and parent shrink first, to a few letters each, then the checkout chip and
harness name give way; each segment keeps its full name in its tooltip and accessible label
(`apps/desktop/scripts/sidebar-header.test.mjs` checks these at 1200 and 1440 px with the right panel open).
Selecting a project opens its team lead. Search narrows the chosen scope to the rows whose names contain the text,
part of a word included and case ignored: Team lead, Dashboard, efforts (by name, session or orchestrator name, so
"orch" finds an effort's Orchestrator) and bursts. It opens an effort only to show block rows that match, and shows
"No matches" when nothing does. From the search field, Enter opens the first row shown and ArrowDown moves into the
rows; ArrowDown and ArrowUp move between them, and ArrowUp from the first returns to the field
(`packages/ui/src/lib/sidebarResults.ts`). Ordering stays stable as activity changes, and following an effort link,
reloading or using Back selects its project. Sidebar shortcuts, row actions and the mobile
drawer work the same way. While the team lead opens, its page shows the Effort mark with a progress line over the
conversation. A lead Rex reports as still starting is checked again every 1.5 seconds, for up to two minutes, with
Stop waiting offered after 4 seconds. A failed lead launch leaves existing work in place and shows its reason once,
above Retry.

Sidebar actions (a ⋯ button on hover, right-click, or a long press on touch): an effort row has Open in Rex, Sweep
finished work, Make this an effort (a plain session) and Archive effort (a dry run first, uncommitted work named file by
file, then what it keeps on disk: each worktree, local and pushed branch, and the effort config; the success toast
lists each step and kept item on its own line; the bridge's `closeEffort` runs `archive`; it works on an effort whose
session is already gone too; its preview loads again when the effort's blocks, queue or checkouts change, and a
refusal or failure is said in the dialog). A new effort can't reuse an archived effort's name: the form says which archived effort
holds it and that removing its config and state folder frees it. Archived
efforts move to an Archived section at the bottom of the sidebar; expanded, an archived effort or one whose session is
gone lists its orchestrator and block chats, read only. A block row has Open in Rex, Mark read / unread, Copy block id, and
Retire (agents, recorders) or Stop (services, shells), which runs `retire BLOCK` through `closeBlock`; never on the
orchestrator. Cmd-click and shift-click select rows (Select in the Bursts menu does it on touch) for Retire and Mark
read in bulk; the Bursts menu also has Retire finished (done, no open PR) and Mark all read. The right panel's
Bursts tab shows the open burst's Config (its profile's harness command, model, finish mode, skills and prompt, its
folder, branch, brief and report; the brief and report open in the File tab) and lists the running bursts, then a Completed fold: finished ones and closed ones, a closed one opening
read-only (its transcript or saved screen and its PRs; `archived`, after which `transcript` and `capture` serve the
saved chat and screen). Settings → Archived lists every effort's closed blocks. A burst whose block was closed outside
rex-effort is listed at once. The sidebar's Bursts section folds what its Show preset leaves out under Completed
(Active) or Other (Needs you).

The right panel docks beside the chat when the row they share (the window less the sidebar, at whatever width the sidebar
is) holds the panel at its narrowest (20rem, 320 px at the default text size) and leaves the chat 27.5rem (440 px);
otherwise it is a sheet over the chat (`packages/ui/src/rightPanelLayout.ts`). The widths are in rem, as the sidebar's
and the sheet's are, so larger text (the browser's text zoom or Appearance's interface font size) moves the layout to
the sheet as a narrower window would, rather than clipping the panel's tabs; the chat header keeps the block's name
and lets the effort's name give way first. Docked, its open or closed state is remembered across reloads, as the
sidebar's is, and follows the app's other tabs. The sheet always starts closed, also when a wide window narrows into sheet mode, and opens from the
header toggle, a linked file or a Changes action. Its tabs are Base UI tabs (`components/ui/tabs.tsx`): each tab is
its own focusable button with a focus ring, Left and Right (and Home, End) move between them, and Enter or Space opens
one (`apps/desktop/scripts/right-panel.test.mjs` checks these at 1024 to 1440 px and at 375 px).

Pages that scroll in their own region (dashboards, Settings, Projects, New effort) return to where they were on Back and
Forward: the offset is kept per history entry (`hooks/useRestoredScroll.ts`). When a route change removes the focused
element (opening a project from the Projects list), focus moves to the new page's main region rather than the top of
the app (`lib/routeFocus.ts`). Every page names itself in the window title ("Projects", "New effort", "Agents ·
Settings", "Team Lead · <project>"). `apps/desktop/scripts/navigation-followups.test.mjs` checks these, 200 % text and
long names on the not-found page.

Every modal popup (dialogs, sheets such as the phone sidebar and the right panel, the command palette, Settings) is
built on one render (`renderModalPopup` in `components/ui/dialog.tsx`): it sets `aria-modal`, and the app behind it
(`#root`) is inert while it is open (`lib/appInert.ts`), so focus cannot reach the page behind by any route. Closing it
returns focus to the control that opened it. On the dashboards, a name cut short with "…" carries its full text as a
tooltip. `apps/desktop/scripts/modal-focus-names.test.mjs` checks both at 375 and 1440 px.

The right panel opens on its Session tab: the open block's current harness session, read only from that harness's own
records (the bridge's `session`, from the transcript the block's record names, read incrementally beside the chat).
It shows the model, the context in use (with the window when the harness gives it: Codex always, Claude Code once
`/context` has printed it) and the compactions; the tokens the session spent (Claude Code: input, cache read, cache
write, output; Codex: input with cached, output with reasoning); the account's limits, labelled as the whole account's
and shared with every session of that harness, with when and which session reported them (Codex: its newest
same-account rollout; a window whose reset has passed shows as reset, not stale; Claude Code writes its limits to no file,
so the tab says "Not recorded" and shows a rate-limit message until a turn runs again); and the subagents the session
started (Claude Code's `subagents/*.meta.json`, running until `finished`; Codex's `SubAgentActivity` items), running
first, finished ones folded. A value the harness did not record shows as not recorded, never 0. The tab the human picks
becomes that effort's default (a block's Changes does not); a closed block still opens on Changes.

## Changes and Jujutsu patches

In the project dashboard, **Recorded Jujutsu changes** enables reading recorded patches for local workspaces
owned by that project. The project setting `jj_enabled` defaults to false. Use
`project-config --update '{"jj_enabled":"true"}'` to enable it from the CLI. In Changes, select **Recorded @**
to compare the workspace’s recorded commit with its parents. Colocated workspaces open on **Live files**. Reads use
`jj --at-op=@ --ignore-working-copy`, so edits appear after jj snapshots them. With multiple operation heads,
Changes reports the ambiguity and leaves the heads intact. Secondary workspaces show their own change
and share their primary project by default. Workspaces with separately saved project settings keep their owners.
Use `burst --dir` to select an existing jj workspace.

In a Git checkout, including a colocated jj workspace, the right panel's Changes tab lists what the block changed, with +/-
counts and the number of files on the tab: its branch against the merge-base with the default branch's remote
(`origin/HEAD`, else `origin/main` or `master`), plus uncommitted and untracked files. A file's row opens its diff in
place in t3code's diff viewer (Pierre), unified or split, with a wrap toggle; one button expands or collapses every
file; the filter takes files to include and to exclude as VS Code's search does (comma-separated; plain text found
anywhere in the path, or globs: `*.ts`, `src/**`, `*.{md,py}`; exclude wins; kept across blocks and reloads). It
refreshes on the block's change events. In an open patch, Tab enters each diff column. Use the arrows to read adjacent lines or Page Up and Page Down to move between hunks. Refresh keeps keyboard focus on the line being read. Switching sources preserves the matching statement as the next keyboard entry. The bridge's `diff`
takes an effort and a block id, plus an optional recorded-source flag and runs read-only git (`GIT_OPTIONAL_LOCKS=0`) in the block's folder as collected;
a file's patch is cut at 3000 lines and the whole diff at 3 MiB, the counts stay complete. A closed burst whose
worktree is gone shows its PR's diff (`gh pr diff`, cached). A PR row and a MERGE item have a Changes action that opens
the owning block's chat on that tab (`?panel=changes`); a closed block's chat now has the right panel too.

## Notifications

Notifications (Settings → Notifications, this device): when an inbox item appears that was not there before, the app
shows a system notification: ASK (the block's name, the question), DONE (its name, the done line), MERGE (the PR's
number, its title). A click brings the window up and opens the block's chat, or the effort's dashboard for MERGE.
Never for items already there when the app starts (nor for an effort's first loaded inbox), once per item (id and
text, so a block asking a new question notifies again; for MERGE also the PR's head commit, so a ready PR that comes
back ready after a push notifies again, while the same head after a failed collect does not), and not for the chat (or, for MERGE, the dashboard) on screen
in the focused window. Each kind can be turned off, and Send a test shows one. The input is the portfolio the sidebar
already holds (`inbox` per effort, kept current by serve's `{summary}` patches): no polling of its own, so an item
shows as soon as serve sees it. The dock badge
(desktop) and the tab title (`(3) …`) count Needs you across efforts. The desktop app shows native notifications from
its main process, which say why when macOS refuses (Send a test prints it: allow the app, Electron in development, in
System Settings → Notifications); a browser uses the Web Notifications API, asking for permission only from the
Settings switch, never on load. iOS Safari notifies only from a web app added to the Home Screen (Share → Add to Home
Screen) and opened from there; there is no push, so only while the app is open.

## Chat and terminal

Effort reads Claude Code and Codex transcripts into a chat view, including tool activity and recorded output. The Session panel shows context usage, tokens, compactions, and native subagents where the harness records them. The Changes panel shows branch changes alongside uncommitted and untracked files.

On this Mac, switch a live conversation between **Chat** and **Terminal** to use the existing local Rex block. The full Rex grid fits beside open panels. Selecting Terminal focuses the fitted block for typing or pasting. Returning to a saved Terminal view keeps focus on your current control until you enter the terminal. Shift+Tab returns to the view controls. Reconnect restores the current screen after a disconnect. Browser and remote views retain screen capture and navigation keys. **Open in Rex** selects the block in a connected Rex app and requires Remote Control. Runnable shell snippets can start in a **new shell block in the agent’s directory**, so you can run a command beside the agent.

Open a linked HTML file in chat to interact with it in the File panel. For an HTML code block, select **Preview HTML**. Self-contained artifacts can run inline JavaScript and offer downloads.

## Dictation

Use the microphone in the composer or a form that supports dictation. Settings → Voice sets the transcription model
for all efforts on the Mac hosting Effort.

| Global setting in `~/.rex-effort/burst.json` | Purpose |
| --- | --- |
| `dictation_model` | `"whisper"` (default) runs Whisper small.en through transcribe.cpp. `"ollama/<name>:<tag>"` uses a locally installed Ollama model with audio input. |

The default model can be downloaded explicitly through the microphone button and works offline once installed.
For Ollama, run version 0.40 or later on `127.0.0.1:11434`. **Refresh models** checks installed models for audio input.
Effort sends audio to the chosen local model, and reports when that model or its server is unavailable. Use Settings → Voice
to switch back to Whisper. Ollama model downloads are managed separately in Ollama.

## Desktop setup and project recovery

Desktop setup uses the existing public engine SDK connection for project inspection, effort creation, lead recovery, prompt edits, notes and scoped preferences. The native picker still grants one exact folder, and Git initialization still requires the native confirmation for that project. Connection trust settings and custom harness command templates use their existing compatibility paths.

The desktop keeps the original request ID when a setup or note reply is lost. Retry the same selection to resume its receipt. The desktop journal holds only request IDs and fingerprints in the app's data directory. It retains those IDs across an app restart and clears them after confirmation. The engine checks project ownership and the original inputs before committing changes.

## Live Rex check: the app with the engine stopped

`apps/desktop/scripts/live-rex-check.mjs` checks, against your real Rex session, that the desktop and the browser
fail cleanly while the engine is stopped and recover when it starts. It needs macOS, Node 24, Rex open with an effort
in it, and the Effort app quit, along with any desktop run from a checkout (`electron-vite preview` or `dev`). Agents'
block supervisors, which run the app's executable as Node, may keep running. Quit those apps before the run, never
during it: a checkout's desktop and the check's own desktop are both called Electron in the app switcher and the Dock,
so a Quit meant for one can close the other.
From a checkout:

    for d in packages/client-ts packages/ui apps/desktop; do pnpm --dir $d install --frozen-lockfile; done
    pnpm --dir apps/desktop build && pnpm --dir apps/desktop build:gateway
    node apps/desktop/scripts/live-rex-check.mjs --effort NAME

Use pnpm 10, as CI does (`npx -y pnpm@10.26.2` in place of `pnpm`): pnpm 11 no longer reads `pnpm.onlyBuiltDependencies`,
so it stops the install before Electron's download runs. Without `--effort` the check uses the first live effort the
desktop lists.

It opens this checkout's desktop under Playwright (`--app /Applications/Effort.app` checks an installed app instead)
and gives it a wrapper as `REX_EFFORT_ENGINE_EXECUTABLE` and a logging `rex` first on its `PATH`. With the engine up it
reads the Board and a block's screen from the desktop, the browser bridge the desktop serves and a standalone gateway
attached to the same socket. A screen read that fails here is not judged later, so bad input cannot pass for a refusal. It then stops the owner with `SIGTERM`. While a down flag exists the wrapper turns the desktop's
`serve --connect` into `serve --connect-only`, so its reconnect cannot start a new owner. Agents' `rex-effort` calls and
hooks also start an owner on demand, so the check queues a blocking `flock` on `serve.lock` before the owner exits and
holds it for the window. Those calls wait or fail for that time. Before each down-window action it pings the socket and
stops, sending nothing more, if an engine answers. From each surface it saves
`nudge_after` at its current value, sends a burst and reads a block's screen. Each must fail cleanly: an error, or a
burst receipt with `phase: "failed"`. An error that says the client itself is gone (Playwright's "Target page, context
or browser has been closed", or "fetch failed" from a bridge nobody serves) is not a refusal and fails. It also opens the block view and saves a screenshot. Every engine command other
than `serve` is a private helper and fails the check, as does a desktop call to `rex capture` or `rex events`, or
any such process in `ps` that descends from the check's desktop or gateway. One from another client (an older gateway
left running, say) is listed as a note with its parents, not failed. The Setup probe's `rex session list` and opening a block in Rex stay native and are
only listed in the report. If anything else starts an engine during the window (another
Effort client, or an agent's `rex-effort` call that starts one), the result is inconclusive.

It then removes the flag and checks that the desktop's reconnect starts the engine and every surface reloads the Board.
It checks that no burst from the down window has a receipt and that the setting has not changed. Each surface must
then save the setting and pass a burst check; a write the new engine answers as busy is retried for up to a minute. It removes the override if the setting was not already set for the
effort, including when the run stops early. `--launch` also starts one real burst from the desktop and one from the browser. A launchd agent
(`com.rex-effort.serve`) is unloaded for the run and loaded again afterwards. The check stops the engine its desktop started
and leaves any other owner running. It sends `SIGKILL` to an engine that is still alive 12 s after `SIGTERM`, because an
engine with leftover workflow workers removes its socket but keeps `serve.lock`, and then no engine can start. It writes `report.json` with every engine and `rex` invocation, and the
screenshots, to `./live-rex-check-<time>` (`--out DIR`). The desktop's stdout and stderr go to `desktop.log` in the same
folder, each line stamped, ending with its exit code or signal; `report.json` names the file and the exit under
`desktop`. If the check's desktop exits before the check closes it, the run fails with "the desktop closed" and how:
exit code 0 means something quit it (Cmd+Q, the app switcher, the Dock or a Quit AppleEvent), a signal means it was
killed, and any other code means it failed. Without a desktop nothing starts the engine again, so the run stops there
instead of waiting for the engine. It exits with 0 when every check passes, 1 when a check fails or the desktop
closed, and 2 when the result is inconclusive.
