# Rune native client — architecture and change guide

Apply the root repository rules and the Linear implementation and regression plan. This guide
applies to the native client only; Electron and the existing engine remain the behavioral
and authoritative baseline respectively.

Use `.agents/skills/untangle-codebase/SKILL.md` (installed at the revision in
`skills-lock.json`) for deliberate structural review. Do not interpret an untangling review as
permission to expand a port ticket into a cross-client refactor.

## Design for change locality

- Keep code that must change together in the same feature or domain, including its state
  transitions, invariants and tests. Keep behavior that changes for different reasons separate.
  Do not split a small workflow into layers simply to follow a pattern.
- Keep one Cargo package. Introduce another abstraction only when a second concrete consumer
  needs it or a real boundary requires it. Favor small, deep modules with purposeful public
  interfaces; avoid forwarding wrappers, speculative factories, generic configuration and
  unnecessary re-exports.
- Keep dependency direction explicit: presentation depends on stable view/domain state, not
  transport internals. Engine-facing code binds to the published protocol and capabilities,
  never to Rune elements. Put I/O and ownership/resource lifecycle at their boundaries.
- Avoid hidden coupling through global state, shared mutable stores, filenames, implicit
  call order, duplicated identifiers, or incidental widget IDs. Make identity, generation,
  scope and lifetime explicit in types and entry points.
- Treat special cases as missing requirements. Before adding branches for one caller, host,
  worker or timing scenario, ask whether a single explicit rule would handle the domain.
  Keep necessary distinctions (for example engine vs Rex readiness, host vs local ownership,
  capability-based operations) rather than deleting them for superficial simplicity.

## Required port invariants

- The engine owns resource identity, capabilities, validation and operation recovery. Keep
  client selection, presentation and focus local; never infer an authoritative worker by name.
- Each host has its own connection lifecycle. Requests and subscriptions carry the original
  host/resource and view generation, and only the current generation may update the view.
  A completed write remains scoped to its original immutable operation record.
- Reconcile Board revisions and patches before rendering; retain unrelated fields, reject
  retired epochs, and resynchronize explicitly on gaps or overflow. Preserve ordering for
  terminal bytes and scope input, resize and teardown to the exact attachment lifetime.
  Never replay a paste or uncertain write automatically.
- Keep pure state transitions testable independently of Rune and the transport. Use controlled
  events/barriers and portable fixtures under `tests/fixtures/rune/`; avoid sleeps as a
  substitute for deterministic sequencing. Test the behavior and outbound dispatches, not
  implementation details. Retain native Mac proof for actual platform behavior.
- Share construction between native execution and headless smoke. Keep render I/O-free and
  bounded; instrument only meaningful performance and lifecycle behavior.

## Make each screen operable by agents

- Give every interactive control and meaningful region, row, and status a stable Rune
  key. Rune exposes keyed semantic nodes to its accessibility tree and maps their keys
  to macOS accessibility identifiers. Derive repeated target IDs from the control's
  purpose and the authoritative host and resource IDs. Preserve IDs across rerenders,
  reordering, renames, and localization, and keep them unique within the window.
- Use the correct accessibility role, action, name, and states. Keep the visible name
  concise and add a description for context an operator needs before acting. For example,
  **Send** can describe its effect as “Send the current draft to the selected worker on
  this host.” For consequential actions, expose the recipient and effect in the
  confirmation. Keep secrets and transcript content out of identifiers and descriptions.
- Exercise the workflow by inspecting the accessibility tree and targeting named IDs.
  Assert the role, name, relevant description, available actions, and state after acting.
  For repeated controls, verify an agent selects the correct host and resource even when
  labels match or the rows reorder. Verify native macOS accessibility on a live window.

## Build the redesign from Paper, smallest parts first

The redesign's only source is the Paper file "Effort sidebar". For redesign work it replaces the
renderer as the thing to match: take every size, colour and state from Paper, never from the
React renderer, old Rune drawing code or an earlier port, and do not ask the maintainer what a
component should look like when Paper shows it.

- List before building: read Paper's Foundations and Components pages and list every component
  with its variants and states, including those that only show on demand (menus, popovers,
  dialogs, usage meters, empty, loading and error states).
- Build in `src/ui/`, smallest first: tokens, marks, controls, menus and popovers, rows, then
  regions. One file per Paper component, named after it, in its layer's folder; the folder's
  `mod.rs` re-exports it, and a test keeps a layer from importing one below it. Show each component in every state in a gallery scene and compare it with its Paper
  drawing before starting the next.
- Assemble a screen only from components already built and checked. A component that is not
  built yet stays an unticked item on the list, named in the commit; never draw a one-off
  stand-in for it inside a screen.
- The work lands in steps on one branch, so an incomplete list is fine. A component that
  differs from its Paper drawing is not.

One component at a time, and each one goes through every step before the next starts:

1. Read its code in Paper, and find every place the file draws it (search by component across
   all pages, not only the sheet you have open).
2. Build it, and show every variant and state in the gallery.
3. Put the gallery picture beside each Paper drawing, and measure the rendered sizes against
   Paper's to the point. Fix every difference, or record it under "Where Paper disagrees with
   itself" in `docs/redesign-components.md`.
4. Tick it in the list and add its row to "Checked against Paper": the drawing it was compared
   with and the gallery scene. A test fails when a tick has no row.
5. Do not commit a layer with a component of that layer still marked `[~]` unless the commit
   message names it and says why.

"Built from Paper's numbers" is not a check. If Paper has no drawing of a component, say so in
the list and to the maintainer; do not tick it.

## Match the renderer by measurement

Compare every screen against Effort's React renderer (`packages/ui`) in the same viewport
size, backing scale, theme, fixture and interaction state (what is open, focused, typed and
scrolled), never by eye across mismatched states. Take sizes, colours and assets from the
renderer's source and tokens, and measure both renders. Keep a geometry regression test for
the screen's critical components, and record any remaining difference in the PR rather than
calling the screen identical.

## Review gate

For every PR, identify the concrete behavior and affected domain, check the dependency
direction and review hidden dependencies, needless coupling, duplicated logic, pass-through
wrappers, dead code and special cases. Document exceptions that remain and why. Keep a short
decision record for material structural changes and their affected acceptance criteria.
Write comments for non-obvious external constraints or invariants, not lines that restate code.
Prefer regression tests that would fail on an observable break and keep existing coverage
unless a change proves it redundant.

Use the repo's normal checks and Linear evidence process. Report exact build/test commands,
results and unverified acceptance criteria. Do not waive the terminal decision gate,
real-Mac evidence, or release-owner authority. Do not widen a ticket or release dependents
without a verified merged deliverable.
