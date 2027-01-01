# Redesign component checklist

Every component in the Paper file "Effort sidebar", read from the file's own component code. This
is the list `AGENTS.md` ("Build the redesign from Paper, smallest parts first") asks for. Tick a
box only when the Rune component exists in `src/ui/`, shows every state listed here in the gallery
scene, and has been compared with its Paper drawing. Measurements are not copied here: read them
from Paper when building, so they cannot go stale.

Marks used below:

- `[ ]` not built. `[~]` built, not yet checked against Paper. `[x]` built and checked.
- **Not in Paper**: the thing is referred to but not drawn. Rune's current behaviour stays.

## Build order

Each layer uses only the ones before it. Within a layer, any order.

1. Foundations: tokens, backdrop, glass.
2. Marks: PixelSymbol, ModelMark, PullRequestMark, the icon set, the wordmark.
3. Controls: AskButton, icon button, VoiceButton, SearchField, reply field, Meter, UsageRow,
   SetupGuide, HealthLine, DetailRow, DayDivider, SectionHead, JumpToLatest, NoteRow, ZoneLabel.
4. Overlays: Menu with MenuItem, MenuDivider and MenuCaption; RowMenu; filter menu; project picker;
   UsageProvider and UsagePopover; ConfirmDialog; HoverCard; slash and @ menus; Changes more menu.
5. Rows: SidebarRow, AskCard, FoldLine, FooterBar, StateLine, EventRow, ActivityRow,
   AnswerRow, WorkRow, FileRow, DiffLine and DiffBlock, CheckoutLane with LaneAgent, TaskBlock,
   CodeBlock, ChatImage and ImageGrid, UserBubble, AgentText, Notice, PanelMessage, VerdictBar.
6. Composites: AskPin, Composer, ChatTopBar, PanelTabs, ChangesSummary.
7. Regions: GlassSidebar, ChatColumn, GlassPanel.
8. Window.

## Foundations

- [x] **Colour tokens**. Left out on purpose: review and reading, which only retired components
  use.
- [x] **Text styles**: title 16 semibold, effort 15 semibold, row 14, menu 13, fact 12; system UI
  font, Menlo for code. Rune's own monospace font stands in for Menlo.
- [x] **Space and size**: gap 8, pad 12, indent 20, one-line row 26, control 28.
- [x] **Radii**: sm 4, row 6, lg 8, card 10, xl 12, panel 22.
- [x] **Backdrop**: page colour under three radial lights (warm top right, cool left, deep bottom).
  Smooth on the GPU renderer; the CPU test renderer draws rings, so take gallery pictures without
  `RUNE_CPU_FIRST`.
- [x] **Glass**: surface fill, 40 blur, hairline border, shadow.
- [~] **Icon set**: every icon a component draws, at its own size and stroke (`ui/marks/icons.rs`), and
  the usage ring and wordmark. The paths are copied from the components' code; each icon is
  compared with a drawing when the component that draws it is. The checkout lane's fork line and main mark come with that row.
- [ ] **Appearance settings**: glass strength and chat tint are settings.
- Rule for the right side of a row: two fixed 14 slots, pull request then model; an empty slot
  stays empty; bursts show a model mark only when one burst in the effort runs a different model
  than the effort, and then every burst in it shows one.
- Not in Paper: focus rings, motion timings, tooltips, an icon sheet (icons are drawn inside each
  component).

## Drawn in Paper with no component

These are on the Components, States or Screens pages as plain layers. Each needs a Rune component.

- [x] **Reply field**: the inline field in an ask card ("Type a reply, then press Enter"), also
  shown holding dictated text while the voice button listens.
