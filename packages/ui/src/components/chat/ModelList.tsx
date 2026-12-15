// The searchable model list of the composer's picker and the New effort pane: each row with its harness's mark and a
// star; favourites first, everything else folded under "All models".
import { CheckIcon, ChevronRightIcon, StarIcon } from "lucide-react";
import { Fragment, useEffect, useState, type RefObject } from "react";

import { useFavorites } from "../../lib/api";
import { useGT } from "../../lib/i18n";
import { cn } from "../../lib/utils";
import { favoriteKey } from "../../shared/favorites";
import { HarnessIcon, harnessName } from "../HarnessIcon";
import { Combobox, ComboboxEmpty, ComboboxItem, ComboboxList, ComboboxSearchInput } from "../ui/combobox";
import { Kbd } from "../ui/kbd";
import { toastManager } from "../ui/toast";
import { errorText } from "../../lib/errorText";
import { favoriteSections, jumpIndex, pickerRows, type ModelGroup, type ModelRow } from "./ModelPicker.logic";

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
// Clicks and keys on the star stay on the star: the row under it is not picked.
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

export function ModelList({
  groups,
  activeKey,
  onPick,
  searchRef,
  onSearchArrowRight,
  jumpKeys = false,
  className,
}: {
  groups: readonly ModelGroup[];
  activeKey: string | null; // the row checked as what runs (or is chosen) now
  onPick: (row: ModelRow) => void;
  searchRef?: RefObject<HTMLInputElement | null>;
  onSearchArrowRight?: () => void; // → at the end of the search
  jumpKeys?: boolean; // ⌘1…⌘9 pick the listed rows, wherever focus is
  className?: string;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [unfolded, setUnfolded] = useState(false);
  const [favorites, toggleFavorite] = useFavorites();
  const all = pickerRows(groups, "");
  const { main, rest } = favoriteSections(query ? pickerRows(groups, query) : all, favorites, activeKey, query);
  const items = unfolded ? [...main, ...rest] : main;
  const byKey = new Map(items.map((m, i) => [m.key, { m, i }]));
  const grouped = groups.length > 1;

  useEffect(() => {
    if (!jumpKeys) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      const i = jumpIndex(e, isMac);
      if (i === null || !items[i]) return;
      e.preventDefault();
      e.stopPropagation();
      onPick(items[i]!);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const star = (m: ModelRow) => {
    const on = favorites.includes(favoriteKey(m.kind, m.id));
    const name = `${harnessName(m.kind)} · ${m.label}`;
    return (
      <button
        type="button"
        aria-pressed={on}
        aria-label={on ? gt`Remove ${{ name }} from favourites` : gt`Add ${{ name }} to favourites`}
        title={on ? gt`Favourite` : gt`Add to favourites`}
        data-model-favorite={on || undefined}
        className={cn(
          "relative -my-1 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm outline-none hover:bg-foreground/[0.09] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:after:absolute pointer-coarse:after:size-full pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11",
          on ? "text-warning" : "text-muted-foreground/45",
        )}
        onPointerDown={stop}
        onMouseDown={stop}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && e.stopPropagation()} // Esc still closes the picker
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          toggleFavorite(m.kind, m.id, !on).catch((err: unknown) =>
            toastManager.add({ type: "error", title: gt`Could not change favourites`, description: errorText(err) }),
          );
        }}
      >
        <StarIcon aria-hidden className={cn("size-3.5", on && "fill-current")} />
      </button>
    );
  };

  const fold = rest.length ? (
    <button
      type="button"
      aria-expanded={unfolded}
      onClick={() => setUnfolded((u) => !u)}
      className="mt-1 flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-sm px-2 text-left text-muted-foreground text-xs font-medium outline-none hover:bg-foreground/[0.09] hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      data-model-picker-fold
    >
      <ChevronRightIcon aria-hidden className={cn("size-3.5 transition-transform", unfolded && "rotate-90")} />
      {gt`All models`}
      <span className="ms-auto tabular-nums">{rest.length}</span>
    </button>
  ) : null;

  return (
    <Combobox<string>
      inline
      // Only the rows shown, unfiltered: given every row and filteredItems, Base UI renders every row while its own query
      // matches the selected value's label (as it does on open), and the folded list does not have them.
      items={items.map((m) => m.key)}
      filter={null}
      autoHighlight
      open
      value={activeKey}
      onValueChange={(key) => {
        const row = items.find((m) => m.key === key);
        if (row) onPick(row);
      }}
    >
      <div className={cn("flex min-h-0 flex-col overflow-hidden bg-muted/40", className)} data-model-picker-content>
        <ComboboxSearchInput
          ref={searchRef}
          aria-label={gt`Search models`}
          placeholder={gt`Search models...`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (!onSearchArrowRight || e.key !== "ArrowRight" || e.currentTarget.selectionStart !== query.length) return;
            e.preventDefault();
            onSearchArrowRight();
          }}
        />
        <ComboboxList scrollAreaClassName="min-h-0 flex-1" className="ps-1">
          {(key: string) => {
            // The row comes from its key, never from Base UI's index into a list it may have derived differently.
            const row = byKey.get(key);
            if (!row) return null;
            const { m, i: index } = row;
            const folded = index >= main.length;
            // Harness headings where the list is grouped: all of it with no favourites, else inside the fold.
            const heading = grouped && (folded || !rest.length) && (index === main.length || m.kind !== items[index - 1]?.kind);
            return (
              <Fragment key={key}>
                {heading ? <div className="px-2 pt-2 pb-1 text-muted-foreground text-xs font-medium">{harnessName(m.kind)}</div> : null}
                <ComboboxItem value={key} aria-label={`${harnessName(m.kind)} · ${m.label}`} index={index} hideIndicator selectedFill={false} className="group w-full cursor-pointer">
                  <HarnessIcon harness={m.kind} className="size-3.5 self-start mt-0.75 text-foreground/80" />
                  <div className="min-w-0 flex-1 text-left">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 truncate text-sm leading-snug">{m.label}</span>
                      {m.key === activeKey ? <CheckIcon aria-hidden className="size-3.5 shrink-0" /> : null}
                    </div>
                    {m.description ? <div className="truncate text-xs leading-snug text-muted-foreground">{m.description}</div> : null}
                  </div>
                  {star(m)}
                  {jumpKeys && index < 9 ? (
                    <Kbd className="shrink-0 max-sm:hidden pointer-coarse:hidden">
                      {isMac ? "⌘" : "Ctrl "}
                      {index + 1}
                    </Kbd>
                  ) : null}
                </ComboboxItem>
                {index === main.length - 1 ? fold : null}
              </Fragment>
            );
          }}
        </ComboboxList>
        <ComboboxEmpty className="empty:h-0">{gt`No models found`}</ComboboxEmpty>
      </div>
    </Combobox>
  );
}
