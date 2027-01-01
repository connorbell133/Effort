// The redesign's parts, each in every state, over the window backdrop: the app's copy of the Paper file's
// Components page. It covers the whole window, above the current shell, so a part is judged on its own.
import { Link } from "@tanstack/react-router";

import { type ThemePreferenceMode, useTheme } from "../../hooks/useTheme";
import { cn } from "../../lib/utils";
import { GalleryControls } from "./GalleryControls";
import { Sample, Section } from "./GalleryParts";
import { GalleryPanel } from "./GalleryPanel";
import { GalleryRows } from "./GalleryRows";
import { GallerySidebar } from "./GallerySidebar";
import { ModelMark } from "./ModelMark";
import { PixelSymbol } from "./PixelSymbol";
import type { PixelKind, PixelStatus } from "./PixelSymbol.logic";
import { PullRequestMark, type PullRequestState } from "./PullRequestMark";

const MODES: ThemePreferenceMode[] = ["light", "dark", "glass"];

const KINDS: { kind: PixelKind; name: string }[] = [
  { kind: "lead", name: "Team lead" },
  { kind: "effort", name: "Effort" },
  { kind: "burst", name: "Burst" },
];

const STATUSES: { status: PixelStatus; name: string; note: string }[] = [
  { status: "running", name: "Running", note: "Working" },
  { status: "asks", name: "Asks", note: "Needs you" },
  { status: "failed", name: "Failed", note: "Exited or unfinished" },
  { status: "unseen", name: "Unseen", note: "Finished, not opened" },
  { status: "waiting", name: "Waiting", note: "Alive, not working" },
  { status: "idle", name: "Idle", note: "Finished and seen" },
];

const HARNESSES = ["claude", "codex", "opencode", "gemini"];
const PULL_REQUESTS: PullRequestState[] = ["open", "failed", "ready", "merged"];

export function Gallery() {
  const { appearanceMode, setAppearanceMode } = useTheme();
  return (
    <main className="window-backdrop fixed inset-0 z-200 overflow-auto font-(family-name:--font-ui) text-text">
      <div className="mx-auto flex max-w-5xl flex-col gap-5 px-6 py-8">
        <header className="flex flex-wrap items-end justify-between gap-(--space-pad)">
          <div className="flex flex-col gap-1">
            <h1 className="text-title font-medium text-text">Design gallery</h1>
            <p className="text-fact text-quiet">The redesign's parts, bottom up: marks, small controls, rows, the sidebar, then the panel.</p>
          </div>
          <div role="group" aria-label="Theme" className="flex gap-1 rounded-lg border border-line p-1">
            {MODES.map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={appearanceMode === mode}
                onClick={() => setAppearanceMode(mode)}
                className={cn(
                  "h-(--size-control) cursor-pointer rounded-row px-(--space-pad) text-menu capitalize text-quiet outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-field-line",
                  appearanceMode === mode && "bg-active text-text",
                )}
              >
                {mode}
              </button>
            ))}
          </div>
        </header>

        <Section title="Pixel symbol" note="The shape says what the row is; the fill says its state. Running moves.">
          <div className="grid grid-cols-[auto_repeat(3,minmax(0,1fr))] items-center gap-x-6 gap-y-(--space-pad)">
            <span />
            {KINDS.map((k) => (
              <span key={k.kind} className="text-fact text-quiet">
                {k.name}
              </span>
            ))}
            {STATUSES.map((s) => (
              <div key={s.status} className="contents">
                <div className="flex flex-col">
                  <span className="text-row text-text">{s.name}</span>
                  <span className="text-fact text-quiet">{s.note}</span>
                </div>
                {KINDS.map((k) => (
                  <div key={k.kind} className="flex items-center gap-(--space-pad)">
                    <PixelSymbol kind={k.kind} status={s.status} label={`${k.name}, ${s.name.toLowerCase()}`} />
                    <PixelSymbol kind={k.kind} status={s.status} className="size-8" />
                  </div>
                ))}
              </div>
            ))}
          </div>
        </Section>

        <Section title="Model mark" note="The harness a row runs. Shown only when the models inside an effort differ.">
          <div className="flex flex-wrap gap-x-8 gap-y-(--space-gap)">
            {HARNESSES.map((harness) => (
              <Sample key={harness} label={harness}>
                <ModelMark harness={harness} />
              </Sample>
            ))}
            <Sample label="none (empty slot)">
              <ModelMark harness={null} className="rounded-sm outline-1 outline-dashed outline-line" />
            </Sample>
          </div>
        </Section>

        <Section title="Pull request mark" note="Grey: the row's symbol carries the status. Merged is a quiet purple.">
          <div className="flex flex-wrap gap-x-8 gap-y-(--space-gap)">
            {PULL_REQUESTS.map((state) => (
              <Sample key={state} label={state}>
                <PullRequestMark state={state} />
              </Sample>
            ))}
            <Sample label="none (empty slot)">
              <PullRequestMark state={null} className="rounded-sm outline-1 outline-dashed outline-line" />
            </Sample>
          </div>
        </Section>

        <GalleryControls />
        <GalleryRows />
        <GallerySidebar />
        <GalleryPanel />
        <Link to="/design/sidebar" className="self-start text-fact text-body underline underline-offset-2">
          The sidebar on real data
        </Link>
      </div>
    </main>
  );
}
