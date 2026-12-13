import { useState } from "react";
import type { Block } from "../../../../../engine/node/src/shared/effort";
import { api, refreshEffortHome } from "~/lib/api";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { toastManager } from "./ui/toast";

export function WorkReviewActions({ effort, block, reportAt }: { effort: string; block: Block; reportAt?: string }) {
  const retry = block.verdict?.delivery === "not_sent" && block.verdict.done === reportAt ? block.verdict : null;
  const [rejecting, setRejecting] = useState(!!retry);
  const [text, setText] = useState(retry?.text ?? "");
  const [busy, setBusy] = useState(false);
  const review = api.reviewAction;
  const expectedRound = block.work_round;
  if (!review || expectedRound === undefined || block.role !== "agent") return null;
  if ((block.verdict?.delivery === "unknown" || block.verdict?.delivery === "sending") && block.verdict.done === reportAt)
    return <p className="ps-9 pe-2.5 pt-1.5 text-xs text-muted-foreground">Rex did not confirm the rejection. Check the block.</p>;

  const submit = async (op: "verdict.accept" | "verdict.reject") => {
    setBusy(true);
    try {
      await review(effort, {
        op, text: op === "verdict.reject" ? text : "", block: block.id,
        expectedRound, expectedCheckout: block.checkout || block.cwd || null, expectedDone: reportAt,
      });
      setRejecting(false);
      setText("");
      toastManager.add({ type: "success", title: op === "verdict.accept" ? "Work accepted" : "Rejection sent" });
    } catch (error) {
      toastManager.add({ type: "error", title: "Could not record verdict", description: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
      void refreshEffortHome(effort);
    }
  };

  return rejecting ? (
    <form className="flex flex-wrap items-center gap-1.5 ps-9 pe-2.5 pt-1.5" onSubmit={(event) => {
      event.preventDefault();
      if (text.trim() && !busy) void submit("verdict.reject");
    }}>
      <Input size="sm" className="w-56" value={text} onChange={(event) => setText(event.currentTarget.value)}
        disabled={busy || !!retry} placeholder="What is missing?" aria-label="What is missing?" />
      <Button type="submit" size="xs" disabled={!text.trim() || busy}>Send rejection</Button>
      <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => setRejecting(false)}>Cancel</Button>
    </form>
  ) : (
    <div className="flex flex-wrap items-center gap-1.5 ps-9 pe-2.5 pt-1.5">
      <Button size="xs" variant="outline" disabled={busy} onClick={() => void submit("verdict.accept")}>Accept work</Button>
      <Button size="xs" variant="ghost" disabled={busy} onClick={() => setRejecting(true)}>Reject work</Button>
    </div>
  );
}
