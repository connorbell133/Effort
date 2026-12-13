// Ported from t3code apps/web/src/components/DiffPanel.tsx and diffs/StyledDiffCodeView.tsx: Pierre's diff viewer with
// t3code's surface theme (DIFF_SURFACE_THEME_UNSAFE_CSS), its layout toggle (stacked / split) and wrap toggle, and
// chat/DiffStatLabel.tsx's +/- counts. Dropped: turn and git-ref pickers, the file tree (a flat list of rows, each
// opening its diff in place, with expand / collapse all and VS Code's include / exclude file filter instead), the one
// virtualized CodeView, comments, find, whitespace, refresh, the worker pool and lazy file loading.
import { PatchDiff } from "@pierre/diffs/react";
import { ChevronRightIcon, ChevronsDownUpIcon, ChevronsUpDownIcon, Columns2Icon, FileMinusIcon, FilePenIcon, FilePlusIcon, FileSymlinkIcon, ListFilterIcon, Rows3Icon, TextWrapIcon } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { BlockDiff, DiffFile } from "../../../../../../engine/node/src/shared/effort";
import { useTheme } from "~/hooks/useTheme";
import type { Live } from "~/lib/api";
import { cn } from "~/lib/utils";
import { Link } from "@tanstack/react-router";
import { focusedLine, lineAddress, navigatePatch, patchBlur, preparePatch, readingPosition, restorePosition, type LineAddress, type ReadingPosition } from "./patchNavigation";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { filterFiles } from "./ChangesSurface.logic";
import { THREAD_DETAILS_PANEL_ICON_CLASS } from "./threadDetailsPanelStyles";

// t3code lib/diffRendering.ts DIFF_SURFACE_THEME_UNSAFE_CSS, less its appearance-contrast and custom-icon hooks.
const DIFF_SURFACE_CSS = `
/* Pierre's 13px / 20px is too large for a side panel; it sizes from the host down. */
:host, [data-diffs], pre {
  --diffs-font-size: 11px !important;
  --diffs-line-height: 17px !important;
}
[data-diffs-header], [data-diff], [data-file], [data-error-wrapper], [data-virtualizer-buffer] {
  --diffs-header-font-family: var(--font-sans) !important;
  --diffs-font-family: var(--font-mono) !important;
  --diffs-bg: var(--code-background) !important;
  --diffs-light-bg: var(--code-background) !important;
  --diffs-dark-bg: var(--code-background) !important;
  --diffs-token-light-bg: transparent;
  --diffs-token-dark-bg: transparent;
  --diffs-bg-context-override: color-mix(in srgb, var(--code-background) 97%, var(--code-foreground));
  --diffs-bg-hover-override: color-mix(in srgb, var(--code-background) 94%, var(--code-foreground));
  --diffs-bg-separator-override: color-mix(in srgb, var(--code-background) 95%, var(--code-foreground));
  --diffs-bg-buffer-override: color-mix(in srgb, var(--code-background) 90%, var(--code-foreground));
  --diffs-bg-addition-override: light-dark(color-mix(in srgb, var(--code-background) 50%, var(--diff-addition)), color-mix(in srgb, var(--code-background) 70%, var(--diff-addition)));
  --diffs-bg-addition-number-override: light-dark(color-mix(in srgb, var(--code-background) 35%, var(--diff-addition)), color-mix(in srgb, var(--code-background) 60%, var(--diff-addition)));
  --diffs-bg-addition-hover-override: color-mix(in srgb, var(--code-background) 85%, var(--diff-addition));
  --diffs-bg-addition-emphasis: light-dark(rgb(from var(--diffs-addition-base) r g b / 15%), rgb(from var(--diffs-addition-base) r g b / 20%));
  --diffs-bg-deletion-override: light-dark(color-mix(in srgb, var(--code-background) 50%, var(--diff-deletion)), color-mix(in srgb, var(--code-background) 70%, var(--diff-deletion)));
  --diffs-bg-deletion-number-override: light-dark(color-mix(in srgb, var(--code-background) 35%, var(--diff-deletion)), color-mix(in srgb, var(--code-background) 60%, var(--diff-deletion)));
  --diffs-bg-deletion-hover-override: color-mix(in srgb, var(--code-background) 85%, var(--diff-deletion));
  --diffs-bg-deletion-emphasis: light-dark(rgb(from var(--diffs-deletion-base) r g b / 15%), rgb(from var(--diffs-deletion-base) r g b / 20%));
  background-color: var(--diffs-bg) !important;
  color: var(--code-foreground) !important;
}
[data-line] { scroll-margin-block-start: 34px; }
[data-line]:focus-visible { outline: 1px solid currentColor; outline-offset: -1px; }
[data-diffs-header] {
  position: sticky !important;
  top: 0;
  z-index: 4;
  background-color: var(--code-background) !important;
  font-family: var(--font-sans) !important;
  font-size: 12px !important;
  height: 32px !important;
  min-height: 32px !important;
  padding-block: 0 !important;
  padding-inline: 8px 12px !important;
}
[data-diffs-header] [data-additions-count], [data-diffs-header] [data-deletions-count] {
  font-family: var(--font-mono) !important;
  font-size: 11px !important;
  font-variant-numeric: tabular-nums;
}
:is([data-separator="line-info"], [data-separator="line-info-basic"]) {
  --diffs-bg-separator: color-mix(in srgb, var(--code-background) 97%, var(--code-foreground));
}
:is([data-separator="line-info"], [data-separator="line-info-basic"]) :is([data-separator-content], [data-expand-button]) {
  color: color-mix(in srgb, var(--code-foreground) 50%, var(--code-background)) !important;
  font-family: var(--font-sans) !important;
  font-size: 11px !important;
}
`;

