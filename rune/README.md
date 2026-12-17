# Effort for Rune

This standalone development shell lives in one Cargo package. Rune launches its native window or replays headless input using the same application state and view.

## Run on Apple Silicon

Use an Apple Silicon Mac with Xcode Command Line Tools (`xcode-select --install` if needed) and [rustup](https://rustup.rs/). From a fresh Effort checkout, run:

```sh
cd rune
cargo run --locked
```

A window titled **Effort** opens with the sidebar and conversation, filled from the shared navigation fixture (`tests/fixtures/rune/navigation/worker-navigation.json`). Press Tab to reach the sidebar, Up and Down to move between sessions and workers on every host, and Return to open one. Drafts and transcript scroll positions stay with each worker on its own host. Sweep and Archive effort are in each effort row's actions menu, as in Effort. This fixture mode has no engine: Send, Sweep, Archive effort and Make this an effort are shown with their targets but are unavailable, so nothing is ever sent. Chrome Effort draws but this build does not connect (search, the setup guide, the inbox filters) is drawn, disabled and described as not connected. Settings opens, and without an engine it says nothing is read or saved. The workspace panel works locally: its toggle docks or hides it in a wide window and opens it as a sheet in a narrow one, and its Session, Inbox, Work, Blocks and Bursts tabs show what Effort shows for this fixture. The harness, checkout and model shown for each fixture worker are the renderer's sample adapter values, kept to the workers the fixture names; any other target shows none.

Run Cargo commands from `rune/` so rustup reads the pinned toolchain. The first build downloads the Rust toolchain, Rune, and other locked dependencies. Cargo resolves Rune's workspace companion crates from the same Git revision as the direct dependency.

## Links, Back and text size

`src/route.rs` reads Effort's links, `/$host/$effort[/$block]`, as the renderer does (`linkNotFound.logic.ts`). Each segment is percent-decoded whole, so a dotted name (`v1.2`) or an ID with `:`, `@` or `/` stays one ID. An ID whose `@host` suffix names a configured connection belongs to that host, as the gateway routes it, and the link's host segment must agree. `Shell::follow(link)` is the entry point for links inside the app; the app registers no URL scheme, as Electron registers none. A link opens nothing, selects no row and reads nothing on any host when:

| Link | Shown |
| --- | --- |
| A host with no connection (`/otherhost/atlas`), even with a local `atlas` | `host-not-found` |
| A segment no connection can have (`/LOCAL/atlas`) | `host-not-found` |
| IDs of another host (`/local/atlas@studio`, `/studio/atlas`) | `host-mismatch` |
| Not `/$host/$effort[/$block]`, or broken encoding (`/local/%ZZ`) | `page-not-found` |

A host that is configured but not answering shows `host-unavailable`, and the window opens the link once the host returns. A session or worker is identified by the engine's ID, never its name, so a rename keeps its row selected and its draft.

**Go back** and **Go forward** sit beside the wordmark, as in Electron, and ⌘[ and ⌘] (or a Back key) do the same. Every open (a row, an Inbox report, a link) is an entry. Back reopens the previous entry by identity, so a worker that has gone shows `worker-not-found`. It puts the sidebar's scroll back and returns focus to the control that had it when the entry was left, which is the row a keyboard opened. Each transcript keeps its own scroll, as before.

A session's folder opens and closes from its chevron, or with Left and Right on its row (the sidebar's arrow keys move between rows, so the chevron is not in their order). Closed, it shows its questions waiting, else its count of blocks. A live window's folders start closed, as the renderer's do, and a link or an open reveals only its own folder. The fixture's scenes keep every folder open.

A live window reads no harness session, so its workspace panel has no Session tab and opens on Inbox, as a browser on the gateway does (`offeredTab`).

The workspace panel's tabs are a tab list: Tab reaches the open tab, Left and Right (and Home and End) move between tabs and wrap, and Return or Space opens one, as Base UI's tabs do.

⌘=, ⌘− and ⌘0 zoom the window as Electron's View menu does: a factor of 1.2 per half step, from 25 % to 500 %. The zoom is multiplied by the system text size (`RUNE_TEXT_SCALE` sets it for headless runs). The window lays out in fewer points, so at 200 % text a 1440-point window docks no panel and opens it as a sheet, as the renderer's rem layout does. The sidebar is as wide as Electron's on macOS (`threadSidebarWidth.ts`): its minimum fits the brand row Electron lays out beside the traffic lights, 272 points, which is over the 256 default, so it starts at 272 at every width and text size. Rune's native title bar keeps the traffic lights out of the sidebar, but the main pane, and the terminal in it, are as wide as Electron's. The block's title keeps its whole name while the harness name and checkout chip give way. Below 768 points (1216 at 200 %), the sidebar is a drawer, as the renderer's `max-width: 767px` sheet: closed, its toggle stays at the top left and the header starts clear of it. The toggle is Electron's `--workspace-titlebar-control-size`: 28 points at x10 from 640 laid-out points (`sm`), 32 at x8 below; Electron draws it at x90, past the traffic lights in its content view, where Rune's native title bar keeps them. Open, it covers the window but 12 points, with its toggle focused and without the wordmark and history buttons, as Electron's. Escape, a press outside, the toggle, ⌘B, opening a row and Settings close it, and focus goes back to the toggle. In a wider window the toggle and ⌘B collapse the sidebar out of the row and bring it back; focus that was in it moves to the toggle. The rail on the sidebar's right edge (`sidebar-rail`, Electron's `SidebarRail`) resizes it: a drag sets the width between the minimum and what leaves the conversation 640 points, and a double-click resets it to the default. A drag almost to the window's edge (under a quarter of the minimum) draws the sidebar out of the row and collapses it on release. Escape during a drag puts the width back. As in Electron, the rail is not a Tab stop; focused by a press or by assistive technology, Left and Right step it 16 points, Home and End go to the bounds and Return resets it, and its increment, decrement, set value and **Reset sidebar width** actions do the same. A chosen width is kept when the window narrows, and is drawn within each window's bounds. A connected window saves the wide window's width and collapse in `sidebar.json` in its state folder (`EFFORT_RUNE_STATE`, as for the Inbox marks), under Electron's `localStorage` keys (`chat_thread_sidebar_open`, `chat_thread_sidebar_width`), and the next launch restores them. A missing or unreadable file keeps the defaults. The fixture keeps no state, so its sidebar starts open at the default, like the zoom. The drawer starts closed in both and is never saved, and it has no rail. `scripts/sidebar/pair.mjs` replays the rail, the toggle, ⌘B and a relaunch in a disposable Electron and the bare Rune binary on a dogfood stage (`scripts/dogfood/stage.sh`), and logs each step's rects and saved state from both.


