// The gallery's right panel: both tab sets on the storefront sample story, and the states a panel can be in.
import { useState } from "react";

import type { DiffFile } from "../../shared/effort";
import { Sample, Section } from "./GalleryParts";
import type { BurstDetails, LaneView, PanelWork, VerdictState } from "./Panel.logic";
import { BurstPanel, EffortPanel, type PanelNote } from "./PanelViews";

const file = (path: string, status: DiffFile["status"], additions: number, deletions: number, patch = ""): DiffFile => ({ path, old_path: null, status, additions, deletions, binary: false, patch, truncated: false });

const FILES = [
  file(
    "src/checkout/CartSummary.tsx",
    "modified",
    96,
    31,
    "@@ -41,6 +41,7 @@ export function CartSummary() {\n   const items = useCart();\n-  const total = sum(items);\n+  const totals = useTotals(items);\n+  const { tax, shipping } = totals;\n \n   return (\n-    <Total value={total} />\n+    <Totals {...totals} label={shipping ? \"Total with shipping\" : \"Total\"} tax={tax} />\n",
  ),
  file("src/checkout/totals.ts", "added", 58, 0, "@@ -0,0 +1,3 @@\n+export function totals(items: Item[]) {\n+  return items.reduce(add, ZERO);\n+}\n"),
  file("src/checkout/totals.test.ts", "added", 28, 0, "@@ -0,0 +1,2 @@\n+test(\"adds tax and shipping\", () => {\n+  assert.equal(totals(CART).total, 4280);\n"),
  file("src/checkout/legacy/OldSummary.tsx", "deleted", 0, 6, "@@ -1,2 +0,0 @@\n-export function OldSummary() {\n-  return <Total value={sum(useCart())} />;\n"),
];

const pullRequest = (reference: string, ticket: string, title: string, status: string, tone: PanelWork["tone"]): PanelWork => ({ key: reference, kind: "pullRequest", title, ticket, reference, status, tone, url: "https://example.test/pull" });

const CART: BurstDetails = {
  shell: false,
  text: "Show tax and shipping in the cart summary, with a totals reducer the payment form can reuse. Keep the old summary behind checkout_v2.",
  finish: "Until green, with checks: test, typecheck",
  work: [pullRequest("#131", "EFT-214", "Show tax and shipping in the cart summary", "Checks running", "plain")],
  context: { used: 62, low: false },
  subagents: [{ id: "s1", name: "Explore checkout routes", model: "Haiku 4.5" }],
  finishedSubagents: 3,
  setup: [
    { label: "Profile", value: "ui" },
    { label: "Model", value: "Sonnet 5.6" },
    { label: "Folder", value: "~/dev/storefront/.worktrees/cart-summary", code: true },
    { label: "Branch", value: "cart-summary", code: true },
  ],
  port: null,
};

const PAYMENT: BurstDetails = {
  ...CART,
  text: "Rebuild the payment form on the new field components, with card and gift card side by side.",
  work: [pullRequest("#126", "EFT-212", "Rebuild the payment form", "Ready to merge", "needs")],
  context: { used: 88, low: true },
  subagents: [],
  finishedSubagents: 0,
};

const SHELL: BurstDetails = {
  shell: true,
  text: "pnpm dev --port 5173",
  finish: "",
  work: [],
  context: null,
  subagents: [],
  finishedSubagents: 0,
  setup: [
    { label: "Started by", value: "payment-form" },
    { label: "Folder", value: "~/dev/storefront/.worktrees/payment-form", code: true },
  ],
  port: 5173,
};

const REPORT = `# Payment form

The payment form is rebuilt on the new field components. A gift card sits beside the card field and covers part or all of the total.

## What changed

- Card, expiry and security code are one field group with one error line.
- A gift card that does not cover the total leaves the rest to the card.

## Checked

- 22 tests added, all passing. Typecheck passes.
- Paid one order with a card and one split with a gift card, in the local shop.

## Not done

- Refunds to a gift card. They still go to the original card.`;

const lane = (branch: string, over: Partial<LaneView> = {}): LaneView => ({ key: branch, branch, fork: true, finished: false, trouble: "", changes: "", pullRequest: null, number: "", agents: [], ...over });