const STATUS_ICON: Record<DiffFile["status"], ReactNode> = {
  added: <FilePlusIcon aria-label="added" className={cn(THREAD_DETAILS_PANEL_ICON_CLASS, "text-info-foreground")} />,
  deleted: <FileMinusIcon aria-label="deleted" className={cn(THREAD_DETAILS_PANEL_ICON_CLASS, "text-destructive-foreground")} />,
  modified: <FilePenIcon aria-label="modified" className={THREAD_DETAILS_PANEL_ICON_CLASS} />,
  renamed: <FileSymlinkIcon aria-label="renamed" className={THREAD_DETAILS_PANEL_ICON_CLASS} />,
};

/** t3code chat/DiffStatLabel.tsx: +a -d in the diff colors. */
function DiffStatLabel({ additions, deletions, className }: { additions: number; deletions: number; className?: string }) {
  const n = (v: number) => (v < 1000 ? String(v) : `${Math.round(v / 100) / 10}k`);
  return (
    <span role="group" aria-label={`${additions} additions, ${deletions} deletions`} className={cn("inline-flex items-center gap-1 tabular-nums", className)}>
      <span aria-hidden className="font-mono text-info-foreground">+{n(additions)}</span>
      <span aria-hidden className="font-mono text-destructive-foreground">-{n(deletions)}</span>
    </span>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="shrink-0 border-b border-border/70 bg-muted/40 px-3 py-1.5 text-2xs text-muted-foreground">{children}</p>;
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">{children}</div>;
}

const FILTER_KEY = "rex-effort:changes-filter"; // the include / exclude patterns, kept across blocks and reloads
function savedFilter(): { include: string; exclude: string } {
  try {
    const f = JSON.parse(localStorage.getItem(FILTER_KEY) ?? "{}");
    return { include: typeof f.include === "string" ? f.include : "", exclude: typeof f.exclude === "string" ? f.exclude : "" };
  } catch {
    return { include: "", exclude: "" };
  }
}

function FilterInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <input
      aria-label={label}
      placeholder={label}
      title={`${label}: comma-separated, text or globs (*.ts, src/**, *.{md,py})`}
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      value={value}
      onChange={(e) => onChange(e.currentTarget.value)}
      className="h-7 min-w-0 flex-1 rounded-md border border-border/70 bg-background px-2 font-mono text-2xs outline-none placeholder:font-sans placeholder:text-muted-foreground/70 focus:border-ring"
    />
  );
}