```sh
EFFORT_RUNE_ENGINE=installed cargo run --locked
```

The window then starts empty and reads this Mac's owner through `rex-effort-engine serve --connect`, which starts the owner when none is running. From a checkout it picks the executable as the desktop does: `REX_EFFORT_ENGINE_EXECUTABLE`, then `REX_EFFORT_ENGINE_ENTRY` (run with `node`), then `rex-effort-engine` on `PATH`. The window reads, and it sends two kinds of write: a message from the composer (`block.send`, see **Answer a worker**) and the settings in **Settings and project setup**. Every other mutating control stays unavailable.

`src/engine/` holds the protocol and one relay per host, and `src/live.rs` applies its updates to the window. A reply is applied only if nothing newer asked for the same thing, and a conversation only if the current selection asked for it. A host that goes away shows `host-unavailable` and is read again when the relay reconnects. Worker rows update from ordered Board patches. Rune keeps the last Board while fetching a fresh snapshot after a gap or reconnect. A reply can establish a new engine epoch, and subsequent frames from a retired epoch are discarded.

Limits of this stage:

- Only this Mac (`local`) is connected.
- The workspace panel lists the effort's workers under Bursts. Its other tabs and burst details say they are not read yet, and the harness, checkout and model labels are not shown.
- A conversation shows the latest 100 messages. Your messages are right-aligned bubbles and messages from Effort or another worker are attributed cards, as in the renderer; the worker's own lines are drawn like a reply.
- A worker with nothing to show as a conversation shows its terminal instead, as the renderer's `BlockScreen` does. That means a block that is not an agent or orchestrator, or an agent with no transcript that has said nothing. Rune shows its state, role and folder, then the last 400 lines of its screen, read-only. A block whose role the engine does not give keeps its conversation. The screen comes from the desktop's read (`screen`, 64 KiB, for that block only). It is read again every 250 ms while the window shows it (every second while the window is hidden), one read at a time, and a read that comes back after the selection moved is dropped. A failed read keeps the last screen with the error above it. A host that does not offer `screen` is asked once per selection. Its ports and the saved screen of an archived block are not shown.
- A request has no timeout: a silent owner leaves a view empty until it is selected again.
- The mic dictates with the installed Effort app's own transcriber (EFT-375). Rune records the microphone at 16 kHz (`AudioInputStream`, rune's `macos-media` feature), cuts segments at pauses as the renderer does, and sends each one to the app's private dictation helper (`Effort.app/Contents/Resources/app/out/main/dictate-helper.js`, run by the app's own runtime; see `apps/desktop/src/main/dictateHelper.ts`). So the model file, its download, the glossary, the queue and the Ollama choice are the desktop's. The effort's `dictation_model` and `dictation_vocabulary` come from its `settings` on its host, and the glossary from its Board and the open worker's changes. The mic shows only when the first `Effort.app` in `~/Applications` then `/Applications` (or `EFFORT_RUNE_APPS`) is the desktop's identity, has the helper, and answers `hello` with helper protocol 1. An older app (none, or before the helper shipped) or another protocol shows no mic, and the composer works as before. Text lands at the caret of the draft it was recorded for. Opening another worker or pressing Esc lets the microphone go and drops what is still coming, so a late answer never reaches another draft or a later visit to the same one. Return stops the recording and sends nothing. The microphone is opt-in: the first press asks macOS. While macOS asks, the mic says `Waiting for microphone access` (not checked, no timer); Return sends nothing then, and a press or Esc cancels. A refusal (or a build without the audio-input entitlement) shows `Cannot record` with the reason, records nothing and keeps the draft. As the renderer's, a mouse press held over 300 ms talks until release, a tap starts and the next tap stops, and the keyboard's and accessibility's press toggles (`Tx::press_activation` tells a mouse release from them). The fixture still draws the mic, not connected, as the fixture renderer does.
- The preview's Info.plist carries the desktop's microphone text ("Effort uses the microphone when you dictate a message."), so macOS can ask. Signing it with the `com.apple.security.device.audio-input` entitlement that the hardened runtime requires, and promoting such a build, are the release owner's: `scripts/preview/package.sh` signs without it. Until then a packaged preview's mic takes the refused path above and records nothing. Native proof runs a disposable test-signed copy that has the entitlement.

`tests/live_relay.rs` and `shows_one_live_worker_in_the_window` in `src/tests.rs` are ignored by default. They check one real worker against a private Effort stage; the header of `live_relay.rs` says how to run them.

## The effort dashboard

Opening a session from the sidebar (its row, `session:HOST:SESSION`) shows its dashboard, as the renderer's `/$host/$effort` route shows `EffortDashboard`. `src/dashboard/` holds it: `home.rs` reads one effort's Board, `map.rs` ports `shared/checkoutMap.ts`, `archive.rs` binds Archive effort to its preview, and `view.rs` draws the page.