const LANES = [
  lane("main", { fork: false }),
  lane("checkout-redesign", { agents: [{ id: "o", name: "Checkout redesign", status: "asks" }] }),
  lane("cart-summary", { changes: "3 uncommitted", pullRequest: "open", number: "#131", agents: [{ id: "c", name: "cart-summary", status: "running" }] }),
  lane("gift-cards", {
    changes: "7 uncommitted",
    trouble: "Two writers",
    agents: [
      { id: "g", name: "gift-cards", status: "asks" },
      { id: "p", name: "promo-codes", status: "failed" },
    ],
  }),
  lane("payment-form", { pullRequest: "ready", number: "#126", agents: [{ id: "f", name: "payment-form", status: "unseen" }] }),
  lane("order-totals", { finished: true, pullRequest: "merged", number: "#119" }),
];

const WORK: PanelWork[] = [
  { key: "EFT-210", kind: "ticket", title: "Checkout redesign", reference: "EFT-210", status: "1 done · 2 in review · 1 in progress", tone: "plain" },
  PAYMENT.work[0]!,
  CART.work[0]!,
  pullRequest("#119", "EFT-211", "Order summary totals", "Merged", "merged"),
];

const HANDOFF = "The payment form is rebuilt and ready to merge (#126). The cart summary is in review (#131). Promo codes has 3 failing tests.\n\nOpen question: store credit now or wait for the API.";

export function GalleryPanel() {
  const [verdict, setVerdict] = useState<VerdictState>("waiting");
  const [showFinished, setShowFinished] = useState(false);
  const [notes, setNotes] = useState<PanelNote[]>([
    { key: 2, time: "2:40 PM", text: "Keep the old summary behind checkout_v2 until Friday." },
    { key: 1, time: "11:05 AM", text: "Gift cards wait on the store credit API." },
  ]);
  const [opened, setOpened] = useState("");
  const lanes = LANES.filter((l) => showFinished || !l.finished);
  const shell = { framed: true, onOpenLink: setOpened };
  return (
    <Section title="Panel" note={opened ? `Would open ${opened}` : "The two tab sets. A burst or shell: Details, Changes, Report. An orchestrator: Details, Checkouts, Work, Notes."}>
      <Sample label="Burst, working: cart-summary">
        <BurstPanel {...shell} details={CART} changes={{ files: FILES, compared: "cart-summary, since it branched from main" }} onCollapse={() => setOpened("nothing: this closes the panel")} />
      </Sample>
      <Sample label="Burst, finished: payment-form, report written">
        <BurstPanel
          {...shell}
          details={PAYMENT}
          changes={{ files: FILES.slice(0, 2), compared: "payment-form, since it branched from main" }}
          report={REPORT}
          verdict={{ state: verdict, reason: "refund tests are missing" }}
          onAccept={() => setVerdict("youAccepted")}
          onReject={() => setVerdict("youRejected")}
          initialTab="report"
        />
      </Sample>
      <Sample label="Orchestrator: Checkout redesign">
        <EffortPanel
          {...shell}
          details={{
            status: "Needs you",
            task: "Redesign the checkout: payment form, cart summary and gift cards. One writer per checkout; check each report before it reaches me.",
            rows: [
              { label: "Ticket", value: "EFT-210 Checkout redesign" },
              { label: "Checkout", value: "checkout-redesign", code: true },
              { label: "Model", value: "Fable 5.2" },
              { label: "Changes", value: "None" },
            ],
            context: { used: 36, low: false },
          }}
          checkouts={{ lanes, finished: 1, trouble: 1 }}
          showFinished={showFinished}
          onShowFinished={setShowFinished}
          work={WORK}
          notes={notes}
          onAddNote={(text) => setNotes([{ key: notes.length + 1, time: "Now", text }, ...notes])}
          handoff={{ text: HANDOFF, written: "3:10 PM", actions: [{ label: "Copy", onClick: () => setOpened("nothing: this copies the handoff") }, { label: "Rewrite", onClick: () => setOpened("nothing: this writes a new handoff") }] }}
        />
      </Sample>
      <Sample label="Shell">
        <BurstPanel {...shell} details={SHELL} onStop={() => setOpened("nothing: this stops the shell")} />
      </Sample>
      <Sample label="Just started">
        <BurstPanel {...shell} details={{ ...SHELL, shell: false, text: "Add promo codes to checkout: one code per order, checked against the promotions service.", port: null, setup: CART.setup }} />
      </Sample>
      <Sample label="Loading">
        <BurstPanel {...shell} details={null} />
      </Sample>
      <Sample label="Did not load">
        <BurstPanel {...shell} details={null} error={{ title: "Details for cart-summary did not load", text: "Check that the Effort engine is running, then try again.", onRetry: () => setOpened("nothing: this loads it again") }} />
      </Sample>
    </Section>
  );
}
