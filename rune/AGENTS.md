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
