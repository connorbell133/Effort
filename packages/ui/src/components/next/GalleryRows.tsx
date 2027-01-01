// The gallery's rows, on the sample story: the storefront project's Checkout redesign effort.
import { useState } from "react";

import { AskCard, ReplyField } from "./AskCard";
import { Button } from "./Button";
import { ActivityRow, EventRow, StateLine } from "./ChatLines";
import { Menu, MenuDivider, MenuItem, MenuPopup, MenuTrigger } from "./Floating";
import { Section } from "./GalleryParts";
import { DetailList, DetailRow, DiffBlock, DiffLine, FileRow, WorkRow } from "./PanelRows";
import { MoreButton, TreeRow } from "./TreeRow";

const rowMenu = (
  <Menu>
    <MenuTrigger render={<MoreButton />} />
    <MenuPopup width={190} side="right">
      <MenuItem label="Open in Rex" />
      <MenuItem label="Copy block id" />
      <MenuDivider />
      <MenuItem label="Archive" danger />
    </MenuPopup>
  </Menu>
);

export function GalleryRows() {
  const [selected, setSelected] = useState("cart-summary");
  const [open, setOpen] = useState(true);
  const [listening, setListening] = useState(false);
  const [sent, setSent] = useState("");
  const [file, setFile] = useState(true);
  const [steps, setSteps] = useState(false);
  const row = (name: string) => ({ name, selected: selected === name, onOpen: () => setSelected(name), menu: rowMenu });

  return (
    <>
      <Section title="Tree row and ask card" note="Click a row to select it. Hover a row for its menu. The chevron folds the effort.">
        <div className="flex max-w-75 flex-col">
          <TreeRow kind="lead" status="waiting" {...row("Team lead")} fold={{ open: false, onToggle: () => {} }} />
          <TreeRow kind="effort" status="asks" {...row("Checkout redesign")} note={open ? undefined : "gift-cards is asking"} fold={{ open, onToggle: () => setOpen((o) => !o) }} />
          {open ? (
            <>
              <TreeRow kind="burst" status="running" nested {...row("cart-summary")} pullRequest="open" harness="claude" />
              <TreeRow kind="burst" status="unseen" nested {...row("payment-form")} pullRequest="ready" harness="codex" />
              <TreeRow kind="burst" status="asks" nested {...row("gift-cards")} harness="claude" />
              <AskCard name="gift-cards" harness="claude" question="Refund to store credit now, or wait for the payments API?">
                <Button tone="primary">Store credit now</Button>
                <Button>Wait for the API</Button>
                <Button tone="text">Reply…</Button>
              </AskCard>
              <AskCard
                name="gift-cards"
                harness="claude"
                question="Refund to store credit now, or wait for the payments API? The payments API would let a refund go back to the original card, but its sandbox is down until Thursday and the store credit path already has tests. Waiting blocks the refund screen."
                onOpen={() => setSelected("gift-cards")}
              >
                <ReplyField onSend={setSent} voice={{ listening, onClick: () => setListening((on) => !on) }} />
              </AskCard>
              <TreeRow kind="burst" status="failed" nested {...row("promo-codes")} note="3 tests failing" pullRequest="failed" harness="claude" />
              <TreeRow kind="burst" status="idle" nested {...row("order-emails")} pullRequest="merged" harness="claude" />
              <TreeRow kind="shell" status="running" nested {...row("pnpm dev")} owner="cart-summary" port=":5173" />
              <TreeRow kind="shell" status="failed" nested {...row("pnpm test --watch")} />
            </>
          ) : null}
          <TreeRow kind="effort" status="idle" {...row("Onboarding emails")} fold={{ open: false, onToggle: () => {} }} />
        </div>
        <p className="text-fact text-quiet">{sent ? `Sent: ${sent}` : "No reply sent yet"}</p>
      </Section>

      <Section title="Panel rows" note="A fact, a ticket or pull request, a changed file and its diff.">
        <div className="flex max-w-90 flex-col">
          <DetailList>
            <DetailRow label="Branch" value="cart-summary" code />
            <DetailRow label="Folder" value="~/dev/storefront/.worktrees/cart-summary" code />
            <DetailRow label="Started" value="Today, 2:14 PM" />
          </DetailList>
          <WorkRow kind="pullRequest" title="Rebuild the payment form" ticket="EFT-212" reference="#126" status="Ready to merge" tone="needs" action={{ label: "Open pull request", onClick: () => {} }} />
          <WorkRow kind="pullRequest" title="Add promo codes to checkout" reference="#133" status="3 checks failing" tone="failed" />
          <WorkRow kind="pullRequest" title="Send order emails" ticket="EFT-211" reference="#119" status="Merged" tone="merged" />
          <WorkRow kind="ticket" title="Gift card refunds" reference="EFT-217" status="In progress" />
          <FileRow name="CartSummary.tsx" folder="src/checkout" added={96} removed={31} open={file} onToggle={() => setFile((o) => !o)} />
          {file ? (
            <DiffBlock className="mx-(--space-pad) my-1">
              <DiffLine number={41} code="  const items = useCart();" />
              <DiffLine number={42} change="removed" code="  const total = sum(items);" />
              <DiffLine number={42} change="added" code="  const totals = useTotals(items);" />
              <DiffLine number={43} code="  return <Summary totals={totals} />;" />
            </DiffBlock>
          ) : null}
          <FileRow name="totals.ts" folder="src/checkout" added={58} change="new" open={false} onToggle={() => {}} />
          <FileRow name="OldSummary.tsx" folder="src/checkout/legacy" removed={6} change="deleted" open={false} onToggle={() => {}} />
        </div>
      </Section>

      <Section title="Chat lines" note="What the agent did, what a burst did, and the block's state with the next thing to do.">
        <div className="flex max-w-160 flex-col">
          <ActivityRow icon="brief" label="Kickoff from Effort" detail="Rebuild the cart summary on the new totals hook" fold={{ open: false, onToggle: () => {} }} />
          <ActivityRow icon="summary" label="Worked for 4m" detail="6 edits, 3 commands" fold={{ open: steps, onToggle: () => setSteps((o) => !o) }} />
          {steps ? (
            <div className="flex flex-col pl-(--space-indent)">
              <ActivityRow icon="read" label="Read" detail="src/checkout/CartSummary.tsx" />
              <ActivityRow icon="edit" label="Edit" detail="src/checkout/totals.ts" added={12} removed={3} fold={{ open: false, onToggle: () => {} }} />
              <ActivityRow icon="command" label="Run" detail="pnpm test totals" />
              <ActivityRow icon="image" label="Viewed" detail="cart-summary-before.png" fold={{ open: false, onToggle: () => {} }} />
            </div>
          ) : null}
          <ActivityRow icon="command" label="Running the checkout tests" detail="2m 10s" live />
          <DiffBlock className="my-1">
            <DiffLine plain change="removed" code="return subtotal + tax;" />
            <DiffLine plain change="added" code="const cents = Math.round(subtotal * 100);" />
            <DiffLine plain change="added" code="return (cents + taxCents(cents)) / 100;" />
          </DiffBlock>
          <EventRow kind="burst" status="running" name="cart-summary" event="started" link={{ label: "Brief", onClick: () => {} }} time="2:14 PM" />
          <EventRow kind="burst" status="unseen" name="payment-form" event="reported done" note="Pull request #126 is ready to merge" link={{ label: "Report", onClick: () => {} }} time="2:31 PM" />
          <EventRow kind="burst" status="asks" name="gift-cards" event="asks" note="Refund to store credit now, or wait for the payments API?" time="2:40 PM" />
          <EventRow kind="burst" status="failed" name="promo-codes" event="failed" note="3 tests failing" time="2:52 PM" />
          <StateLine kind="burst" status="running" word="Working" detail="1m 05s" action={{ label: "Stop", onClick: () => {} }} />
          <StateLine kind="burst" status="asks" word="Asked you" detail="4 minutes ago" />
          <StateLine kind="burst" status="failed" word="Exited" detail="The harness stopped with an error" action={{ label: "Restart", onClick: () => {} }} second={{ label: "Open in Rex", onClick: () => {} }} />
          <StateLine kind="burst" status="unseen" word="Finished" detail="Pull request #126 is ready to merge" action={{ label: "Report", onClick: () => {} }} />
        </div>
      </Section>
    </>
  );
}
