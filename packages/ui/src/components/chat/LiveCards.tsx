// Above the composer, for a block whose channel has them (BlockModels.channel): the approval questions its harness asks
// now, answered here over its server (the same question stays answerable in its terminal; either answer closes both),
// and the message it is writing, as it streams. Both are live state: the transcript row replaces the text when it lands.
import { need } from "../../lib/bridge";
import { useGT } from "../../lib/i18n";
import { ShieldQuestionIcon } from "lucide-react";
import { useState } from "react";
import type { Approval, Channel } from "../../shared/effort";
import { api, useBlockLive } from "../../lib/api";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { errorText } from "../../lib/errorText";

export function LiveCards({ effort, blockId, channel }: { effort: string; blockId: string; channel: Channel | undefined }) {
  const live = useBlockLive(channel?.approvals || channel?.live ? blockId : null);
  if (!live || (!live.approvals.length && !live.text)) return null;
  return (
    <div className="mb-1.5 flex flex-col gap-1.5">
      {channel?.live && live.text ? (
        <div data-live-text className="max-h-32 overflow-y-auto rounded-xl border border-border/65 bg-card px-3 py-2 text-sm whitespace-pre-wrap text-muted-foreground">
          {live.text}
        </div>
      ) : null}
      {channel?.approvals ? live.approvals.map((a) => <ApprovalCard key={String(a.id)} effort={effort} blockId={blockId} a={a} />) : null}
    </div>
  );
}

function ApprovalCard({ effort, blockId, a }: { effort: string; blockId: string; a: Approval }) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const answer = async (decision: "accept" | "acceptForSession" | "decline") => {
    setBusy(true);
    try {
      await need("approve")(effort, blockId, a.id, decision);
    } catch (e) {
      setBusy(false);
      toastManager.add({ type: "error", title: gt`Could not answer`, description: errorText(e) });
    }
  };
  const title = a.kind === "command" ? gt`Run this command?` : gt`Allow this file change?`;
  return (
    <section aria-label={title} data-approval-card className="rounded-xl border border-border/65 bg-card px-3 pt-2 pb-2">
      <h3 className="flex items-center gap-1.5 text-2xs font-medium text-muted-foreground select-none">
        <ShieldQuestionIcon className="size-3" aria-hidden />
        {title}
      </h3>
      {a.reason ? <p className="mt-1 text-sm">{a.reason}</p> : null}
      {a.command ? <pre className="mt-1 max-h-24 overflow-auto rounded-md bg-muted px-2 py-1 font-mono text-xs whitespace-pre-wrap">{a.command}</pre> : null}
      {a.files.length ? <p className="mt-1 font-mono text-xs text-muted-foreground">{a.files.join(", ")}</p> : null}
      <div className="mt-2 flex flex-wrap gap-1.5">
        <Button size="xs" disabled={busy} onClick={() => void answer("accept")}>
          {gt`Yes`}
        </Button>
        <Button size="xs" variant="outline" disabled={busy} onClick={() => void answer("acceptForSession")}>
          {gt`Yes, don't ask again`}
        </Button>
        <Button size="xs" variant="ghost-muted" disabled={busy} onClick={() => void answer("decline")}>
          {gt`No`}
        </Button>
      </div>
    </section>
  );
}