/** The Changes tab: the block's changed files, each opening its diff in place; expand / collapse all; a file filter. */
export function ChangesSurface({ state, onRecordedChange }: { state: Live<BlockDiff>; onRecordedChange: (on: boolean) => void }) {
  const { resolvedTheme } = useTheme();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [split, setSplit] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [filter, setFilterState] = useState(savedFilter);
  const [filterShown, setFilterShown] = useState(() => Boolean(filter.include || filter.exclude));
  const setFilter = (next: { include: string; exclude: string }) => {
    setFilterState(next);
    localStorage.setItem(FILTER_KEY, JSON.stringify(next));
  };
  const diff = state.value;
  const recorded = diff?.source === "jj";
  const view = useRef<HTMLDivElement>(null);
  const lineByFile = useRef(new Map<string, LineAddress>());
  const rememberLine = (path: string, row?: HTMLElement) => {
    if (!row) return;
    lineByFile.current.set(path, lineAddress(row, lineByFile.current.get(path)));
    row.closest("[data-code]")?.querySelector<HTMLElement>('[data-line][tabindex="0"]')?.setAttribute("tabindex", "-1");
    row.tabIndex = 0;
  };
  const position = useRef<ReadingPosition | null>(null);
  useLayoutEffect(() => {
    if (view.current && position.current) restorePosition(view.current, position.current);
  }, [diff]);
  const all = diff?.files;
  const files = useMemo(() => filterFiles(all ?? [], filter.include, filter.exclude), [all, filter.include, filter.exclude]);
  if (!diff) return <Centered>{state.error ? `Could not read the changes: ${state.error}` : "Reading changes…"}</Centered>;
  if (!diff.source && !diff.jj) return <Centered>{diff.note ?? "Nothing to show."}</Centered>;
  const added = files.reduce((n, f) => n + f.additions, 0);
  const removed = files.reduce((n, f) => n + f.deletions, 0);
  const filtered = files.length !== diff.files.length;
  const allOpen = files.length > 0 && files.every((f) => open.has(f.path));
  const toggle = (path: string) =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  const allLabel = allOpen ? "Collapse all files" : "Expand all files";
  const wrapLabel = wrap ? "Disable line wrapping" : "Enable line wrapping";
  const filterLabel = filterShown ? "Hide the file filter" : "Filter files";
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-changes-list>
      <div className="flex min-h-8 flex-wrap items-center gap-x-2 border-b border-border/60 px-3 py-1 text-2xs text-muted-foreground">
        {diff.source === "pr" ? <a href={diff.base!} target="_blank" rel="noreferrer">PR #{diff.base!.split("/").pop()}</a> :
          <>
            {diff.jj?.enabled && diff.jj.colocated ? (
              <ToggleGroup aria-label="Comparison source" variant="segmented" value={[recorded ? "recorded" : "live"]}
                onValueChange={(v) => v[0] && onRecordedChange(v[0] === "recorded")}>
                <Toggle value="live">Live files</Toggle><Toggle value="recorded">Recorded @</Toggle>
              </ToggleGroup>
            ) : diff.jj?.enabled && !recorded ? (
              <button className="underline" onClick={() => onRecordedChange(true)}>Read recorded @</button>
            ) : <strong>{diff.source === "checkout" ? "Live files" : recorded ? "Recorded @" : "Jujutsu workspace"}</strong>}
            {diff.source === "jj" && <span>@ against its parents</span>}
            {diff.source === "checkout" && <span className="min-w-0 break-all">
              {diff.branch && <span className="font-mono">{diff.branch} · </span>}
              {diff.comparison ? `Against ${diff.comparison}` : diff.base ? `Against merge-base with ${diff.base}` : ""}
            </span>}
            {diff.jj && !diff.jj.enabled && <Link className="underline" to="/projects/$projectKey" params={{ projectKey: diff.jj.projectKey }}>Jujutsu setup</Link>}
          </>}
      </div>
      <div className="flex min-h-8 shrink-0 flex-wrap items-center gap-1 border-b border-border/60 px-2 text-xs text-muted-foreground">
        <span className="shrink-0 tabular-nums" data-changes-count>
          {filtered ? `${files.length} of ${diff.files.length}` : diff.files.length} {diff.files.length === 1 ? "file" : "files"}
        </span>
        <DiffStatLabel additions={added} deletions={removed} className="mr-1 shrink-0" />
        <SharedTooltipTrigger
          render={
            <Toggle
              aria-label={allLabel}
              data-changes-expand-all
              variant="ghost"
              size="sm"
              pressed={allOpen}
              disabled={!files.length}
              // Implementation note: every open file renders its whole diff; a change of hundreds of files wants virtualizing
              onPressedChange={() => setOpen(allOpen ? new Set() : new Set(files.map((f) => f.path)))}
            />
          }
          label={allLabel}
        >
          {allOpen ? <ChevronsDownUpIcon className="size-3.5" /> : <ChevronsUpDownIcon className="size-3.5" />}
        </SharedTooltipTrigger>
        <SharedTooltipTrigger
          render={<Toggle aria-label={filterLabel} variant="ghost" size="sm" pressed={filterShown} onPressedChange={(p) => setFilterShown(Boolean(p))} />}
          label={filterLabel}
        >
          <ListFilterIcon className={cn("size-3.5", filtered && "text-info-foreground")} />
        </SharedTooltipTrigger>
        <ToggleGroup aria-label="Diff layout" className="shrink-0" variant="segmented" value={[split ? "split" : "stacked"]} onValueChange={(v) => v[0] && setSplit(v[0] === "split")}>
          <Toggle aria-label="Unified diff view" value="stacked">
            <Rows3Icon className="size-3.5" />
          </Toggle>
          <Toggle aria-label="Split diff view" value="split">
            <Columns2Icon className="size-3.5" />
          </Toggle>
        </ToggleGroup>
        <SharedTooltipTrigger render={<Toggle aria-label={wrapLabel} variant="ghost" size="sm" pressed={wrap} onPressedChange={(p) => setWrap(Boolean(p))} />} label={wrapLabel}>
          <TextWrapIcon className="size-3.5" />
        </SharedTooltipTrigger>
      </div>
      {filterShown ? (
        <div className="flex shrink-0 gap-1.5 border-b border-border/60 px-2 py-1.5" data-changes-filter>
          <FilterInput label="Files to include" value={filter.include} onChange={(include) => setFilter({ ...filter, include })} />
          <FilterInput label="Files to exclude" value={filter.exclude} onChange={(exclude) => setFilter({ ...filter, exclude })} />
        </div>
      ) : null}
      {diff.source && diff.note && (diff.source !== "jj" || diff.files.length > 0) ? <Note>{diff.note}</Note> : null}
      {files.length === 0 ? (
        <Centered>{diff.files.length ? "No file matches the filter." : !diff.source || diff.source === "jj" ? diff.note : "No changes."}</Centered>
      ) : (
        <div ref={view} onScroll={(e) => { position.current = readingPosition(e.currentTarget); }} className="min-h-0 flex-1 overflow-auto pb-4 [--code-background:var(--background)]">
          {files.map((f) => {
            const slash = f.path.lastIndexOf("/");
            const isOpen = open.has(f.path);
            return (
              <section key={f.path} data-patch-path={f.path} className="border-b border-border/50">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => toggle(f.path)}
                  title={f.old_path ? `${f.old_path} → ${f.path}` : f.path}
                  className="sticky top-0 z-10 flex h-8 w-full cursor-pointer items-center gap-2 bg-background pr-3 pl-2 text-[13px] hover:bg-accent/60"
                >
                  <ChevronRightIcon className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-90")} />
                  {STATUS_ICON[f.status]}
                  <span className="flex min-w-0 flex-1 items-baseline gap-1.5 text-left">
                    <span className={cn("shrink-0 truncate", f.status === "deleted" && "line-through decoration-muted-foreground/60")}>{f.path.slice(slash + 1)}</span>
                    {slash > 0 ? <span className="min-w-0 truncate text-2xs text-muted-foreground">{f.path.slice(0, slash)}</span> : null}
                  </span>
                  {f.binary ? <span className="shrink-0 text-2xs text-muted-foreground">binary</span> : <DiffStatLabel additions={f.additions} deletions={f.deletions} className="shrink-0 text-xs" />}
                </button>
                {isOpen ? (
                  <div data-changes-file={f.path} onKeyDown={(e) => rememberLine(f.path, navigatePatch(e))}
                    onBlur={patchBlur}
                    onClick={(e) => rememberLine(f.path, focusedLine(e.nativeEvent.composedPath()))}
                    onFocus={(e) => rememberLine(f.path, focusedLine(e.nativeEvent.composedPath()))} title="Tab enters each diff column. Arrow keys move by line. Page Up and Page Down move by hunk.">
                    {f.truncated && f.patch ? <Note>This file is too large to show in full. Counts include all changes.</Note> : null}
                    {f.patch ? (
                      <PatchDiff
                        patch={f.patch}
                        disableWorkerPool
                        className="diff-render-surface"
                        options={{
                          diffStyle: split ? "split" : "unified",
                          overflow: wrap ? "wrap" : "scroll",
                          lineDiffType: "word",
                          diffIndicators: "classic",
                          onPostRender: (host, _instance, phase) => {
                            if (phase === "unmount") return;
                            preparePatch(host, lineByFile.current.get(f.path));
                            if (view.current && position.current) restorePosition(view.current, position.current, host);
                          },
                          disableFileHeader: true, // the row above names the file
                          theme: { light: "pierre-light", dark: "pierre-dark" },
                          themeType: resolvedTheme,
                          unsafeCSS: DIFF_SURFACE_CSS,
                        }}
                      />
                    ) : (
                      <p className="px-3 py-2 text-xs text-muted-foreground/70">{f.binary ? "Binary file." : f.truncated ? "Too large to show here." : "No content changes."}</p>
                    )}
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