- The header shows the session's label / **Dashboard**, then Sweep, Retire, Burst and More actions. Sweep, Retire and Archive effort are an effort's only: a plain Rex session offers none of them and says "Not an effort" (EFT-318). A link that resolves to nothing shows no page and offers no action (EFT-317).
- **At a glance** counts Working, Needs you, Done, Ready to merge and Live bursts from each block's one status, and says who acts for the effort (Engine).
- **Checkouts** is the checkout map of every live effort of the project on that host, or only this effort's (**This effort**). A lane is one checkout on one host. Its description names the efforts that know it and the one whose burst made it. Another effort's worktree (`elsewhere` in this effort's Board) is that effort's lane, even when a closed burst of this effort made it. Agent dots carry their own effort and host. Finished checkouts (PR merged or closed, nobody working) fold under their parent.
- **Archive effort** (More actions) shows the engine's preview: what it does, then what it leaves on disk. Confirming may send only `upkeep.apply` for the previewed effort and host, with the `expected` resources the preview listed. Once the effort's blocks, queue or checkouts change, the preview confirms nothing until it is read again. The engine leaves other efforts' worktrees out of the preview and refuses stale resources.

The fixture (`tests/fixtures/rune/dashboard/shared-checkout.json`) adds Boards for the navigation fixture's sessions: Atlas and Beacon on this Mac share `/r/app`. Atlas has a closed burst's merged worktree and a worktree its closed burst made that Beacon now works in. Beacon is read as Atlas's project sibling, as the renderer reads it from the portfolio, and is not in the sidebar.

Limits of this stage: confirming Archive, Sweep, Retire, Burst, lane actions and agent dots are unavailable, so nothing is sent. With the installed engine the map shows the open effort's checkouts and those of every live effort with the same portfolio `projectKey` on that host. Archive effort reads `upkeep.preview` (`close`) from the effort's own host; when the Board changes under an open preview it says the preview is stale and reads it again, as the renderer does. The Inbox, Blocks, Work, Services, Setup and Handoff sections, Last activity, the project dashboard and the closed-effort page are not ported yet.

## Changes

A live window's workspace panel adds **Changes** after Bursts, as `ChatRightPanel` does, once the open worker's `block.diff` names a source or a Jujutsu project. `src/changes/` holds it. The engine attributes and computes the diff; a configured host is asked through its relay as the desktop's `diff` call. The window reads it when the worker is opened, when that worker's board row or host changes, when the tab is opened and when the comparison changes. A reply is shown only for the worker and comparison now asked for.

As in Effort, a Changes pick belongs to that worker: opening another worker returns to Session.

It draws the renderer's source row (**Live files** / **Recorded @**), file count and totals, expand or collapse all, the include / exclude file filter, unified or split layout, line wrapping, and each file's hunks. Tab enters each diff column, the arrows move by line and Page Up and Page Down by hunk. Every line the engine sends is drawn; `truncated` is the engine's (3,000 lines of whole hunks a file).

Not as in Effort: no syntax or word highlighting; the filter is not kept across launches; **Jujutsu setup** is drawn and not connected; a deleted file's name is not struck through; the tab is not re-read when the window regains focus; rows are not windowed, so a full-size file is slow to draw.

## Answer a worker

A worker's status comes from the engine's Board as in the renderer's `blockStatus`: **Needs you** while the Inbox holds an unconfirmed question from it, then Working, Accepted, Unfinished, Done, Exited and Idle. The sidebar row, its pill, the Bursts row and the Inbox agree because they read the same rows. The conversation's status line shows the block's own Rex state, as the renderer's header does.

- **Inbox** (workspace panel) lists Questions, Merge decisions and Completion reports with the renderer's Read status, Archive status and Notification type filters. Mark read/unread and Archive/Restore are marks on this Mac only. They never answer a question: a question stays **Needs you** until the engine reports it resolved, which it does when the worker signals again. Viewing a worker reads its completion reports, also those that arrive while it is open, never its questions. After you send to a worker, its row shows Working for up to a minute, until Rex reports something newer, as the renderer's row does. The marks file holds SHA-256 digests of the renderer's `notificationKey` (host, effort, kind, ID, block, generation, text), so no question or report text is written.
- **Code blocks**: a fenced block in a message (three or more backticks or tildes; one still open at the end runs to the end, as a streaming reply's does) is drawn in the renderer's `MarkdownCodeBlock` frame with its language. **Wrap lines** toggles wrapping (on by default; off, the block scrolls sideways) for that block in this window only, until another worker is opened (blocks open wrapped again, as the renderer's component state does), and **Copy code** copies its code without the final newline and shows **Copied** for 1.2 s. Each block is keyed by the engine's message ID and its place among that message's fences, `code-block:<host>:<effort>:<worker>:message:<id>:<n>` (its buttons add `:wrap` and `:copy`), so its state stays with it as earlier rows load or drop; a fixture line, which has no ID, uses `…:row:<row>:<n>`. Copy writes what the renderer's Markdown parser gives: each line without the fence's indentation, line endings as written, the last one dropped. Nothing runs what a block shows. A message with no fence is drawn as before, verbatim. Not drawn yet: highlighting, Run in a new shell block, HTML preview, Markdown in the text around blocks, tool rows, and the saved monospace size (13 px is used).
  `scripts/code-block/` checks this against the packaged renderer: `stage.sh /abs/Effort.app` starts a private Rex server and owner on host `local` with Workers A and B, each binding a synthetic transcript with fenced blocks, and keeps a test-bundle clone of the app. `pair.mjs` opens that Electron (private profile, over CDP, never port 5199) and the bare Rune binary side by side in lockstep, compares each block's code, language, wrap state, buttons and their place, presses Wrap lines in both, and writes Rune's PID and the host-scoped Wrap and Copy IDs for a trusted AX collector, with Electron's same buttons from its accessibility tree. It records both and joins them into one side-by-side video on a shared clock. Copy code is pressed only with `CODE_COPY=1`, which snapshots the pasteboard into the 0700 stage and restores it after, also on failure.
- **Composer**: Return sends and Shift+Return starts a new line. The draft belongs to that worker on that host, and it is cleared only once the write is accepted for dispatch; focus stays in the field.
- After a send the message shows as a pending bubble with **Sending…**. Once the owner confirms it, the bubble leaves when the conversation records the message, or at once for a worker shown by its screen. The screen's text never confirms a send. If the reply is lost, the bubble stays with **Delivery not confirmed** and a **Dismiss** button. Nothing is sent again by itself. Sending the same text to that worker is refused until the notice is dismissed, because the first one may have arrived. **Dismiss** forgets the notice and sends nothing.
- **Attach files** (the paperclip, for a worker on this Mac only) opens the system's Open panel; Cancel changes nothing and the caret goes back to the draft. Each file is listed under the draft with its size and a **Remove** button, and files over 25 MB are refused as they are picked. A send copies each file, as the desktop's upload does, into `<rex-effort state>/<effort>/uploads/<block>/` (`$REX_EFFORT_STATE`, else `~/.local/state/rex-effort`), and the message carries each copy's path on its own line after the text. A file that is gone or unreadable by then refuses that send by name and keeps the draft and its files; a retried send reuses the copies it already made.
- **Notifications**: a new question, merge decision or completion report posts a macOS notification, as the desktop's `inboxNotes` decides: an effort's first Board read only seeds what is already there, an item notifies once per host, effort, ID and text, and nothing is posted for what the visible window has open. Clicking it brings the window forward and opens that worker (an effort for a merge decision) on that host. Only a bundled `.app` can post (the installable preview); macOS asks for permission once a run, at the first notification. Until it is allowed, up to 32 notifications wait for up to 5 minutes each. macOS reads `Denied` while the prompt is still up, so a denial drops them only once the request has answered and `Denied` is still read 10 seconds later. Just before posting, one is dropped if its host is disconnected, its item has left the inbox or changed, or the visible window has its target open. The request's answer and each change in the permission status read are one line on stderr, with the time in epoch milliseconds. Its ID is a digest, so no question text is an identifier. A merge decision's PR head is not read yet, so a push to a PR that stays ready does not notify again.
- State lives in `$EFFORT_RUNE_STATE`, else `~/Library/Application Support/com.connorbell133.effort.rune-preview` for the installed preview and `~/Library/Application Support/Effort Rune` from a checkout: `requests.json` (the write journal) and `inbox.json` (the marks), both mode 0600. Both are written on background threads, so no key or button handler waits on the disk.

`needs_you_answer_and_a_lost_acknowledgement_agree_everywhere` in `src/tests.rs` replays `tests/fixtures/rune/operator/needs-you-replay.json` (running, question, answer, failed startup) through a real relay process that dies after the engine has taken the first send. `scripts/operator/` runs the same flow live against a private owner and a disposable Rex worker: `stage.sh` builds the stage, `live.mjs` drives a background Rune window through its inspector (no global focus, no clipboard), `drop-ack.py` drops the first `block.send` reply after the owner answered it, and `reference.mjs` drives the same renderer in headless Chromium through a private gateway for comparison.

`scripts/notify/run.sh` checks notifications live on a Mac, with a person who agrees to answer one permission prompt. It wraps a Rune binary in a throwaway `.app` with an ID used by that run only, in its own folder under `~/Library/Caches`, and opens it with `open -n` against a private stage (`stage.sh`). macOS refuses notification permission, without a prompt, to an app it cannot find through LaunchServices, so an app under `/tmp` or one started by running its executable never prompts. The run clicks nothing. It reports the prompt from usernoted's own log, and after Allow the worker asks a second question; a person clicks that banner, and the run passes when it opens exactly that worker. With `NOTIFY_FIRST_ONLY=1` nothing is answered and the first question's banner is the one to prove and click. On exit it unregisters the app, removes only its own folder, and names any Notification settings entry a person must remove by hand.

## Live terminal

A worker on this Mac that has not exited gets ChatView's **Conversation view** toggle in its header, after Open in Rex: **Chat** and **Terminal**, as Electron offers them (`nativeTerminal`); the composer's peek is then not drawn. Terminal is enabled only while this Mac's engine is connected to Rex and advertises `terminal.attach`, and the app has its helper. Otherwise its description ends with why (`Unavailable: …`). While shown it says whether it is attached, connecting, or disconnected and why. Other hosts and the fixture keep the disabled peek.

Terminal covers the conversation and its composer with Electron's `LiveTerminal` (status line, `Shift + Tab to controls`, the Ghostty cell grid). Each open starts `scripts/terminal/bridge.mjs` with a fresh token for the exact host, effort and block. The owner resolves the effort's Rex session, which stays pinned for that attachment. Its owner is the one this window reads, run with the window's own relay argv. Rune draws nothing until the helper reports the same target. The choice is kept per worker for the window's life: opening another worker retires the attachment and its queued input. Returning to a worker whose terminal was chosen attaches afresh without taking focus or sending anything. **Chat** retires the attachment and returns the caret to that worker's own draft. A failure, a host that loses Rex, or an owner that goes away ends the attachment with the reason and a **Reconnect** button. Nothing attaches again by itself, even once the host is back. A paste or keystroke whose acknowledgement was lost is never sent again. `src/terminal/core.rs` is the attachment and grid, shared with the `rex-terminal` example; `src/terminal/mod.rs` decides what the toggle offers and keeps the attachment on the open worker.

From a checkout Node runs the helper, which needs `packages/ui` and `apps/desktop` installed and `packages/client-ts` built (`scripts/terminal/README.md`). The preview bundles it with Ghostty's wasm in `Resources/terminal/` (`scripts/terminal/bundle.mjs`), run by the installed Effort app's runtime as it runs `host-relay.mjs`. A preview without those files, or with no Effort app, describes Terminal as unavailable. `src/terminal/tests.rs` drives the toggle and the attachment by accessibility ID against a stand-in host and helper, including a host that goes away and returns. `scripts/terminal/packaged.mjs` runs the packaged preview against two disposable Rex workers and a real owner restart.

## Settings and project setup

The sidebar's Settings button opens Settings as the renderer's modal route does (`_chat.settings.tsx` in `AppRouteModal`, EFT-381), on the open effort or else the first effort. The modal opens over an empty inset, behind a `dialog-backdrop` (the background at 60 %, 64 % dark, over a 4-point blur). It is inset 40 points from the window from 1024 laid-out points (`lg`) and 24 from 640 (`sm`), at most 1280 × 960, with a 16-point radius, a border and `shadow-2xl/40`. Below 640 it fills the window without them. Rune's native title bar holds the traffic lights, so the modal clears no title bar strip, as in the browser. Inside are the section nav (240 points, 56 with icons only below 768), a 48-point header with the breadcrumb (**Settings / Agents**) and **Close**, and the page. Agents is the current section; the other sections (Appearance, Notifications, Voice, Setup, Connections, Effort and Archived) are drawn, disabled and described as having no page in this build. The modal (`settings-page`, a `dialog` named Settings) takes focus itself, not its first control. Tab stays inside it, and the sidebar behind it is inert. Escape when no field holds an edit, **Close** (`settings-back`) or a press on the backdrop closes it, and the conversation's selection and scroll stay as they were. After Escape, or Close pressed by keyboard or assistive technology, focus goes back to the button with its ring. After a pointer press Rune's modal still returns focus to the button, but without the ring; the renderer leaves focus on the page instead. Go back and Go forward close it too (**Links, Back and text size**): Settings is no history entry of its own, so ⌘[ closes it even with nothing behind. `Shell::open_settings` and `Shell::close_settings` are the one way in and out. While the project name holds an unsaved edit, leaving asks first, as `ProjectSetup`'s `useBlocker` does in the desktop app. This covers Close, Escape, the backdrop, Go back and Go forward, another effort in the picker, and opening a worker or session another way (a notification or a link). **Discard project setup edits?** gives focus to **Keep editing**, which (or Escape) keeps the edit and focuses the name. **Discard edits** drops it and goes where leaving was going. A press outside does nothing, and leaving never sends a write.

- **Effort** buttons list every effort on every host (plain sessions have no config). Picking one reads its settings (`settings`) and project setup (`project.config`) from its own host, and changes go to that host only. An unsent cap edit for the previous effort is dropped; an unsaved project name asks first.
- **Checkout policy** is the renderer's section of Settings → Agents, at the effort's own scope. **Max parallel checkouts** is edited, with Reset when the effort holds its own value (`settings.set`, `settings.unset`). Mode, Protected and Pinned are shown read-only here.
- The field keeps the renderer's `useCommitOnBlur` rules (EFT-307, EFT-331). Return or leaving the field saves an edit. When another client saves a different value while the field holds an edit, the field keeps the edit and says *Changed elsewhere to N while you were editing…*. Leaving it then writes nothing. Return writes the edit over the newer value, and Escape takes the newer value. A focused field with no edit follows the newer value. Rune hears another client's save from the engine's `effort.config_changed` event and reads the settings again.
- A typed cap is checked as `checkoutCapProblem` checks it and is not sent when refused. The engine validates every write. Its refusal shows under the field as *Could not change Max parallel checkouts: …*. The renderer shows that as a toast, and Rune has no shared toast surface yet.
- **Project setup** edits the project name and shows the root and context folders. Save sends the trimmed name with the `setup_revision` the form loaded, so the engine refuses it if the setup was saved elsewhere since (EFT-290). If a newer save arrives while the name holds an edit, the page says so and Save waits: **Load saved setup** drops the edit, **Keep my edits** lets Save replace it. Cancel drops the edit. The name follows `projectSetup`'s rule (required, at most 128 characters).
- Controls follow the shown host's capabilities. A host that does not advertise `settings.set` and `settings.unset` shows the cap read-only, and one without `project.config.update` shows the name read-only. Such a host is sent no write. Project setup is read and saved on this Mac's own host only: on a connection the page says it changes on that host, as the renderer offers no project setup there (the gateway's `browserLocalOnly`, EFT-326). A connection reached through **Other hosts** advertises reads and composer messages only, so its Settings say it does not offer them and nothing is sent there.
- The writes are `idempotent-write` in the manifest and are not journaled. A reply lost with the relay is reported as not confirmed, and the page reads the value again once the host is back. Nothing is sent again by itself. An answer older than one already shown for the same effort is dropped.

`settings_follow_the_hosts_capabilities_and_never_overwrite_a_newer_save` and `leaving_with_an_unsaved_project_name_asks_first` in `src/settings/tests.rs` drive this through the window against two stand-in hosts (`tests/fixtures/rune/settings/settings-relay.py`) by accessibility ID. `tests/engine_config.rs` checks the frames, refusals and lost replies. `settings_is_the_renderers_modal_at_each_breakpoint` holds the modal's geometry at each breakpoint, and `settings_focus_stays_in_the_modal_and_returns_after_a_keyboard_close` its focus and dismissal.

`scripts/settings/` runs the same flows live, Rune beside the renderer Electron shows, on private owners. Hold the Mac slot, lease two ports with `rex-effort port`, then run `stage.sh ENGINE_ENTRY PORT_A PORT_B` and source its `env.sh`. Then run `node live.mjs BUILT_ROOT`, where BUILT_ROOT is a checkout with a built engine, gateway and renderer. The stage runs its own Rex server, so neither client sees anyone's real sessions, and has two owners, each with its own `REX_EFFORT_HOME`, state, Rex session and idle block. Rune reaches the second as `studio` through `EFFORT_RUNE_HOSTS`, a map of host to relay argv that only a checkout build reads. A staged host replaces a configured one of the same name (**Other hosts**). The renderer reaches it through a private gateway named in the first owner's `hosts`. Each phase leaves a screenshot and tree from both clients, a control audit (key, name and role, no duplicate keys) and Rune's recording. The driver will not start while the console is locked, because a locked Mac shows no window. `SETTINGS_FOREGROUND=1` runs the window in front and afterwards brings back the app that was in front; input still goes only through the inspector. It checks that no tree or snapshot holds the home path or login name. Run the stage's `cleanup.sh` afterwards.

## Other hosts

The installed preview also reads each connection in `burst.json` `hosts`, one relay per host: `relay/host-relay.mjs` translates Rune's engine frames to the installed Effort app's gateway connection, so addresses, saved passwords (`host-passwords.json`, only read) and reconnects are the desktop's, and nothing listens. A host shows once it has answered. A host that drops ends its relay: its reads are dropped, its unanswered sends stay unconfirmed, and nothing is sent again or moved to This Mac. Other hosts are read, and take a composer message; nothing else is asked of them. An Effort app older than 0.1.4, or no app, means This Mac only. A composer message counts as delivered only on the host bridge's own success answer (HTTP 200, `null`); anything else stays unconfirmed, except a refusal of the input itself. Connections are read at launch: restart Rune after adding, removing or re-addressing a host (a locked one rereads its saved password every 30 seconds).

## Write recovery

`src/engine/recovery.rs` and `writes.rs` hold the write path. The composer uses `block.send` through it; nothing else calls it yet.

- `use_journal(path)` must succeed before anything is written. It holds an advisory lock on `path.lock` until it is dropped or the process dies, so a second opener is refused. An unreadable journal is refused too.
- `submit(host, operation, params)` records the identity and hands a snapshot to the journal's writer. The window's `Client` writes on its own thread (write, `fsync`, rename, mode 0600) and holds the line until that snapshot is durable, so it is never dispatched before its record exists and the caller never waits on the disk. A save that fails refuses the write (`journal_failed`) and a host that went away meanwhile refuses it (`unavailable`); neither was sent. `Reads` used on its own writes synchronously. An error from `submit` means nothing was sent. An unfinished write with the same host, operation and inputs is not sent again.
- Only the operations below are accepted. The journal holds the host, operation, ID, the listed inspect fields and a SHA-256 digest of the exact inputs. It never holds message, note or task text, replies or progress. Terminal keys and answers, approvals, settings and every other write are refused here; terminal typing stays on its attachment, and settings go through `src/engine/config.rs` (**Settings and project setup**).

| Operation | Inspect fields | After a lost reply |
| --- | --- | --- |
| `block.send` | `effort`, `block` | `InspectTarget` |
| `burst.create` | `effort`, `name` | `CheckReceipt` |
| `notes.append` | `effort` | `ConfirmRepeat` |
| `queue.start` | `effort`, `name`, `expectedQueueId` | `InspectStatus` |

- A lost reply never replays. What may follow comes from the operation's recovery class in `engine/protocol/operations-v1.json`, on the original host only:

| State | Operator action |
| --- | --- |
| `CheckReceipt`, `Pending`, `Missing` | `check_receipt` |
| `ConfirmRepeat` | `confirm_repeat` after checking the target, with the same input entered again |
| `InspectTarget` | Inspect the original target (external effects) |
| `InspectStatus` | Inspect progress and resources (long-running) |

`dismiss` forgets an inspected submission. If its save fails later, the record stays on disk and reloads as unconfirmed. `tests/recovery.rs` injects the failures, including a held writer that shows nothing leaves before its record is durable.

## The installable preview

An opt-in Apple Silicon build that installs beside Effort as **Effort Rune Preview** (`com.connorbell133.effort.rune-preview`). It is not part of any release or download. It has the limits of the engine mode above: it reads this Mac's engine and the configured hosts (**Other hosts**), and its writes are a message from the composer (**Answer a worker**) and the settings in **Settings and project setup**.

Build it from `rune/` on an Apple Silicon Mac, with the toolchain above:

```sh
bash scripts/preview/package.sh      # dist/Effort-Rune-Preview-VERSION-arm64.dmg and its SHA-256
```

**Install:** open the DMG and drag the app to Applications. Install Effort too: the preview runs the engine inside `Effort.app`, with that app's runtime, so it needs no Node.

**Uninstall:** quit it, move the app to the Trash, and remove whatever macOS kept for it:

```sh
rm -rf ~/Library/Preferences/com.connorbell133.effort.rune-preview.plist \
  "$HOME/Library/Saved Application State/com.connorbell133.effort.rune-preview.savedState" \
  ~/Library/Caches/com.connorbell133.effort.rune-preview \
  "$HOME/Library/Application Support/com.connorbell133.effort.rune-preview"
```

The last folder is the preview's own state: its write journal and Inbox marks (**Answer a worker**). It writes no other settings, and nothing above belongs to Electron Effort. Do not remove `~/.rex-effort` or Effort's own data.

**Which engine:** `REX_EFFORT_ENGINE_EXECUTABLE`, then `REX_EFFORT_ENGINE_ENTRY`, then `Effort.app` in `~/Applications` or `/Applications` (only with bundle identifier `com.connorbell133.effort`; its code signature is not checked), then `rex-effort-engine` on `PATH`. `EFFORT_RUNE_APPS=FOLDER` looks for `Effort.app` in that folder only, for checks. The relay, and any owner it starts, gets the login shell's `PATH`; a shell that gives no answer within 10 seconds is stopped and the usual folders are used.

**Signing and distribution:** by default the build is signed ad hoc, which runs on the Mac that built it. A copy downloaded to another Mac is blocked by Gatekeeper. To distribute one, set `CODESIGN_IDENTITY` to a Developer ID Application identity and set `APPLE_API_KEY` (path to the `.p8`), `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`, as for [Effort's release](../docs/macos-release.md). The script then signs with the hardened runtime, notarizes and staples the app and the DMG. That path has not been run. Hand the DMG and its SHA-256 to testers directly; do not attach it to an Effort release, whose update feed belongs to Electron.

**Check an install:** this opens a window. It installs from the DMG into a new folder under `/private/tmp`, launches against a fixture engine, quits, checks the engine owner is still there, and uninstalls. The folder is kept.

```sh
pnpm --dir ../engine/node install --frozen-lockfile && pnpm --dir ../engine/node build --engine-only
bash scripts/preview/proof.sh dist/*.dmg ../engine/node/dist
```

To check against the published app instead of the fixture, download the release DMG that the script pins and run `bash scripts/preview/proof.sh dist/*.dmg --released PATH_TO_EFFORT.dmg`. It stages that `Effort.app` in the temporary folder, runs its engine with its own runtime and removes the copy afterwards.

**Rehearse the rollback (EFT-368):** `scripts/dogfood/` runs the preview, a disposable Electron and a browser one after another on one private engine. `bundle.sh BINARY SHA256 CHECKOUT DIR` wraps a checked release binary as a test bundle (`…rune-preview.eft368`). `stage.sh FRESH_EFFORT_APP PORT` stages a private Rex server, owner and gateway, and three workers in their own worktrees: A asks a question, B keeps printing and C fails. It also stages APFS clones of the freshly packaged `Effort.app`, one of them under a test bundle ID for the window. Lease three ports with `rex-effort port` and hold the Mac slot. Source the stage's `env.sh`, then run `pair.mjs` (its header lists the variables). It opens Electron and leaves a draft, then opens Rune with the browser beside it. It restarts the owner under both, reopens Rune, and opens Electron again on the same profile to answer the question. Receipts before and after name the host, Rex session, workers, owner PID, Inbox and checkouts. `DOGFOOD_ONLY=browser` runs the windowless browser leg alone. With a preview that has the live Terminal, `DOGFOOD_TERMINAL=1` adds it: Rune attaches to exactly B, with one bundled helper run by the stage's own `Effort.app`. It types one line, switches away and back, and offers C's Terminal as Electron and the engine do. Over the owner restart it retires the helper until **Reconnect**, then **Chat** returns to B's draft.

## Check the shell

From `rune/`, run the same checks as the Apple Silicon CI job:

```sh
cargo fmt --all -- --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
bash scripts/headless-smoke.sh
```

The smoke script uses Bash and Python 3. It runs the executable with Rune's CPU headless renderer in the `observed` scene (the fixture's board observations applied: a worker inserted above Local B and more output). It drives the keyboard through Rune's scripting CLI: Tab and Down to Local B, Return, a typed draft, then each Worker B by its host-qualified ID. The tree confirms that Studio's composer is empty and that Local B's draft and transcript come back. The script also opens the effort actions menu with Shift+F10 and inspects the docked Session panel and the narrow Inbox and Bursts sheet. `cargo test` replays every step of the navigation fixture through the real window state, view and key routing, and checks transcript scroll restoration per host.

The smoke test audits Rune's exported accessibility tree. It checks key uniqueness throughout each snapshot and requires a key, name and description on controls. A widget role counts even when disabled and query-only. Any operation other than scrolling or scrolling into view also identifies a control, so static text and scroll containers can remain readable without action descriptions. Enabled widgets must expose the actions their role requires. Disabled controls may expose focus. The open menu trigger retains its metadata while the modal owns interaction. Add snapshots for new surfaces to the same script, and record the expected actions for any new widget role.

## Compare with Effort's renderer

The view follows `packages/ui` class by class: comments name the Tailwind class or CSS token each size and colour comes from, `src/theme.rs` holds the tokens and icons, and `assets/` holds the sidebar's `surface-grain` tile (Chromium's 1x rendering, as raw RGBA) and the wordmark. `scripts/parity/local.json` and `studio.json` reproduce the reference captures' state: the worker opened from the sidebar, Local B's draft typed, and its row focused. Render one to compare:

```sh
RUNE_CPU_FIRST=only cargo run --locked -- --scale 1 --size 960x600 --theme dark --font-smoothing off \
  --scene observed --script scripts/parity/studio.json --at 1 --snap /tmp/rune-studio.png
```

`--font-smoothing off` draws text as Chromium does for the renderer (without macOS's smoothing dilation). `matches_the_renderer_geometry` in `src/tests.rs` holds the rects measured in the renderer at 960 × 600 and 1280 × 800.

## Inspect the shell as an agent

Run `cargo run --locked -- --tree /tmp/effort-rune-tree.json` to export the headless tree. Every row, region and control in the `accessibility` tree has a stable key made of its purpose and the engine's IDs, `purpose:host:session[:worker]`. Each ID is percent-encoded (`%`, `:` and `/`), so namesakes on different hosts and IDs that contain separators never share a key:

| Key | Role | What it is |
| --- | --- | --- |
| `session:HOST:SESSION` | `list-box-option` | Sidebar row that opens a session |
| `worker:HOST:SESSION:WORKER` | `list-box-option` | Sidebar row that opens a worker's conversation |
| `transcript:HOST:SESSION:WORKER` | `log` | The worker's transcript, one `message:…:N` label per line |
| `screen:HOST:SESSION:WORKER`, `screen-text:…` | `log` | A worker's terminal shown in place of its conversation (`Worker A screen`), and its text; `screen-header:…`, `screen-folder:…` and `screen-error:…` (`alert`) are its state line, folder and last read error |
| `composer:HOST:SESSION:WORKER` | `multiline-text-input` | The draft for that worker on that host |
| `conversation-view:HOST:SESSION:WORKER`, `terminal-chat:…`, `terminal:…` | `group`, `button` | The header's **Conversation view** toggle: Chat and Terminal (`checked` while shown). Where the toggle is not offered, `terminal:…` is the composer's disabled peek instead |
| `terminal-surface:…`, `terminal-status:…`, `terminal-input:…`, `terminal-reconnect:…` | `region`, `status`, `terminal`, `button` | The live terminal (`Worker A live terminal`), its status line, its grid (`terminal-row-N:…` per row) and Reconnect after a failure |
| `row-menu:HOST:SESSION` | `button` | An effort row's actions menu trigger (`Atlas: actions`); press it, right-click the row, or press Shift+F10 or the Menu key on the row |
| `sweep:HOST:SESSION`, `archive-effort:HOST:SESSION` | `menu-item` | Effort upkeep inside that menu, disabled in this build (only `focus`) |
| `open-in-rex:HOST:SESSION:WORKER` | `button` | Open in Rex for that worker's block, disabled in this build |
| `harness:…`, `checkout:…` (`HOST:SESSION:WORKER`) | — | The header's harness label (`Claude Code`) and checkout chip (`Checkout demo · writer`), fixture demonstration metadata |
| `model:HOST:SESSION:WORKER` | `button` | The composer's model picker (`Model: Claude Code · Default · Medium`), disabled in this build |
| `send:HOST:SESSION:WORKER` | `button` | Sends the draft to that worker on that host; enabled only live, with a draft, while the host can take it. Its description says why not |
| `send-error:HOST:SESSION:WORKER`, `send-error-dismiss:…` | `alert`, `button` | The renderer's `Could not send` toast, top right: its name is why the last send was not dispatched. Dismiss closes it and sends nothing; the next send that goes clears it |
| `pending:HOST:SESSION:WORKER:ID`, `delivery:…:ID`, `delivery-dismiss:…:ID` | `group`, `status`, `button` | A sent message waiting for its reply, its delivery state (`Sending`, `Delivery not confirmed`), and the Dismiss that forgets the notice and sends nothing |
| `message-author:HOST:SESSION:WORKER:N` | `group` or `heading` | Who wrote a transcript line: **You**, or a card such as **Kickoff from Effort** or **Message from Worker B** |
| `worker-status:HOST:SESSION:WORKER` | — | The sidebar row's status pill, hidden from accessibility; the row's description ends `Status: Needs you.` |
| `inbox-filter:{read,archive,kind}`, `inbox-filter-option:FILTER:VALUE` | `button`, `list-box-option` | The Inbox filters and their options |
| `inbox-{ask,merge,done}:HOST:SESSION` | `group` | The Inbox sections |
| `inbox-item:HOST:SESSION:ITEM`, `inbox-read:…`, `inbox-archive:…` | `button` | A notification (opens its worker), Mark read/unread and Archive/Restore |
| `make-effort:HOST:SESSION` | `button` | A plain session's promotion in the sidebar, disabled in this build (only `focus`) |
| `sidebar-toggle` | `button` | Toggle main sidebar (⌘B), `checked` while the sidebar shows: collapses it in a wide window, opens and closes the drawer below 768 points. `sidebar` is a `dialog` while it is the drawer |
| `sidebar-rail` | `splitter` | Resize main sidebar: its value is the width, between the window's bounds in 16-point steps; `increment`, `decrement`, `set-value` and the **Reset sidebar width** custom action. Only beside a docked sidebar |
| `right-panel-toggle` | `button` | Shows or hides the workspace panel of an open worker; inside the sheet while the sheet is open |
| `inspector:HOST:SESSION:WORKER` | `complementary` or `dialog` | The workspace panel: docked at 380 points when the window leaves the chat room for it (1016 points wide or more), else a sheet `min(42vw, 28rem)` wide that Escape closes |
| `inspector-tab:{session,inbox,work,blocks,bursts}` | `tab` | The panel's tabs, in a `tablist` (`inspector-tabs`) that Left, Right, Home and End move through and Return or Space opens; `inspector-{tab}` is the open `tab-panel` and `inspector-tab-count:{tab}` a tab's count, amber on Inbox while a question waits |
| `burst:HOST:SESSION:WORKER`, `burst-config:HOST:SESSION:WORKER` | `button` | Under Bursts: a running burst (opens its conversation; the open one is `current`) and the open burst's Config disclosure |
| `changes:HOST:SESSION:WORKER`, `changes-state:…`, `changes-note:…`, `changes-comparison:…` | — , `status` | The Changes tab, its reading, empty or failure line, the engine's note and what is compared |
| `changes-source-{live,recorded}:…`, `changes-read-recorded:…`, `changes-jj-setup:…`, `changes-pr:…` (`HOST:SESSION:WORKER`) | `button`, `link` | The comparison choice; setup is disabled, the link opens the pull request |
| `changes-expand-all:…`, `changes-filter-toggle:…`, `changes-include:…`, `changes-exclude:…`, `changes-layout-{unified,split}:…`, `changes-wrap:…` | `button`, text inputs | The tab's toolbar and file filter for that worker |
| `changes-file:HOST:SESSION:WORKER:PATH`, `changes-patch:…:PATH`, `diff-line:…:PATH:HUNK:SIDE:N` | `button`, `group`, `listitem` | A file row (expanded or not), its patch, and one line of it |
| `inspector-tab:changes` | `tab` | Changes, with the file count |
| `conversation-status` | `status` | The worker's state, or a link error: `host-not-found`, `host-unavailable`, `host-mismatch`, `page-not-found`, `session-not-found`, `worker-not-found` |
| `link-error` | — | What the link named that the window cannot show |
| `history-back`, `history-forward` | `button` | Go back and Go forward (⌘[ and ⌘]); `disabled` when there is nothing to return to |
| `dashboard:HOST:SESSION` | `main` | A session's dashboard; `dashboard-intro:…`, `dashboard-glance:…` and `metric-NAME:…` (`metric-needs-you`, `metric-last-activity`, `metric-prs-checked`) are its intro, At a glance and each metric, eight to a line from 1280 points, four from 768, else three |
| `dashboard-tabs:HOST:SESSION`, `dashboard-tab-{dashboard,orchestrator}:…` | `group`, `button` | The Dashboard and Orchestrator tabs of an effort with a lead; Orchestrator opens the lead's chat |
| `dashboard-project:HOST:SESSION`, `dashboard-project-open:…`, `dashboard-task:…`, `dashboard-observed:…` | `group`, `button`, text | The project row (its Project dashboard button is not connected), the lead's task and when the Board was observed |
| `dashboard-needs-you:HOST:SESSION`, `needs-you-item:HOST:SESSION:ID`, `needs-you-open:…:ID` | `group`, `link` | Needs you: asks, then merge decisions, each with Open chat where its block is listed |
| `dashboard-blocks:HOST:SESSION`, `dashboard-block:HOST:SESSION:BLOCK`, `dashboard-block-rex:…:BLOCK` | `group`, `button` | Blocks: the lead, then each burst under the one that started it; a row opens its chat and names its checkout. Open in Rex ends each row, disabled in this build |
| `dashboard-away:HOST:SESSION` | `alert` | Showing the last Board of a session whose host stopped answering; the header then offers no actions |
| `dashboard-{sweep,retire,burst,make-effort}:HOST:SESSION` | `button` | Header actions, disabled in this build; Sweep and Retire only for an effort, Make this an effort only for a plain session |
| `dashboard-more:HOST:SESSION`, `dashboard-menu-{sweep,retire,archive-effort}:…` | `button`, `menu-item` | More actions and its items; Archive effort opens the preview where one can be read |
| `checkouts-scope-{project,effort}:HOST:SESSION` | `button` | Project or This effort on the checkout map |
| `checkout-lane:HOST:SESSION:LANE`, `checkout-fold-toggle:HOST:SESSION:LANE` | `listitem`, `button` | A checkout row (`LANE` is `host:path`, percent-encoded); its description names its owners. The fold row under a lane unfolds its finished checkouts |
| `checkout-agent:HOST:EFFORT:BLOCK:LANE` | `button` | An agent on a lane, keyed by its own effort, disabled in this build |
| `archive-dialog:HOST:SESSION`, `archive-confirm:…`, `archive-cancel:…`, `archive-dialog-close:…`, `archive-stale:…`, `archive-error:…` | `dialog`, `button`, `alert` | Archive effort's preview; Confirm describes the exact request it would send, or why the preview confirms nothing now. The top-right Close does what Cancel does (Close, once it ran) |

Names stay short (**Worker B**). Descriptions say what a control does and to which worker, session and host, for example “Open the conversation with Worker B (worker b) in Atlas on host studio. Status: working.” Rows report `selected` and `focused`, so an agent can focus a row by key, press Return, and confirm where the window went.
