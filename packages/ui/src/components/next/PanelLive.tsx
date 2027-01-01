// The redesign's right panel on real data: the open block's board, session, diff and report, and for an
// orchestrator its effort's checkouts, work, notes and handoff.
import { useState } from "react";

import { api, useBlockSessionState, useDiffState, useEffortHomeState, useLiveState } from "../../lib/api";
import { errorText } from "../../lib/errorText";
import type { Block, BlockDiff, EffortHome } from "../../shared/effort";
import { ConfirmDialog } from "./Floating";
import { burstDetails, checkoutLanes, effortDetails, verdictView, workRows } from "./Panel.logic";
import { BurstPanel, EffortPanel } from "./PanelViews";

type Shell = { framed?: boolean; onCollapse?: () => void; initialTab?: string };

const openLink = (url: string) => void window.open(url, "_blank", "noopener");

const compared = (diff: BlockDiff) =>
  diff.source === "pr" ? "From its pull request" : (diff.comparison ?? [diff.branch, diff.base ? `against ${diff.base}` : null].filter(Boolean).join(", "));

function BurstLive({ home, block, ...shell }: Shell & { home: EffortHome; block: Block }) {
  const session = useBlockSessionState(block.id).value || null;
  const diff = useDiffState(home.name, block.id).value;
  const report = useLiveState(api.readFile && block.report ? `report\n${home.name}\n${block.id}\n${block.report}` : null, () => api.readFile!(home.name, block.id, block.report!), {
    onChange: (change) => change.block === block.id,
    onFocus: true,
  }).value;
  const [stopping, setStopping] = useState(false);
  const [failure, setFailure] = useState("");
  const details = burstDetails(block, home, session);
  return (
    <>
      <BurstPanel
        {...shell}
        onOpenLink={openLink}
        details={details}
        error={failure ? { title: `Could not stop ${block.name}`, text: failure, onRetry: () => setFailure("") } : null}
        changes={diff?.files.length ? { files: diff.files, compared: compared(diff) } : null}
        report={report?.kind === "text" ? report.text : null}
        verdict={verdictView(block, home)}
        onStop={details.shell && api.closeBlock ? () => setStopping(true) : undefined}
      />
      <ConfirmDialog
        open={stopping}
        onOpenChange={setStopping}
        title={`Stop ${block.name}?`}
        body="Its command ends and the shell closes."
        confirm="Stop"
        onConfirm={() => void api.closeBlock!(home.name, block.id).catch((e) => setFailure(errorText(e)))}
      />
    </>
  );
}

// "2026-12-31 14:40", local time: the time alone for today's, else the month and day.
const noteTime = (at: string | null) => (!at ? "" : at.startsWith(new Date().toLocaleDateString("sv")) ? at.slice(11) : at.slice(5, 10));

function EffortLive({ home, block, ...shell }: Shell & { home: EffortHome; block: Block }) {
  const session = useBlockSessionState(block.id).value || null;
  const [showFinished, setShowFinished] = useState(false);
  const notes = useLiveState(api.notes ? `notes\n${home.name}` : null, () => api.notes!(home.name), { onFocus: true });
  const handoff = useLiveState(api.handoff ? `handoff\n${home.name}` : null, () => api.handoff!(home.name), {});
  const text = handoff.value?.text ?? "";
  return (
    <EffortPanel
      {...shell}
      onOpenLink={openLink}
      details={effortDetails(block, home, session)}
      checkouts={checkoutLanes(home, showFinished)}
      showFinished={showFinished}
      onShowFinished={setShowFinished}
      work={workRows(home)}
      notes={notes.value?.map((note) => ({ key: note.n, time: noteTime(note.at), text: note.text })) ?? null}
      onAddNote={
        api.addNote
          ? async (note) => {
              await api.addNote!(home.name, note);
              notes.retry();
            }
          : undefined
      }
      handoff={{
        text,
        written: handoff.value?.at ? new Date(handoff.value.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "",
        actions: [
          { label: "Copy", onClick: () => void navigator.clipboard.writeText(text) },
          { label: "Rewrite", onClick: handoff.retry },
        ],
      }}
    />
  );
}

/** The panel for one block of one effort: an orchestrator gets the effort's tabs, anything else a burst's. */
export function PanelLive({ effort, block, ...shell }: Shell & { effort: string; block: string }) {
  const { value: home, error, retry } = useEffortHomeState(effort);
  const found = home?.blocks.find((b) => b.id === block);
  if (!home || !found) {
    const failure = error ? { title: "The panel did not load", text: error, onRetry: retry } : home ? { title: "This block is gone", text: "It was closed, or it moved to another effort." } : null;
    return <BurstPanel {...shell} onOpenLink={openLink} details={null} error={failure} />;
  }
  const Live = found.id === home.orchestrator ? EffortLive : BurstLive;
  return <Live key={found.id} home={home} block={found} {...shell} />;
}