- [x] **Project picker rows**: a host header (status dot and name, such as "laptop · not
  reachable") and a project row with an amber count ("2 need you").
- [x] **Reject reason form**: "What is missing? This is sent to gift-cards.", a text area, "Cancel"
  and "Send rejection". Shows in the panel after "Reject…".
  - Not in Paper: the empty field (it keeps Rune's "What is missing?" placeholder) and focus
    (the border thickens in the text colour, as the search field's does). Paper draws the
    form alone in a panel; the maintainer decided it takes the verdict line's place in the
    Report tab (see "Burst Report").
- [x] **Changes filter field**: a file filter input with a clear button, inline above the list.
  It is as wide as the panel's lines, so its edges sit 12 outside the text above and below it,
  as drawn. The maintainer decided it stays that way.
  - Not in Paper: the empty field (Rune shows the placeholder its caller gives), focus (the
    border thickens in the text colour, as the search field's does). The clear button is a
    22-point button over its 14-point icon; nothing moves.
- [x] **Report body**: title, paragraph, headings ("What changed", "Checked", "Not done") and dash
  bullets. Plain layers in Paper, not AgentText.
  - A heading's line is half a point taller in Paper than its text's 20, so Rune puts 8.5
    above a heading where Paper's code says 8.
  - Not in Paper: any other markdown (links, code, tables, nested lists), and how the body
    scrolls (the layer is only named "Report, scrolls").
- [x] **Loading placeholder**: skeleton bars for a panel section, no words. Three sections, each
  bar as wide as drawn.
  - Not in Paper: motion (the bars are still), and a placeholder for any tab but Details.
- [x] **Shell details**: "Command" label, the command in code, and two buttons ("Open
  localhost:5173", "Stop"). A TaskBlock in code with the buttons 12 under the command.
  - Not in Paper: a shell with neither button.
- [x] **Subagent list**: a row per subagent with its model ("Explore checkout routes", "Haiku
  4.5") and a "3 finished" fold. The rows are SidebarRows, which the caller builds; the fold
  is a SidebarRow of the summary kind everywhere, as the maintainer decided.
  - Not in Paper: the list with its finished subagents showing.
- [x] **Setup fold**: the "Setup" line that opens to Started by and Folder. A ZoneLabel with a
  fold chevron, then two DetailRows, 6 above them and 8 below.
  - Paper draws it closed (a burst's Details) and open without a chevron (a shell's Details).
    Open with its chevron is built from ZoneLabel's code.
- [x] **Handoff text**: the handoff body under the Notes tab's "Handoff" head, a paragraph at a
  time. "Copy" and "Rewrite" are the head's own actions.
- [x] **Orchestrator task text**: the paragraph under the Details tab's "Orchestrator" head that
  says what the effort is for. Drawn like a paragraph of the Handoff text, with 8 under it
  where the handoff's has 2: both are `ui/panel/panel_text.rs`.
- **Decision line**: "You answered gift-cards", "Store credit now · 2:14 PM". Paper now draws
  it as an ActivityRow (a summary that does not fold), so there is no component of its own.
- [x] **Queued group**: the "Queued 2" group in Checkouts ("After cart-summary"): a SectionHead
  ("Queued" and how many), then a CheckoutLane per waiting checkout, its idle agent and, where
  its uncommitted work would be, which checkout it waits for.
  - Paper's head still says "5 checkouts" over three lanes and two queued ones.

## On-demand surfaces

Everything that shows only after a press, hover or keystroke, with its contents as drawn.

- [x] **Filter menu**, from the Efforts filter button, beside the sidebar: "Show" "All ›"; "Sort
  by" "Status ›"; divider; "Top-level bursts only" (check mark); divider; "Reset to defaults".
  It sits 6 right of the sidebar's edge, its top 8 above the Efforts label's line.
  - Not in Paper: the "Show" and "Sort by" submenus.
  - Not in Paper, kept from Rune: Escape, a press outside or the button again closes it and
    focus goes back to the button; the arrow keys move between items; picking an item closes it.
- [x] **Burst and Team lead row menu**, from a row's more button: "Open in Rex", "Copy block id".
  - Not in Paper, kept from Rune: where it opens (under the more button, right edges in line, 4
    apart); Escape, a press outside or the button again closes it and focus goes back to the
    button; the arrow keys move between items; the row stays lit while its menu is open. A
    shell's menu is not drawn either: it gets this one, as Rune's shells share the burst's.
- [x] **Effort row menu**: "New burst…", "Effort settings…", "Doctor", divider, "Sweep finished
  work…", "Archive effort…" (red). 220 wide on its newer drawing, not 190.
  - Not in Paper, kept from Rune: where it opens and how it closes, as the burst's menu.
- [x] **Project picker**, from the project name: host "studio"; "storefront" (checked);
  "marketing-site" "2 need you"; host "laptop · not reachable"; "mobile-app"; divider; "Add
  project…".
  - Not in Paper, kept from Rune: where it opens (under the project's name, left edges in line,
    4 apart); Escape, a press outside or the name again closes it and focus goes back to the
    name; the arrow keys move between items.
  - A name and its amber count sit 4 apart, as drawn, so "marketing-site" shows whole.
- [x] **Usage popover**, from the footer ring: "Usage" and "Choose what shows here"; then one
  block per provider with its plan and rows: Claude (5-hour, Weekly), Codex (5-hour, Weekly),
  Vercel AI Gateway, pay as you go ("This month" against a budget, then a line per model).
  It sits 8 right of the sidebar's edge, their bottoms in line.
  - Not in Paper, kept from Rune: Escape, a press outside or the ring again closes it and focus
    goes back to the ring.
- [x] **Changes more menu**: "Expand all files", "Wrap long lines" (check mark), divider, "Split
  view". A Menu 200 wide, a point under the more button and 16 in from the panel's right edge.
  - Not in Paper: what each item does, and how the menu closes. Rune's other menus close on
    Escape, a press outside or the button again.
- [x] **Slash menu**, above the composer while typing "/": a command and what it does per row.
- [x] **@ menu**, above the composer: a file name and its folder per row.
  - Both are the Menu, 340 wide, 8 above the composer and at its left edge, the first row lit.
    In a 380-wide chat the menu is 2 wider than the composer, as drawn.
  - Not in Paper: more rows than fit, no match, and how either closes. Rune's current
    behaviour stays for each.
- [x] **Pinned question** (AskPin), above the composer while a block waits, with arrows when
  several wait.
- **Reject reason form**, in the panel after "Reject…": ticked above, under "Drawn in Paper
  with no component".
- [x] **Jump to latest**, while scrolled up: "Latest, 3 new". Centred, 8 above the composer.
- [ ] **Confirm dialog** and **hover card**: components exist, but neither is placed on a current
  page. Build the component; where it opens is not in Paper.
- Not in Paper: model picker, effort-level picker, the composer's attach menu, the full-size image
  viewer, Settings, Hosts, the opened terminal, New burst, New effort, Effort settings, Doctor,
  Add project, "Choose what shows here", sweep and archive confirmations, tooltips, toasts, the
  ready-to-merge notification, the collapsed sidebar. Rune's current behaviour stays for each.

## States drawn

Words are as drawn. Each is a state of a component above, listed so none is skipped.

Chat:

- [x] New Team lead: "Ask the Team lead" / "It knows every effort in storefront and can start one
  for you." Scene `glass-chat-team-lead`.
- [x] Load failed: "This conversation did not load" / "The engine answered, but the transcript
  could not be read. Nothing was lost." "Try again", "Open terminal". Composer: "Sending is off
  until this loads". Scene `glass-chat-load-failed`.
- [x] Engine stopped, empty chat: "The engine is not running" / "Nothing new shows here until it
  starts. Your draft is kept." "Start the engine". Composer: "Sends when the engine starts".
  Scene `glass-chat-engine-stopped`.
- [x] Engine stopped, chat kept: "The engine on this Mac stopped" / "This is the chat as of 3:10
  PM. Nothing new will show until it starts." Composer: "You can send again once the engine is
  running." Scene `glass-chat-stopped-kept`.
- [x] Host unreachable: "studio is not answering" / "Last heard from it at 2:41 PM. Effort keeps
  trying every 10 seconds." "Try now", "Hosts". Composer: "Sending is off: studio is unreachable".
  Scene `glass-chat-host-unreachable`.
- [x] Agent exited: "Exited" "code 1 at 3:02 PM" "Restart" "Terminal". Composer: "Sends after a
  restart". Scene `glass-chat-exited`.
- [x] Finished: "Finished" "2:31 PM, accepted" "Report". Scene `glass-chat-finished`.
- [x] Closed, read-only: "Closed" "Dec 28. Read-only." "Report", in place of the composer. Scene
  `glass-chat-shell`.
- [x] Shell running: "Running" "pnpm dev, localhost:5173" "Stop". Scene `glass-chat-shell`.
- [x] Just started: "Starting" "Its first step will show here". Scene `glass-chat-just-started`.
- [x] Send failed: "Not sent: the host did not answer" "Retry" "Discard". Drawn only on the
  Components sheet: scene `glass-chat`.
- [x] Unconfirmed burst: "This Mac has not confirmed the burst totals-rounding" / "It may have
  started. Check Checkouts before you start it again." "Check again", "Dismiss". Paper draws it
  only as a Notice alone in a panel card (States, "Panel and chat · where the dashboard's parts
  went"), 380 by 158, not in a chat: scene `glass-chat`. Where it shows in the window is not in
  Paper.
- [x] Low context: "12% left" "Compact". Scene `glass-chat-low-context`.
- [x] A running turn as one live line; opened to its steps; a finished turn opened. Scenes
  `glass-chat-running`, `glass-chat-steps`, `glass-chat-finished-turn`.
- [x] Several questions waiting, and the slash and @ menus open. Scenes `glass-chat-questions`,
  `glass-chat-slash-menu`, `glass-chat-file-menu`.
- [x] Images: one full width, two as halves, three per row; two per row in a narrow chat. Scenes
  `glass-chat` and `glass-chat-narrow-images`.

Panel:

- [x] Loading: skeleton bars.
- [x] Did not load: "Details for cart-summary did not load" / "Check that the Effort engine is
  running, then try again." "Try again".
- [x] Filter matches nothing: "0 of 4 files" / "No changed file matches “README”" / "The filter
  looks at file names and folders." "Clear filter". Rune keeps the filter field above the
  message, which Paper does not draw: see "Decided by the user".
- [ ] Stale data: "GitHub did not answer" "Data is 40m old" "Try again".
- [x] Shell details; a just-started burst (Task and Setup only).
- [ ] No changes ("None").
- [x] Details for a working burst, a merge waiting (amber "Open pull request") and merged (purple).
- [x] Report with each verdict: not judged, accepted, rejected, no orchestrator, you accepted, you
  rejected.
- [x] Orchestrator tabs: Details, Checkouts, Work, Notes.

Sidebar:

- [~] In use: an effort selected and open, others closed with a second line.
- [ ] A merge is waiting: the burst's row says "Ready to merge" and the ring is amber.
- [ ] Usage popover open.
- [~] Engine stopped: "Engine stopped" "Start it".
- Not in Paper: sidebar loading, an empty project or first run, no efforts, search with no
  results, usage loading or failing, empty Notes, Work and Checkouts tabs.

Window (Screens):

- [x] A burst working: cart-summary's chat and its Details. Scene `glass-window-burst-working`.
- [x] The orchestrator with an approval waiting, its own Details open. Scene
  `glass-window-orchestrator`.
- [x] A burst that asks, with a reply typed and its context low. Scene
  `glass-window-burst-asks`.
- [x] The orchestrator with the panel on Checkouts. Scene `glass-window-checkouts`.
- [x] The same with the panel closed: the chat takes its room. Scene
  `glass-window-panel-closed`.

## Panel tabs

What each tab of the right panel holds, assembled in `src/ui/panel/tabs/` from ticked components
only and shown on Paper's own sample data by a preview scene (`src/glass_panel_preview.rs`). A tab
that needs an unticked component is not assembled: it waits for that component. The gallery's
Changes, Checkouts and Work panes call the same functions.

Burst panel:

- [x] **Burst Details**: a TaskBlock, then Work (a WorkRow each, 3 above and 1 below), Context
  (a Meter, 6 above and 4 below), Subagents (the Subagent list) and Setup (the Setup fold),
  each under a ZoneLabel. A section with nothing in it is left out.
  - States: a working burst; a merge waiting (amber "Open pull request"); merged (purple).
  - On the working burst Paper's lines sit half a point lower than in its other two drawings,
    so Rune's are half a point above them; the pull request's second line is a point above
    at its top and half a point at its bottom. The other two drawings match to the point.
  - Not in Paper: Setup open in a burst's panel, a burst with a ticket row, low context.
- [x] **Burst Changes**: ChangesSummary, then a FileRow per file with its DiffLines under it while
  it is open, 6 above them and 10 below.
  - States: files; the filter field open (the field under the summary, which loses its
    hairline, then the matches 6 under it); a filter that matches nothing (the summary
    without its counts, the field, then a PanelMessage); the more menu open.
  - The field is as wide as the panel's inside, 12 wider each side than the lines around it,
    as Paper draws it.
- [x] **Burst Report**: the Report body, then the VerdictBar.
  - Paper draws the Reject reason form alone in a panel. The maintainer decided where it
    goes: "Reject…" swaps the verdict line for the form, Cancel swaps it back, and the report
    stays above. `glass-panel-burst-report-rejecting` shows it, 380 by 738.5: the form's
    words, field and buttons sit as in Paper's drawing of the form, within half a point.
  - The hairline above the verdict line stays above the form, as the maintainer decided, so
    the form does not read as the report's last lines.
  - The verdict line alone in a panel, as "Panel · Report, verdict states" draws each of the
    six, is shown by `glass-panel-burst-verdicts` and matches: 69 tall with buttons, 61 without.
    The form's own panel is there too, after the fourth verdict as in Paper, 380 by 158.
- A tab that did not load ("Details did not load": the tab strip, then a PanelMessage) is shown
  by `glass-panel-burst-details-failed` and matches, 380 by 166. It needs no assembly of its own.
- A burst that just started is Burst Details with only its TaskBlock and Setup:
  `glass-panel-burst-details-started`, 380 by 211, to the point.
- A tab while loading is the tab strip, then the Loading placeholder:
  `glass-panel-burst-details-loading`, 380 by 326, every bar to the point. It needs no assembly
  of its own.
- [x] **Shell Details**: Shell details, then Setup without a fold.

Orchestrator panel:

- [x] **Orchestrator Details**: a SectionHead ("Orchestrator" and what it is doing), the
  Orchestrator task text, a DetailRow per fact and the context Meter.
  - Not in Paper: an effort with no ticket, or whose context is low.
- [x] **Orchestrator Checkouts**: a SectionHead that counts the checkouts, with "Show finished
  (2)" at its right, then a CheckoutLane per checkout, each agent a LaneAgent without its name.
  - The head's line is 18.5 tall in Rune and about 18.4 in Paper, which lines its two sizes of
    text up a quarter point apart; the lanes under it land within half a point.
  - States: checkouts alone; with the Queued group under them.
  - Not in Paper: the finished checkouts that "Show finished (2)" shows, and an effort with no
    checkouts.
- [x] **Orchestrator Work**: a WorkRow for the effort's ticket, then one per pull request.
  - Not in Paper: an effort with no ticket or no pull requests. The stale line ("GitHub did not
    answer", "Data is 40m old", "Try again") is drawn as a SectionHead on "Panel and chat · where
    the dashboard's parts went" and is not assembled here.
- [x] **Orchestrator Notes**: the note field (8 above and below it, inset 12), a NoteRow per
  note, then a SectionHead with "Copy · Rewrite" and the Handoff text.
  - Paper's handoff paragraphs start 64.5 apart where three lines and their padding make 64,
    so Rune puts half a point between paragraphs. Every line then sits half a point above
    Paper's, the same for all of them.
  - Not in Paper: an effort with no notes or no handoff.

## Where Paper disagrees with itself

Settle each from the newer drawing (Screens and States over the Components sheet) when building.

- Queue labels: the Components sheet says "Queued"; Screens and States say "Next" and "Then".
  The component's code settles it: "Queued" for one message, "Next" and "Then" for two.
- Context: the burst panel says "Used 62%", the orchestrator panel "64% left", the composer "12%
  left" and "12% context left".
- ConfirmDialog and HoverCard are filled with the raised colour alone, which is see-through off a
  sheet. Rune puts them on the menu's blurred fill.
- The effort row menu has two lists; the longer one, on the orchestrator tabs drawing, is newer.
- PullRequestMark draws open, failed and ready alike, as decided; only the row's note tells them
  apart.
- MenuItem's radius is 5, between the row (6) and small (4) tokens.
- Changes with its filter on: "Filter open" draws the filter field under the summary; "Changes
  with a filter that matches nothing" has the filter on and no field. The maintainer decided
  the field shows in both.
- The Reject reason form is drawn alone in a panel, with no report above it and no verdict line,
  so where it goes in the Report tab is not drawn. The maintainer decided it: in the verdict
  line's place.
- TaskBlock has a code state that no screen uses: the shell's Details draws the same look from
  plain layers.
- "3 finished" under the subagents is a plain text layer on States ("Panel · Details, working
  burst"), though SidebarRow has a summary kind; on Screens ("Window · burst working") the
  same line is a SidebarRow of that kind. The maintainer decided it is the row everywhere;
  both sit at the same place.
- The sidebar's story is told twice. "Sidebar alone" has cart-summary asking, gift-cards ready
  to merge and a fifth effort, Pricing page. SampleSidebar, which every window uses and calls
  "the one set of sample data every screen shares", has gift-cards asking, payment-form ready
  to merge, cart-summary working and four efforts. `glass-sidebar` keeps the first and the
  `glass-window-…` scenes the second. The maintainer decided to leave both: they are sample
  data, gone once the sidebar shows real efforts.
- SampleSidebar lights the row that is open in the chat, but "Window · burst asks" opens
  gift-cards, which the sidebar draws as an ask card and not a row: nothing is lit there.
  The maintainer decided it stays as drawn: an open ask card gets no selected look.
- In "Window · burst asks" the panel's ticket row had its state as the reference and no
  status, so its facts ended in a stray dot: "EFT-217 · In progress ·". The maintainer
  decided to drop the dot. Paper's row now has the key as its reference and the state as its
  status, and a WorkRow with no status ends at its reference.
- "Window · panel on Checkouts, and closed" puts two windows on one artboard, so the backdrop
  behind each is half of one twice as tall. The two scenes each show their half.
- RowMenu's shadow is a raw colour, darker than the shadow token.
- A bordered pane's border takes up room in Paper and is drawn inside the box in Rune, so Rune
  adds the border's width to the pane's padding.
- Paper lays each text out in a box a whole number of points wide, rounded up. Rune lays text
  out at its true width, so a text that follows another on a line (a tab, a fact after a dot, a
  text button) starts up to a point further left in Rune for each text before it.

## Decided by the user

What Paper leaves open or draws two ways, settled by the maintainer. Each is built as written
here, also where it differs from a drawing.

- Reject form placement: in a burst's Report tab the reject reason form takes the place of
  the verdict line at the bottom. "Reject…" swaps the line for the form and Cancel swaps it
  back; the report stays above. Paper draws the form only alone in a panel.
- Filter field width: the Changes filter field stays as Paper draws it, as wide as the panel's
  lines, so the text in it starts in line with the text above and below it.
- A filter that matches nothing: the filter field stays above the "No changed file matches"
  message, so the filter can be changed where it was typed. This differs from Paper, whose
  drawing of that state has no field: Rune's panel is 32 taller than the drawing, 380 by 242.
- Narrow chat images: a grid holds three pictures to a row while each is at least 160 wide,
  otherwise two. The rule is the picture's width, not a fixed chat width. Both of Paper's
  drawings (three at 820, two at 360) follow from it.
- Long code lines: a code block never wraps a line. One too long for the block scrolls
  sideways inside it. Paper draws no such line.
- Composer focus: while focus is in the composer its border goes from the field line's colour
  to the text colour. No ring is added around it. Paper draws no focused composer.
- A tall single picture: one picture alone is never taller than 60% of the chat that shows.
  Not built yet: it is built when the real chat is wired, because it needs that height.

## Checked against Paper

An item is ticked `[x]` only when it has a row here: the Paper drawing it was put beside, and the
gallery scene that shows it. A test (`every_ticked_item_names_its_paper_drawing`) fails when a
tick has no row or a row has no tick, so an item cannot be called done without this.

| Item | Paper drawing | Gallery scene |
| --- | --- | --- |
| Colour tokens | The file's token list, value by value | glass-foundations |
| Text styles | The file's token list and each component's code | glass-foundations |
| Space and size | The file's token list | glass-foundations |
| Radii | The file's token list | glass-foundations |
| Backdrop | Foundations, "Tokens, shapes and marks" | glass-foundations |
| Glass | Foundations, "Tokens, shapes and marks" | glass-foundations |
| PixelSymbol | Foundations, "Pixel symbols", cell by cell | glass-marks |
| ModelMark | Foundations, "Model marks" | glass-marks |
| PullRequestMark | Foundations, "Pull request marks" | glass-marks |
| AskButton | Components · sidebar, "Ask buttons" | glass-controls |
| VoiceButton | Components · sidebar, ask cards replying and listening | glass-controls |
| Reply field | Components · sidebar, ask cards replying and listening | glass-controls |
| SearchField | Components · sidebar, "Search field" | glass-controls |
| SetupGuide | Components · sidebar, "Setup guide" | glass-controls |
| Meter | Components · panel, "Meter: normal and low" | glass-controls |
| DetailRow | Components · panel, "Detail row: text and code" | glass-controls |
| DayDivider | Components · chat, "Code block and day divider" | glass-controls |
| JumpToLatest | Components · chat, "Jump to latest" | glass-controls |
| NoteRow | States, "Panel · orchestrator tabs", Notes | glass-controls |
| SectionHead | States, "Panel · orchestrator tabs", Notes | glass-controls |
| SidebarRow | Components · sidebar, "Rows", all 17 rows at the same offsets; summary on Screens, "Window · burst working" | glass-rows |
| FoldLine | Components · sidebar, "Rows", the three fold lines at the same offsets | glass-rows |
| AskCard | Components · sidebar, "Ask cards", all six cards at the same offsets | glass-rows |
| ZoneLabel | Components · sidebar, "Controls and menus", both zone labels at the same offsets | glass-rows |
| HealthLine | States, "Panel and chat · where the dashboard's parts went", sidebar health line | glass-rows |
| FooterBar | Components · sidebar, "Footer bar"; low ring on Screens, "Sidebar alone" | glass-rows |
| GlassSidebar | Screens, "Sidebar alone", same sample data, same height and every line at the same offset; unframed in the five windows on Screens, 332 wide and as tall as the window's inside, the tree 308 by 721 (932 in the taller window) and the footer at the bottom | glass-sidebar |
| Window | Screens, "Window · burst working (cart-summary)", 1592 by 1200 at 80, 64; "Window · orchestrator, approval waiting" and "Window · burst asks, context low (gift-cards)", each 1592 by 989 at 80, 64; "Window · panel on Checkouts, and closed", both windows, each 1592 by 989 at 24, 24. In all five the sidebar is 332 wide, the chat 876 (1257 with the panel closed) and the panel 380, each after its hairline, and every row, button and field is at Paper's place to the point; a text that follows another on its line is within two points. The backdrop, the glass over it and the chat's tint over that are within one level in 255 of Paper's in every channel, measured in the empty chat, the sidebar, the panel and outside the window | glass-window-burst-working, glass-window-orchestrator, glass-window-burst-asks, glass-window-checkouts, glass-window-panel-closed |
| UsageRow | States, "Sidebar · usage popover" | glass-overlays |
| UsageProvider | States, "Sidebar · usage popover" | glass-overlays |
| UsagePopover | States, "Sidebar · usage popover", sizes to the point | glass-overlays |
| Menu | Components · sidebar, "Menus" | glass-overlays |
| MenuItem | Components · sidebar, "Menus" and "Filter menu" | glass-overlays |
| MenuDivider | Components · sidebar, "Filter menu" | glass-overlays |
| Project picker rows | Components · sidebar, "Menus", project picker | glass-overlays |
| Filter menu | States, "Sidebar · in use", "Filter menu, beside the sidebar", place and size to the point | glass-sidebar-filter |
| Project picker | Components · sidebar, "Menus", project picker, 190 by 195 (not drawn in place) | glass-sidebar-project |
| Usage popover | States, "Sidebar · usage popover", place and size to the point | glass-sidebar-usage |
| Burst and Team lead row menu | Components · sidebar, "Menus", 190 by 74 (not drawn in place) | glass-sidebar-row-menu |
| Effort row menu | States, "Panel · orchestrator tabs", "Sidebar · effort row menu", 220 by 177 (not drawn in place) | glass-sidebar-effort-menu |
| MenuCaption | Old: components, "View menu example" (its only drawing) | glass-overlays |
| ConfirmDialog | Old: components, "Confirm dialog example" (its only drawing) | glass-overlays |
| HoverCard | Old: components, "Hover card example" (its only drawing) | glass-overlays |
| HoverCardFact | Old: components, "Hover card example" (its only drawing) | glass-overlays |
| PanelTabs | Components · panel, "Panel tabs", all three rows at the same offsets; orchestrator tabs on States, "Panel · orchestrator tabs", Checkouts | glass-panel |
| WorkRow | Components · panel, "Work row", all five rows at the same offsets; States, "Panel · orchestrator tabs", Work | glass-panel |
| FileRow | Components · panel, "File row", all three rows at the same offsets | glass-panel |
| DiffLine | Components · panel, "Diff line", all three lines at the same offsets; plain on Components · chat, "Diff block" | glass-panel |
| DiffBlock | Components · chat, "Diff block", same width, height and lines | glass-panel |
| VerdictBar | Components · panel, "Verdict bar", all six bars at the same offsets; each alone in a panel on States, "Panel · Report, verdict states" | glass-panel, glass-panel-burst-verdicts |
| LaneAgent | States, "Panel · orchestrator tabs", Checkouts, symbol alone; named on Archive, "Not chosen · dashboard option A" (its only drawing with names) | glass-panel |
| CheckoutLane | States, "Panel · orchestrator tabs", Checkouts, all five lanes at the same offsets; queued lanes on States, "Panel and chat · where the dashboard's parts went" | glass-panel |
| ChangesSummary | States, "Panel · Changes", "Panel · Changes, filter and more menu" (more open) and "Panel · other states" (filter on, no more button), each panel line for line | glass-panel |
| PanelMessage | States, "Panel · other states", "Details did not load" and "Changes with a filter that matches nothing" | glass-panel, glass-panel-burst-details-failed |
| GlassPanel | Components · panel, every group's panel, and the Changes, Checkouts and Work panels on States: same width, same height, lines at the same inset | glass-panel |
| Orchestrator task text | States, "Panel · orchestrator tabs", "Right panel · Details", the head, its three lines and the row under them within half a point | glass-panel |
| Handoff text | States, "Panel · orchestrator tabs", "Right panel · Notes and handoff", the head and both paragraphs within half a point | glass-panel |
| Subagent list | States, "Panel · Details, working burst", Subagents, the label, the row and the fold at the same offsets | glass-panel |
| Setup fold | States, "Panel · Details, working burst", Setup closed; "Panel · other states", "Details for a shell", Setup with its two facts, every line at the same height | glass-panel |
| TaskBlock | States, "Panel · Details, working burst" (three lines, a two-line finish) and "Panel · other states", "Details for a burst that just started" and "Details for a shell" (code), every line at the same height | glass-panel |
| Report body | States, "Panel · Report", the title and every line under it at the same height | glass-panel |
| Shell details | States, "Panel · other states", "Details for a shell", the label, the command and both buttons at the same offsets | glass-panel |
| Loading placeholder | States, "Panel · other states", "Details while loading", all ten bars at the same place and size | glass-panel |
| Reject reason form | States, "Panel · Report, verdict states", "After you press Reject…", 380 by 158, the words, the field and both buttons at the same place | glass-panel, glass-panel-burst-verdicts |
| Changes filter field | States, "Panel · Changes, filter and more menu", "Filter open", the field's box, its text and its clear mark at the same place | glass-panel |
| Burst Details | States, "Panel · Details, working burst" (380 by 524.5, every line within half a point but the pull request's second line, a point), "Panel · Details, merge waiting" (380 by 336) and "Panel · Details, merged" (380 by 302), both to the point | glass-panel-burst-details, glass-panel-burst-details-merge-waiting, glass-panel-burst-details-merged |
| Burst Changes | States, "Panel · Changes", 380 by 427, every line at the same height; "Panel · other states", "Changes with a filter that matches nothing", 380 by 210 and the field's 32, which Paper leaves out; "Panel · Changes, filter and more menu", "Filter open", 380 by 229, and "More menu open", 380 by 267, all to the point | glass-panel-burst-changes, glass-panel-burst-changes-no-match, glass-panel-burst-changes-filter, glass-panel-burst-changes-more |
| Changes more menu | States, "Panel · Changes, filter and more menu", "More menu open", 200 by 117, 78 under the panel's top and 16 in from its right edge, to the point | glass-panel-burst-changes-more, glass-overlays |
| Burst Report | States, "Panel · Report", 380 by 648.5, every line within half a point | glass-panel-burst-report |
| Shell Details | States, "Panel · other states", "Details for a shell", 380 by 281, every line to the point | glass-panel-shell-details |
| Orchestrator Details | States, "Panel · orchestrator tabs", "Right panel · Details, the orchestrator's own block", 380 by 320.5, every line within half a point | glass-panel-effort-details |
| Orchestrator Checkouts | States, "Panel · orchestrator tabs", "Right panel · Checkouts", 380 by 252.5, every line within half a point | glass-panel-effort-checkouts |
| Queued group | States, "Panel · orchestrator tabs", "Right panel · Checkouts, with a queue", 380 by 287, every line to the point | glass-panel-effort-checkouts-queued |
| Orchestrator Notes | States, "Panel · orchestrator tabs", "Right panel · Notes and handoff", 380 by 305, every line within half a point | glass-panel-effort-notes |
| Orchestrator Work | States, "Panel · orchestrator tabs", "Right panel · Work", 380 by 292, every line within half a point | glass-panel-effort-work |
| StateLine | Components · chat, "State line", all five lines at the same height, 619 by 212.5 | glass-chat |
| EventRow | Components · chat, "Event row", all five rows at the same height, 619 by 232.5 | glass-chat |
| ChatImage | Components · chat, "Activity row": the opened picture (593 by 296.5) and a cell of the two-image grid (292.5 wide with its name), bar for bar; the tile on "Agent text and user bubble", 120 square | glass-chat |
| ImageGrid | Components · chat, "Activity row": one picture, two halves and five at three to a row, every cell at the same place, the group 619 by 1321; two to a row on States, "Chat · states", "Images at 360 px" | glass-chat |
| ChatColumn | Screens, "Window · burst working", the chat, 876 by 1198, every row at the same height and within three points across; States, "Chat · turns, questions and menus", all nine, each 380 wide and the same height to the point (328, 392, 386, 434, 467, 230, 320, 320, 226); States, "Chat · states", all nine, each 360 by 520 (the images one 360 by 640), every line at the same height and within two points across | glass-chat-team-lead, glass-chat-load-failed, glass-chat-engine-stopped, glass-chat-host-unreachable, glass-chat-exited, glass-chat-finished, glass-chat-scrolled-up, glass-chat-shell, glass-chat-narrow-images, glass-chat-burst-working, glass-chat-running, glass-chat-steps, glass-chat-finished-turn, glass-chat-questions, glass-chat-stopped-kept, glass-chat-low-context, glass-chat-slash-menu, glass-chat-file-menu, glass-chat-just-started |
| ChatTopBar | Components · chat, "Chat top bar", both, 619 by 180.5, the names within two points and the buttons at the same place; with no effort and no terminal, and too narrow for the effort's name, on States, "Chat · states", "Team lead, new conversation" and "Host unreachable" | glass-chat |
| Composer | Components · chat, "Composer", all five, 619 by 552.5, every part within a point; two queued, joined under a pin, with a reason under a notice, and low context at 338 wide on States, "Chat · turns, questions and menus", examples 1, 4, 5 and 6 | glass-chat |
| CodeBlock | Components · chat, "Code block and day divider", both blocks and the divider at the same place, 619 by 212.5 | glass-chat |
| Notice | Components · chat, "Notice" (two buttons), 619 by 200.5; States, "Chat · states", "Team lead, new conversation" (symbol, no button) and "Engine stopped" (one button), every line to the point | glass-chat |
| UserBubble | Components · chat, "Agent text and user bubble", both bubbles, the tile and the not-sent line at the same place, 619 by 380.5 | glass-chat |
| AgentText | Components · chat, "Agent text and user bubble", the line at the same place | glass-chat |
| AskPin | Components · chat, "Pinned question and answer rows", 619 by 276.5, every line to the point; with its stepper and joined to the composer on States, "Chat · turns, questions and menus", example 4 | glass-chat |
| Slash menu | Components · chat, "Menu", 619 by 124.5; States, "Chat · turns, questions and menus", example 7, 378 by 224, each row within a point | glass-chat |
| @ menu | States, "Chat · turns, questions and menus", example 8, 378 by 224, each row within a point | glass-chat |
| Jump to latest | States, "Chat · states", "Scrolled up while it works": the button 122 by 28, centred, 8 above the composer, the whole chat 360 by 520 with every line at the same height | glass-chat-scrolled-up |
| Pinned question | States, "Chat · turns, questions and menus", example 4: the pin 338 by 208, 12 under the timeline, stepper within half a point | glass-chat |
| AnswerRow | Components · chat, "Pinned question and answer rows", the pin's three rows at the same place and 32 apart | glass-chat |
| ActivityRow | Components · chat, "Activity row", every row at the same height; live, thinking and line counts on States, "Chat · turns, questions and menus", example 2, 378 by 226, each row within two points across | glass-chat |

## Components

One entry per Paper component, alphabetical.

### A to C

- [x] **ActivityRow**: one-line row for a tool call, turn summary, kickoff or thinking.
  - States: icon command, read, image, edit, search, summary, brief, thinking; fold none, closed,
    open; added and removed counts each present or absent; live or not (brighter icon and label).
  - On demand: a folded row opens to tool rows, a picture or a diff; a live row to the steps so far.
  - A row that folds is one button, chevron and all; a row that does not is not pressable.
  - Not in Paper: what a row looks like under the pointer (nothing changes), and a live row
    that does not fold.
- [x] **AgentText**: the agent's message as plain text, no bubble. One state.
  - Not in Paper: markdown (headings, lists, links, tables). Rune's current rendering stays.
- [x] **AnswerRow**: one selectable answer with its key, label and note.
  - States: rest, picked; note present or absent.
  - Not in Paper: a row that is not picked takes the hover fill under the pointer.
- [x] **AskButton**: small answer or action button.
  - States: tone primary, secondary, text, needs, finished, failed.
- [x] **AskCard**: sidebar card for a block that is asking.
  - States: owner burst, effort; model claude, codex, none; any content in its slot (answer
    buttons, "Reply…" with VoiceButton, the reply field with VoiceButton, or only "Open").
  - Uses: PixelSymbol, ModelMark, AskButton.
  - Not in Paper, kept from Rune: the card's head is pressable and opens the conversation.
- [x] **AskPin**: the question pinned above the composer until answered.
  - States: kind burst, effort, lead; detail, code box, stepper ("1 of 3") and answers each present
    or absent; attached to the composer (flat bottom corners) or not.
  - Uses: PixelSymbol, AnswerRow. Icons: chevron left and right.
  - Paper draws two: an effort's question with detail, code and answers, and a burst's with code,
    stepper and answers, attached. The Team lead's kind and a pin with no code or no answers are
    built from the component's code only.
  - The stepper's arrows are 22-point buttons over their 14-point icons; nothing moves.
- [ ] **CenterPanel**: frosted container for the centre of the window.
  - States: fixed height or fit to content.
- [x] **ChangesSummary**: header of a changes list.
  - States: added, removed, compared line and divider each present or absent; filter off, on; more
    rest, open, none.
  - On demand: the more menu and the filter field.
  - The filter and more icons are 22-point buttons over their 14-point icons, so they can be
    pressed and focused; nothing moves.
- [x] **ChatColumn**: the whole chat: top bar, timeline, composer area.
  - States: framed or unframed; fixed height or fit; reading width (820).
  - Uses: ChatTopBar, UserBubble, AgentText, ActivityRow, Composer.
  - The reading width is the token `READING_W`. The caller hands the timeline as its own pane,
    so it can scroll; scrolling, and staying at the latest message, are not in Paper and stay
    as Rune has them.
  - The unframed chat has no fill of its own: the Window supplies it. `glass-chat-burst-working`
    shows the chat alone on a flat tint; the `glass-window-…` scenes show it in its window,
    where the colour behind it was compared too (see Window in "Checked against Paper").
  - A long detail is cut short a few points from where Paper cuts it (Paper cuts some at a
    word, Rune at a letter).
- [x] **ChatImage**: a picture in the chat.
  - States: size fit (full row), grid (share of a row), tile (120 square); file name present or
    absent.
  - Paper's picture is a stand-in of grey bars. The component frames the caller's picture;
    the gallery draws the same bars so the two can be compared.
  - Not in Paper: the full-size viewer a click opens. Paper's note says a fit picture is
    never taller than 60% of the window; no drawing shows one that tall, and the component
    does not know the window. The maintainer decided the limit is built when the real chat
    is wired, which knows the height that shows.
- [x] **ChatTopBar**: effort / block name with the terminal and panel toggles.
  - States: with effort or without (Team lead); machine name present or absent; terminal button
    shown or hidden; panel toggle lit or not. The `view` switch is retired: do not build it.
  - In a bar too narrow for both names the effort's is cut short first, as Paper's is. Paper's
    text boxes are a little wider than Rune's, so the cut falls two points apart.
  - Not in Paper: the toggles under the pointer (the hover fill, as the composer's buttons).
- [x] **CheckoutLane**: one checkout (branch) row with its agents and pull request facts.
  - States: fork line or main-checkout mark; finished or not; agents, trouble word, changes and
    number each present or absent; pull request none, open, failed, ready, merged.
  - Uses: PullRequestMark, LaneAgent.
  - Finished, and a failed or merged pull request, are built from the component's code only: no
    Paper drawing shows them. The lane is not pressable: Paper gives it a radius but no press.
- [x] **CodeBlock**: code or shell output.
  - States: with the language header and copy button, or without (a shell's screen).
  - Not in Paper: the copied state, syntax colours and the "Run" icon for shell code. The copy
    icon is a 22-point button over its 14-point icon; nothing moves.
  - A line too long for the block is never wrapped: the code scrolls sideways inside the
    block, under a header that stays put. Decided by the maintainer, not drawn; the chat
    page's "Code block with a line too long for it" sample shows it.
- [x] **Composer**: message box with queue, reason line and controls.
  - States: idle, ready, working (Stop); empty or with a draft; one queued message, or two
    ("Next", "Then"); reason line present or absent; low-context text with or without its action;
    joined to a pin above (flat top corners) or not; model claude, codex.
  - Uses: ModelMark, VoiceButton. Icons: remove, attach, send.
  - Not in Paper: the model picker menu, the attach picker, file chips, slash and @ menus.
  - With focus anywhere in it the composer's border is the text colour in place of the field
    line's, with no ring around it: decided by the maintainer, not drawn. The gallery's last
    sample on the chat page shows it once its field is pressed.
  - One queued message is labelled "Queued"; of several, the first is "Next" and each after it
    "Then". Paper draws at most two; only the first has "Send now".
  - Not in Paper, kept from Rune or built from the code only: a draft of several lines (the box
    grows with it), more than two queued messages, the low-context text without its
    action, and the attach and model buttons under the pointer (the hover fill). The remove
    icon is a 22-point button over its 14-point icon; nothing moves.
- [x] **ConfirmDialog**: confirmation with Cancel and a filled confirm button. One state.
  - Not in Paper: a scrim behind it.

### D to M

- [x] **DayDivider**: a date and time label between two rules. One state.
- [x] **DetailRow**: a label and value pair.
  - States: value in monospace or plain.
- [x] **DiffBlock**: a bordered box of diff lines. One state.
  - Uses: DiffLine.
  - Compared with plain lines only: no drawing puts numbered lines in a block.
- [x] **DiffLine**: one line of a diff.
  - States: full (numbered, coloured) or plain (in chat); change same, added, removed.
- [x] **EventRow**: a one-line log of what a block did.
  - States: kind burst, effort, lead; status running, asks, failed, unseen, waiting, idle; note
    present or absent; link (Brief, Report) with chevron present or absent.
  - Uses: PixelSymbol.
  - The sheet draws bursts only, and no waiting row. The link and its chevron are the button;
    the row is not pressable: Paper gives it a radius but no press. A note too long for the
    row is cut a few points earlier than in Paper, which keeps the space before its "…".
- [x] **FileRow**: a changed file with a fold chevron and line counts.
  - States: closed, open; change edited, new, deleted; each count present or absent.
  - Not in Paper, kept from Rune: the whole row is the button that folds it, a closed row takes
    the hover fill under the pointer, and a folder too long for the row is cut with "…".
- [x] **FoldLine**: the toggles for finished bursts and shells under an effort.
  - States: finished only, shells only, both; open none, finished, shells.
- [x] **FooterBar**: the sidebar's bottom bar.
  - States: Project link shown or hidden; usage ring none, ok, low, open.
  - On demand: the ring opens the UsagePopover.
- [x] **GlassPanel**: the right panel's glass shell.
  - States: framed or unframed.
  - Unframed is compared inside the Window, the only place Paper draws it.
- [x] **GlassSidebar**: the whole left sidebar.
  - States: framed or unframed; summary shown or hidden; amber "another project needs you" dot
    shown or hidden.
  - Uses: SearchField, SidebarRow, ZoneLabel, SetupGuide, FooterBar, HealthLine. Icons: collapse
    sidebar, chevron down, wordmark.
  - On demand: the project chevron opens the project menu.
  - Unframed is compared inside the Window, the only place Paper draws it: the tree takes the
    room left and the footer stays at the bottom.
- [x] **HealthLine**: a failure strip above the sidebar footer.
  - States: with or without the action.
- [x] **HoverCard**: a detail card for a block.
  - States: note shown or hidden; any list of facts.
  - Uses: HoverCardFact.
- [x] **HoverCardFact**: one label and value row in a hover card. One state.
- [x] **ImageGrid**: rows of chat images.
  - States: one, two or three per row; a short last row.
  - Uses: ChatImage.
  - One picture alone is full width, two are halves, more sit three to a row, and two to a
    row in a narrow chat. Paper draws the narrow chat at 360 wide and does not say at what
    width a chat counts as narrow. The maintainer decided it by the picture, not the chat:
    three to a row while each picture is at least 160 wide (the token `IMAGE_MIN_W`),
    otherwise two. The grid works it out from the width its caller gives it
    (`timeline_width`), and a test keeps an 820-wide chat at three and a 360-wide one at two.
  - The sheet draws one opened picture in a plain layer with the grid's insets; Rune uses the
    grid with one picture to a row.
- [x] **JumpToLatest**: a pill that jumps to the newest message. One state.
- [x] **LaneAgent**: the block working in a checkout.
  - States: status running, asks, failed, unseen, waiting, idle; name shown or hidden.
  - Uses: PixelSymbol.
  - Paper draws asks, running, unseen and idle here; failed and waiting are the same symbol the
    sidebar row draws.
- [x] **Menu**: the popup menu container.
  - States: width. Holds MenuItem, MenuDivider, MenuCaption.
- [x] **MenuCaption**: a section heading in a menu. One state.
- [x] **MenuDivider**: a separator in a menu. One state.
- [x] **MenuItem**: one menu row.
  - States: rest, hover; note, shortcut and check mark each present or absent; monospace label;
    danger (red label).
  - Not in Paper: disabled, submenu, leading icon.
- [x] **Meter**: a usage-limit bar with a label and value.
  - States: normal, low (amber).

### M to S

- [x] **ModelMark**: the mark for the harness that runs a row.
  - States: claude, codex, none (an empty slot that keeps the column).
  - Not in Paper: OpenCode and other harnesses. Rune's current marks stay for those.
- [x] **NoteRow**: a timestamped note, or the "Add a note…" field.
  - States: written note; empty field.
  - Not in Paper: the field while typing or focused.
- [x] **Notice**: a centred empty or blocked state.
  - States: symbol none, burst, effort, lead; no button, one, or two.
  - Uses: PixelSymbol, AskButton.
- [x] **PanelMessage**: a left-aligned load or error message in a panel.
  - States: text shown or hidden; button shown or hidden.
  - Uses: AskButton.
  - Paper draws it only with its text and button; without either it is built from the
    component's code.
- [x] **PanelTabs**: the right panel's tab strip.
  - States: burst (Details, Changes with count, Report when there is one, collapse button) or
    effort (Details, Checkouts, Work, Notes); each tab open or not.
  - Not in Paper: a closed tab brightens under the pointer, as every quiet control does.
- [x] **PixelSymbol**: the 8 by 8 pixel status symbol.
  - States: kind burst (circle), effort (lane), lead (rhombus); status running (dithered), asks,
    failed (cross cut out), unseen, waiting, idle.
  - Not in Paper: the motion of a running symbol. Paper calls it "dithered, moving" but draws one
    still frame; the Rune build steps the dither through eight frames.
- [x] **PullRequestMark**: a pull request state mark.
  - States: open, failed and ready (drawn alike); merged (purple merge curve); none (empty slot).
- **RowMenu**: not built, on purpose. No drawing in the file uses it: the sidebar sheet and every
  screen draw a row's menu with Menu at 190 wide, so Rune does too.
  - States: burst and Team lead ("Open in Rex", "Copy block id"); effort ("Sweep finished work…",
    "Archive effort…").
  - Uses: MenuItem.
- [x] **SearchField**: the sidebar's search box.
  - States: placeholder only.
  - Not in Paper: typed text, focus, clear.
- [x] **SectionHead**: a section title with an optional note and text actions ("Copy · Rewrite").
  - States: note present or absent; action present or absent.
- [x] **SetupGuide**: the setup progress card.
  - States: any count of steps done, from none to all.
- **SampleSidebar**: not a component to build. It is the reference arrangement of the sidebar on
  the storefront story, and the order to assemble in: Team lead (fold open) with dependency-bump
  and flaky-tests; the Efforts label; Checkout redesign (asks, "Asks to run a command") with the
  gift-cards ask card ("Reply…" and the voice button), payment-form, promo-codes, cart-summary,
  gift-cards-tests and the fold line; then Onboarding emails, Mobile nav and Search filters,
  closed. Footer: health line when the engine is stopped, setup guide, footer bar with the usage
  ring low. The window scenes' sidebar is this arrangement.
- **Retired, do not build**: Sidebar, SidebarRow, SidebarSection and RowSymbol are placed only on
  the "Old:" pages.

### S to Z

- [x] **StateLine**: one line with a block's state (symbol, word, detail) and up to two text actions.
  - States: kind burst, effort, lead; status running, asks, failed, unseen, waiting, idle (word is
    amber for asks, red for failed, green for unseen, else text); action present or absent; second
    action present or absent.
  - Uses: PixelSymbol.
  - The sheet draws a burst's line only; an effort's and the Team lead's differ by the symbol.
  - Not in Paper: an action brightens under the pointer, as every quiet control does.
- [x] **TaskBlock**: label, task text and done condition for what a block was asked to do.
  - States: plain text or code (monospace); finish line present or absent.
  - No drawing places it as code: the shell's Details draws the same values as plain layers,
    and the code state is compared with that.
- [x] **SidebarRow**: one row of the sidebar's list.
  - States: kind burst, effort, lead, summary, shell; status running, asks, failed, unseen, waiting,
    idle; nested or not; note present or absent; owner present or absent (burst and shell only);
    pull request open, failed, ready, merged, none; model claude, codex, none; fold none, open,
    closed; rest, hover, selected; shell port present or absent.
  - Uses: PixelSymbol, PullRequestMark, ModelMark. Icons: terminal, chevron down and right, more.
  - On demand: hover swaps the model mark (or port) for the more button, which opens the row menu.
  - Not in Paper: the chevron and the more button are 22-point buttons over their 14-point
    slots, so they can be pressed and focused; nothing moves. The summary kind is drawn only in
    the burst panel's Subagents.
- [x] **UsagePopover**: floating panel with usage for each pinned subscription or gateway.
  - States: width; one UsageProvider per provider. Header "Usage" and the link "Choose what shows
    here".
  - Uses: UsageProvider, UsageRow.
  - Not in Paper: what "Choose what shows here" opens.
- [x] **UsageProvider**: one provider's block inside the usage popover.
  - States: mark claude, codex, none (plain square); divider above present or absent.
  - Uses: ModelMark, UsageRow.
- [x] **UsageRow**: one limit or spend line with an optional bar.
  - States: normal or low (amber value and bar); bar shown when fill is above 0, hidden at 0.
- [x] **UserBubble**: a message the user sent.
  - States: sent; not sent ("Not sent: reason", Retry, Discard); with or without an image tile.
  - Uses: ChatImage.
  - Not in Paper: more than one attached picture, and Retry and Discard under the pointer
    (they brighten, as every quiet control does).
- [x] **VerdictBar**: the verdict on a burst, with override buttons.
  - States: waiting (Accept, Reject…); accepted (Reject…); rejected (none); none, no orchestrator
    (Accept, Reject…); you accepted (Reject…); you rejected (none).
  - Uses: AskButton.
  - "Reject…" opens the Reject reason form in the bar's place, as the maintainer decided.
- [x] **VoiceButton**: bare microphone that toggles dictation.
  - States: rest, listening (filled capsule, text colour).
  - Built so far without: listening.
- [x] **Window**: the whole window: sidebar, chat column, optional right panel.
  - States: panel open or closed.
  - Uses: GlassSidebar, ChatColumn, ChatTopBar, GlassPanel, PanelTabs.
  - Its own layer, `ui/window`, the last: one glass pane as large as the room it is given,
    the unframed sidebar at the left, the chat under the chat's tint taking what is left, and
    the unframed panel at the right while it is open. The chat and the panel each start at a
    hairline that takes a point of room, as the pane's own border does.
  - The five windows on Screens are the scenes `glass-window-…`, on SampleSidebar's data. The
    button at the right of the chat's top bar closes and opens the panel, and a burst's panel
    closes from its own button too. The sidebar's menus and popover open over the window as
    they do over the sidebar alone.
  - Not in Paper, so the preview's own: the room around the window (each scene keeps its
    artboard's), which tab opens when an orchestrator's tab is pressed (each tab's lines are
    the States drawings'), where focus goes when the panel closes (to the top bar's button),
    and what is behind the sidebar's fold line (the finished bursts and shells of "Sidebar
    alone"). Pressing a sidebar row lights it and leaves the chat as it is.
  - Decided by the maintainer for the real app: the window fills the app's window with no
    room around it, and a window too narrow for its three parts keeps what Rune does today,
    checked when the window is wired.
  - Not built, because Paper draws none of it: a window too narrow for its three parts, the
    sidebar hidden, and the panel or sidebar sliding in or out.
- [x] **WorkRow**: a pull request or ticket row with status and an optional action button.
  - States: kind ticket, pull request; tone plain, needs, failed, merged; linked ticket present or
    absent; action button present or absent.
  - Uses: PullRequestMark, AskButton. Icon: ticket.
- [x] **ZoneLabel**: hairline and heading with optional filter, add and fold controls.
  - States: filter none, off, on; add present or absent; fold none, open, closed.
  - On demand: the filter button opens the filter menu; the plus opens the new-effort form.
  - Lives in `ui/controls`, because the right panel's sections start with it too. Fold closed
    is compared on the burst panel's Setup; fold open is built from the component's code only.
