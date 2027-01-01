# Paper design to app code

Written 2026-12-31. It maps each token and component in the Paper file "Effort sidebar" to the code in
`packages/ui/src` that would carry it. Paths are relative to `packages/ui/src`.

The app side was read from `index.css` and from each file's exports and local component names, not from every
component body. Treat the "App today" column as where to start looking, and the "Gap" column as a first estimate.

Status words:

- **Maps**: the app has the same thing; change values or classes only.
- **Restyle**: the app has the part, but its structure or look differs.
- **New**: nothing in the app does this yet.

## Contents

- [What differs in kind](#what-differs-in-kind)
- [Tokens](#tokens)
- [Components: sidebar](#components-sidebar)
- [Components: menus and overlays](#components-menus-and-overlays)
- [Components: right panel](#components-right-panel)
- [Components: chat](#components-chat)
- [Components: window and samples](#components-window-and-samples)
- [Unused in Paper](#unused-in-paper)
- [Still only in the old sidebar](#still-only-in-the-old-sidebar)
- [Still only in the old panel](#still-only-in-the-old-panel)

## What differs in kind

These decide the order of the work more than any single row below.

| Difference | Paper | App today |
|---|---|---|
| Theme | One dark theme: white at fixed alphas over tinted glass | Light and dark sets of solid greys in `index.css`, picked by a three-way mode (system, light, dark) in `hooks/useTheme.ts`. There is no theme library or contrast setting: the port dropped them, and only the `--appearance-contrast-*` variables remain |
| Backdrop | A page colour with three radial gradients behind one glass window | Solid `--background`; glass only on popups (`surface-glass`, `dialog-glass`, `dropdown-glass`) |
| Glass values | 80% opacity, 40px blur | `--glass-opacity: 80%`, `--glass-blur: 16px` in dark (12px in light) |
| State marks | Pixel symbols by row type, dithered while running | Round dots (`StateDot`, `StatusDot`) and icons |
| State colours | Amber asks, red failed, green finished, purple merged; running has no colour | `info` (blue) working, `warning` asks, `success` done, `destructive` exited |
| Panel tabs | Burst: Details, Changes, Report. Orchestrator: Details, Checkouts, Work, Notes | `session`, `inbox`, `work`, `blocks`, `bursts`, `changes` (`components/chat/panelTab.logic.ts`) |
| Dashboard | No page; its parts live in the panel and chat | `components/dashboard/EffortDashboard.tsx` and `components/dashboard/ProjectDashboard.tsx` |
| Type sizes | 12, 13, 14, 15, 16 px | Tailwind scale (12, 14, 16) plus `--text-2xs` 11px and user font sizes (`appearanceFonts.ts`) |

## Decisions

- The Paper look ships as a new built-in theme beside light and dark (decided 2026-12-31).
- Every Paper token is added under its own name with its own value. None is folded into an existing app variable
  to fit the current set, even where the "App today" column below names a near match. The near matches are only
  for giving the new tokens light and dark values.
- One rename is forced: Paper's `--color-accent` (amber, needs you) collides with the app's `--color-accent`
  (a hover fill), so it needs another name in code.

- The tokens are in `index.css` (2026-12-31). The theme is the `glass` class beside `dark` on the root, picked as
  a fourth appearance mode. Light values are black at Paper's alphas; dark uses Paper's values over the app's
  greys. Three values differ from Paper on purpose: `--color-accent` is `--color-needs-you`, sizes are in rem so
  the interface font size setting still scales them, and `--font-ui` follows the font picked in Settings.
  `--color-reading` was not added: nothing in the design uses it.

- The build is bottom-up and all new (decided 2026-12-31). New components live in their own folder and import
  no old component; no old component file is edited. Menus, dialogs and popovers are rebuilt too. The data and
  logic modules (`lib/`, `shared/`, `*.logic.ts`, hooks) are reused. The old components, and the older variables
  set inside the glass theme, are deleted at the end.

| # | Layer | What gets built |
|---|---|---|
| 3 | Marks | Pixel symbols, model mark, pull request mark; the gallery page; the backdrop as a CSS utility |
| 4 | Small controls | Buttons, voice button, search field, meter, zone label, fold line, section head, and the new menu, dialog and popover |
| 5 | Rows | Tree row, ask card, detail, work, file and diff rows, activity, event and state lines |
| 6 | Sidebar | Assembled in the gallery on sample data, then wired to real data |
| 7 | Panel | The two tab sets and their contents |
| 8 | Chat | Top bar, timeline, pinned question, composer |
| 9 | Window | One glass surface for the three regions, with the Appearance settings for glass |
| 10 | Switch over | Flip the default; delete the old components and the dashboard pages |

## Tokens

| Paper token | Value | App today | Status | Gap |
|---|---|---|---|---|
| `--color-page` | `#3A2F33` | `--background` (`#171717` dark) | Restyle | Paper's page is only the base under the gradients |
| `--color-backdrop-warm`, `-cool`, `-deep` | `#8C5F42`, `#6E4F86`, `#3D5263` | None | New | Gradient backdrop; meant to be an Appearance setting |
| `--color-surface` | `#1E1A1CCC` | `surface-glass` utility with `--glass-opacity` | Restyle | App glass mixes `--background`; Paper uses its own tinted colour |
| `--color-reading` | `#1E1A1CE6` | None | Unused | Only the retired CenterPanel used it |
| `--color-chat-tint` | `#00000014` | None | New | Slight darkening of the chat column; meant to be an Appearance setting |
| `--color-raised` | `#FFFFFF17` | `--surface-raised` (= `--card` in dark) | Restyle | Alpha white against a solid grey |
| `--color-active` | `var(--color-raised)` | `--sidebar-row-active` (foreground 11%), `--sidebar-row-selected` (7%) | Maps | Paper uses one fill for both |
| `--color-hover` | `#FFFFFF0D` | `--sidebar-row-hover` (foreground 8%), `--accent` | Maps | Value only |
| `--color-line` | `#FFFFFF1F` | `--border` (`#303030` dark), `--sidebar-border` | Restyle | Alpha against solid |
| `--color-field-line` | `#FFFFFF6B` | `--input` (white 11%) | Restyle | Paper's is much stronger, on the search field and composer only |
| `--color-field` | `#00000040` | None | New | Well of a reply field inside a card |
| `--color-shadow` | `#00000066` | Tailwind shadow classes, `--shadow-composer-dark` | Restyle | Paper has two shadow sizes on one colour |
| `--color-text` | `#FFFFFFF0` | `--foreground` (`#f5f5f5` dark) | Maps | Value only |
| `--color-body` | `#FFFFFFB8` | `--secondary-foreground` | Maps | Check the contrast setting still reaches it |
| `--color-quiet` | `#FFFFFFA3` | `--muted-foreground` (`#a3a3a3` dark), `--secondary-label` | Maps | Value only |
| `--color-mark` | `#FFFFFF8C` | `--icon-muted`, `--sidebar-icon-color` | Maps | Value only |
| `--color-idle` | `#FFFFFF6B` | `bg-muted-foreground/40` in `BlockStateDot.tsx` | Maps | Becomes a named token |
| `--color-unlit` | `#FFFFFF38` | None | New | Unlit pixels of a symbol |
| `--color-accent` | `#FFC857` | `--warning` (amber 500) | Restyle | Not the app's `--accent`, which is a hover fill. Rename on the way in |
| `--color-failed` | `#FF8478` | `--error`, `--destructive` | Maps | Value only |
| `--color-done` | `#5FB98C` | `--success` (emerald 500), `--diff-addition` | Maps | Value only |
| `--color-merged` | `#B79CFF` | `PrStatusIcon.tsx` colours a merged pull request | Restyle | Becomes a named token |
| `--color-button` | `#FFFFFFE6` | `--primary` (= `--foreground`) | Maps | Value only |
| `--color-button-text` | `#1E1A1C` | `--primary-foreground` (= `--background`) | Maps | Value only |
| `--text-fact` | 12px | `text-xs` | Maps | |
| `--text-menu` | 13px | None (`text-xs` 12, `text-sm` 14) | New | Add a 13px step or settle on 12 or 14 |
| `--text-row` | 14px | `text-sm` | Maps | |
| `--text-effort` | 15px | None | New | Effort names and dialog titles |
| `--text-title` | 16px | `text-base` | Maps | |
| `--space-gap` | 8px | `--sidebar-control-gap` (0.5rem), `gap-2` | Maps | |
| `--space-pad` | 12px | `--floating-content-inset` (0.75rem), `--workspace-gutter`, `p-3` | Maps | |
| `--space-indent` | 20px | `--workspace-gutter` at the wide breakpoint (1.25rem) | Restyle | Paper uses it as the one tree indent step |
| `--size-row` | 26px | None found | New | Row height; check `ui/sidebar.tsx` menu button sizes |
| `--size-control` | 28px | `--workspace-titlebar-control-size` (1.75rem wide, 2rem narrow) | Maps | |
| `--radius-sm` | 4px | `--radius-sm` | Maps | |
| `--radius-row` | 6px | `--radius-md` | Maps | Name only |
| `--radius-lg` | 8px | `--radius-lg`, `--control-radius` | Maps | |
| `--radius-card` | 10px | None (8 or 12) | New | |
| `--radius-xl` | 12px | `--radius-xl` | Maps | |
| `--radius-panel` | 22px | None (`--radius-3xl` is 20px) | New | Window and framed regions |
| `--font-ui` | system-ui | `--font-sans`, user font in `appearanceFonts.ts` | Maps | Paper's code font is Menlo; the app has `--font-mono` |

## Components: sidebar

| Paper component | App today | Status | Gap |
|---|---|---|---|
| GlassSidebar | `components/Sidebar.tsx`, `components/sidebar/SidebarChrome.tsx` (header, footer), `components/ui/sidebar.tsx` | Restyle | One project per sidebar; summary line under the project name; no tabs |
| SearchField | Sidebar search in `Sidebar.tsx`; `ui/input.tsx` | Restyle | One field that searches efforts and bursts |
| TreeRow | `components/sidebar/SidebarThreadRow.tsx` (bursts), `components/sidebar/SidebarProjectFolderHeader.tsx` (efforts), `EffortFolderRows` in `Sidebar.tsx` | Restyle | One row for Team lead, effort, burst and shell; orchestrator merged into the effort row; second line only when something needs you |
| PixelSymbol | `components/BlockStateDot.tsx` (`StateDot`, `StatusDot`), `TopStatusIcon` in `SidebarThreadRow.tsx`, `sidebar/EffortIcon.tsx` | New | Pixel shapes by row type and six states; animation while running |
| ModelMark | `components/HarnessIcon.tsx` | Maps | Shown only when models differ inside an effort |
| PullRequestMark | `components/PrStatusIcon.tsx` | Restyle | Grey when open, purple when merged |
| AskCard | `ReplyBox` and `PromptChoices` in `dashboard/EffortDashboard.tsx`; `chat/ActionCards.tsx` | New | A question in the sidebar with Reply and voice; cut to three lines, then Open |
| AskButton | `components/ui/button.tsx` | Maps | Tones: primary, secondary, text, plus needs-you, finished, failed |
| VoiceButton | `components/chat/DictateButton.tsx` | Maps | Plain, no card |
| ZoneLabel | `components/sidebar/SidebarSectionHeader.tsx`, `ui/collapsible-section-header.tsx` | Restyle | Line, label, filter button (three shrinking lines), plus |
| FoldLine | None found | New | "4 finished · 3 shells" on one line; opening one closes the other |
| SetupGuide | `components/sidebar/SetupChecklist.tsx` | Restyle | One line with a count and a 2px track |
| FooterBar | `SidebarChromeFooter` in `sidebar/SidebarChrome.tsx` | Restyle | Project link, usage ring, settings |
| HealthLine | `sidebar/AppUpdateNotice.tsx` is the nearest; engine state shows in `dashboard/EffortDashboard.tsx` | New | One line above the footer, only when something is wrong |

## Components: menus and overlays

| Paper component | App today | Status | Gap |
|---|---|---|---|
| Menu, MenuItem, MenuDivider, MenuCaption | `components/ui/menu.tsx` with the `dropdown-glass` utility; `sidebar/SidebarRowMenu.tsx` | Maps | Radius 10, padding 6; the filter menu opens beside the sidebar |
| RowMenu | Same as Menu | Unused | Merged into Menu; no instances left |
| Project picker menu (drawn with Menu) | `components/ProjectPicker.tsx` | Restyle | Hosts as captions, "2 need you" on a project row, amber dot on the picker |
| HoverCard, HoverCardFact | `components/ui/preview-card.tsx` | Restyle | Only on the old components page; not in the final sidebar |
| ConfirmDialog | `components/ui/alert-dialog.tsx`, `sidebar/CloseBlocksDialog.tsx` | Maps | Values only |
| UsagePopover, UsageProvider, UsageRow | `LimitsSection`, `TokensSection` and `UsageRow` in `chat/SessionSurface.tsx`; `ui/popover.tsx` | New | Moves from the panel to a popover on the footer ring; one block per pinned subscription or gateway |

## Components: right panel

| Paper component | App today | Status | Gap |
|---|---|---|---|
| GlassPanel | `chat/ChatRightPanel.tsx`, `preview/PreviewPanelShell.tsx`, `RightPanelSheet.tsx`, `preview/RightPanelResizeHandle.tsx` | Restyle | No glass of its own inside the window |
| PanelTabs | `components/RightPanelTabs.tsx`, `chat/panelTab.logic.ts`, `chat/usePanelTab.ts` | Restyle | New tab sets (see the first table); opens on Details, except a ready-to-merge notification opens Work |
| EffortPanelTabs | Same | Unused | Retired; folded into PanelTabs |
| TaskBlock | `BurstDetails` in `chat/RightPanelSurfaceContent.tsx`; `chat/ThreadDetailsSection.tsx` | Restyle | Label, task text, "done when" line |
| DetailRow | `ThreadDetailsMeta` in `chat/ThreadDetailsSection.tsx`; `SessionDetails` in `chat/SessionSurface.tsx` | Maps | 72px label column; code option for paths |
| Meter | `ContextSection` in `chat/SessionSurface.tsx` | Restyle | Inline 4px track; amber when low |
| SectionHead | `chat/ThreadDetailsSection.tsx`, `ui/collapsible-section-header.tsx` | Restyle | Title, a coloured state word, one text action |
| WorkRow | `WorkSurface` and `PrRow` in `chat/RightPanelSurfaceContent.tsx`; `WorkSection` and `PrLine` in `dashboard/EffortDashboard.tsx`; `WorkSourceStatus.tsx` | Restyle | One row joins a ticket and its pull request only when they are linked |
| ChangesSummary | Header of `chat/ChangesSurface.tsx` (`DiffStatLabel`, `FilterInput`) | Restyle | Totals, filter and more buttons, "compared with" line |
| FileRow, DiffLine, DiffBlock | `chat/ChangesSurface.tsx`, `chat/patchNavigation.ts`, `chat/FileViewer.tsx` | Restyle | Colours and row layout |
| VerdictBar | `components/WorkReviewActions.tsx`, `InboxCompletion.tsx` | Restyle | A status line with quiet Accept and Reject |
| PanelMessage | `LoadError.tsx`, `ui/empty.tsx`, `Note` and `Centered` in `chat/ChangesSurface.tsx` | Restyle | Title, one line, one button |
| Loading placeholder (raw frames) | `components/ui/skeleton.tsx`, `EffortLoading.tsx` | Maps | Not a Paper component |
| CheckoutLane, LaneAgent | `dashboard/CheckoutMap.tsx` (`CheckoutPlanRow`, `TreeGutter`, `AgentDot`), `CheckoutChip.tsx` | Restyle | Moves from the dashboard page into the Checkouts tab; queued bursts get their own group |
| NoteRow | `dashboard/HandoffSection.tsx` | Restyle | Moves into the Notes tab, with the handoff under it |

## Components: chat

| Paper component | App today | Status | Gap |
|---|---|---|---|
| ChatColumn | `components/ChatView.tsx`, `chat/MessagesTimeline.tsx` | Restyle | Shares the window glass; reading width is `--chat-content-max-width` |
| ChatTopBar | `chat/ChatHeader.tsx`, `WorkspaceBreadcrumb.tsx`, `chat/PanelLayoutControls.tsx`, `chat/ThreadDetailsControl.tsx` | Restyle | Effort / block name, machine only when not this Mac, terminal, panel toggle |
| AgentText | `chat/TimelineAssistantRows.tsx`, `ChatMarkdown.tsx` | Maps | No bubble |
| UserBubble | `chat/TimelineUserMessageRow.tsx`, `chat/SentMessageRow.tsx` | Restyle | "Not sent" in red with Retry and Discard |
| ActivityRow | `chat/WorkLog.tsx` (`WorkLogRow`, `WorkLogButton`), `chat/TimelineWorkEntryRow.tsx`, `chat/TimelineWorkGroupRows.tsx`, `chat/TimelineToolActivityIcon.tsx` | Restyle | One live line per running turn; a finished turn folds to a summary |
| EventRow | None found | New | What a burst did, in the orchestrator's chat, with a link that opens the panel |
| StateLine | None found | New | The block's state in one line with the next action |
| AskPin, AnswerRow | `chat/ActionCards.tsx` (`ActionCard`) | Restyle | Pinned above the composer; answers as numbered rows; a stepper when several wait |
| Composer | `chat/ChatComposer.tsx`, `chat/ComposerSurface.tsx`, `chat/ModelPicker.tsx` | Restyle | Queue lines, reason line when sending is off, low-context note with Compact |
| Slash and file menus (drawn with Menu) | `chat/ComposerCommandMenu.tsx`, `chat/composerSlashCommands.ts` | Maps | Uses the shared Menu look |
| CodeBlock | `chat/MarkdownCodeBlock.tsx`, `chat/LiveTerminal.tsx` for a shell's screen | Maps | |
| DayDivider | `chat/TimelineSystemDivider.tsx`, `chat/TimelineRowParts.tsx` | Maps | |
| Notice | `LeadUnreachableNotice.tsx`, `dashboard/BurstRecovery.tsx` (`BurstRecoveryNotice`), `NoActiveThreadState.tsx`, `ui/alert.tsx` | Restyle | Replaces every state that showed a loading skeleton with no end |
| JumpToLatest | None found by name | New | Check `chat/MessagesTimeline.tsx` and `chat/useConversationView.ts` first |
| ChatImage, ImageGrid | `chat/ToolImages.tsx`; `UploadedImage` in `chat/TimelineUserMessageRow.tsx` | Restyle | One image full width, two in halves, three per row; two per row at 360px |

## Components: window and samples

| Paper component | App today | Status | Gap |
|---|---|---|---|
| Window | `components/AppSidebarLayout.tsx`, `rightPanelLayout.ts`, `workspaceTitlebar.ts` | Restyle | One glass surface with hairlines between sidebar, chat and panel, over the backdrop |
| SampleSidebar | None; `SampleDataBadge.tsx` marks sample data | Not needed | Holds the drawings' sample story only |
| Appearance settings for glass and chat tint (decided, not drawn) | `settings/AppearanceSettingsPanel.tsx` ("Colors & themes", "Interface"), `settings/ThemeWireframe.tsx` | New | Glass thickness, chat tint, backdrop |
| CenterPanel | None | Unused | Only the not-chosen dashboard option in Archive uses it |
| RowSymbol, SidebarRow, SidebarSection, Sidebar (first copies) | `Sidebar.tsx` as it is today | Unused | History; they are the copy of the current app |

## Unused in Paper

Nothing in the design uses these Paper tokens. They can be deleted once the history pages are checked:
`--color-review`, `--color-reading`, `--font-sans`, `--text-xs`, `--text-sm`, `--space-row`, `--radius-md` and the
`--font-weight-*` set.

## Engine support for the drawn features

Read from the code on 2026-12-31; none of it was run.

| Feature | Engine today | What the design still needs |
|---|---|---|
| Stop a turn | `terminal.key` accepts `esc` (`TERMINAL_KEYS` in `engine/node/src/shared/effort.ts`); the terminal peek already sends it. Codex's `turn/interrupt` is used only inside launch | A Stop button in the composer that sends `esc`. No engine change |
| Message queue | A message sent while the agent works is delivered and shows "Queued" until the transcript records it (`lib/chat.ts`, `MessagesTimeline.tsx`). The harness holds it | Editing or removing a queued message has no support: the engine cannot take a delivered message back |
| Queued bursts | Full: `workflow.queue.list`, `cancel`, `move`, `start`, `defer` | UI only |
| Compact | `/compact` is in both harness command lists and can be sent from the composer. The engine reads compactions and context used | A button that sends `/compact`. Claude's window size is known only after `/context` has printed it, so the meter can lack a total |
| Kept transcript | The chat store keeps the loaded messages in memory when a read fails and records the error (`lib/chat.ts`) | Nothing survives a page reload while the engine is stopped |
| Usage limits | Codex only, from its session file. Claude is `limits: null`: Claude Code writes its limits to no file. Limits hang off a block's session, not an account read | A source for Claude's limits, and an account-level read for the footer ring |
| Gateway spend | None | New: nothing in the engine, gateway or UI reads spend |

## Still only in the old sidebar

The new sidebar (`components/next/SidebarLive.tsx`, shown at `/design/sidebar`) reads the same portfolio and
boards as the old one. These parts of the old sidebar are not in it yet. Each needs a home before step 10
deletes the old one.

| Old sidebar | Why it is not in the new one yet |
|---|---|
| Archived efforts, and the read-only chats of an effort whose session is gone | No drawing for them |
| Add project, and starting a Team lead for a project that has none | Both use the lead recovery flow, which has old dialogs |
| Sweep finished work and Archive effort, on an effort's menu | They use the old upkeep dialog |
| Selecting several rows (cmd-click, shift-click, Select mode) and retiring them together | No drawing |
| Retire finished, Mark all read | No drawing; the fold line replaced the section menu |
| Show (Open, Working, Needs you, All) and Sort (Status, Recent, Name) | The design has one order and one filter, top-level bursts only, which is not saved yet |
| Arrow keys from the search field through the rows, and Enter to open the first match | Not built |
| "No matches" when a search finds nothing | Not built |
| Make this an effort, for a plain Rex session | No drawing |
| The host's name and connection dot on a project that is not on this Mac | No drawing for the picker's second line |
| Toasts after copy, retire and stop | No new toast yet; a failure shows as a red line under the effort |
| App update notice, sample data badge, back and forward buttons | Window chrome, step 9 |
| Collapse button and resizing | Window, step 9 |
| Voice on a reply, the usage ring and its popover | Dictation lives in an old component; usage needs engine work |

## Still only in the old panel

The new panel (`components/next/PanelLive.tsx`, shown beside the sidebar at `/design/sidebar`) reads the same
board, session, diff, notes and handoff as the old panel and dashboard. These parts are not in it yet. Each needs a
home, or a decision to drop it, before step 10 deletes the old ones.

| Old panel or dashboard | Why it is not in the new panel yet |
| --- | --- |
| Accept and Reject on a finished burst | The bridge has no call for `rex-effort accept` or `reject`, so the verdict line shows without its buttons |
| Session tab: tokens spent, compactions, the account's usage limits | Limits move to the sidebar footer's usage popover (engine work); tokens and compactions have no drawing |
| Inbox, Blocks and Bursts tabs | The sidebar shows them; the panel has no such tabs |
| File tab for a file a chat links to | Chat, step 8 |
| Changes: exclude patterns, the saved filter, recorded against current changes, split view | Not drawn, or drawn without a layout (split view) |
| Changes: arrow keys through a diff's lines, and the reading position kept across reloads | Old code tied to the old diff view |
| Changes: why there is nothing to show | The Changes tab hides while no file changed |
| Checkouts: merge back, abandon and other lane actions; the checkout proposal; other efforts of the project | No drawing for a lane's actions |
| Checkouts: a finished agent's unseen state | The lane reads the board alone, not what you have opened |
| Work: opening a ticket, or a pull request that does not wait on you | Only a row that waits on you has a button |
| Queued bursts as a list | A lane says Queued; the list has no drawing |
| Burst recovery, answering a terminal prompt, effort settings, doctor, sweep, archive | Drawn as the effort row's menu; not wired yet |
| The orchestrator's Started time | The board carries a block's last activity, not when it started |
| A shell's command | The board carries the block's name, so the panel shows that |
| A report's links to files | The report opens links in the browser |
| Collapse, resizing and which tab a link opens | Window, step 9 |

## Not checked
- Component bodies: each "App today" cell comes from file names, exports and local component names.
