// Ported from t3code apps/web/src/components/sidebar/SidebarThreadHeader.tsx: search history and the project
// scope are dropped; the search field filters efforts and blocks by name, and the new-thread button starts a
// new effort.
import { PlusIcon, SearchIcon, XIcon } from "lucide-react";
import { type ComponentProps, type KeyboardEvent, type ReactNode, type RefObject } from "react";

import { useGT } from "../../lib/i18n";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { SidebarInput, SidebarMenuButton } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export interface SidebarThreadHeaderProps {
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  isSearching: boolean;
  onClearSearch: () => void;
  /** Keys the field passes on to the rows (Enter, ArrowDown, ArrowUp). */
  onSearchKey?: (event: KeyboardEvent<HTMLInputElement>) => void;
  /** Absent: the bridge cannot make an effort, no button. */
  onNewEffort?: () => void;
}

export function SidebarThreadHeader({
  searchInputRef,
  searchQuery,
  onSearchQueryChange,
  isSearching,
  onClearSearch,
  onSearchKey,
  onNewEffort,
}: SidebarThreadHeaderProps) {
  const gt = useGT();
  return (
    <div className="flex items-center gap-1">
      <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70">
        <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
        <SidebarInput
          ref={searchInputRef}
          nativeInput
          type="search"
          value={searchQuery}
          onChange={(event) => onSearchQueryChange(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") onClearSearch();
            else onSearchKey?.(event);
          }}
          placeholder={gt({ context: "search field placeholder" })`Search`}
          aria-label={gt`Search efforts and blocks`}
          className="min-w-0 flex-1"
        />
        {isSearching ? (
          <Button
            type="button"
            size="icon-micro"
            variant="ghost-muted"
            className="shrink-0"
            aria-label={gt`Clear search`}
            onClick={() => {
              onClearSearch();
              searchInputRef.current?.focus();
            }}
          >
            <XIcon className="size-3" />
          </Button>
        ) : null}
      </div>
      {onNewEffort ? (
        <div className="flex shrink-0 items-center">
          <SidebarHeaderIconButton label={gt`New effort`} onClick={onNewEffort}>
            <PlusIcon />
          </SidebarHeaderIconButton>
        </div>
      ) : null}
    </div>
  );
}

export function SidebarHeaderIconButton({
  label,
  tooltip = label,
  className,
  children,
  ...rest
}: {
  label: string;
  tooltip?: ReactNode;
  className?: string | undefined;
  children?: ReactNode;
} & Omit<
  ComponentProps<typeof SidebarMenuButton>,
  "children" | "className" | "tooltip" | "isActive" | "aria-label"
>) {
  return (
    <SharedTooltipTrigger
      render={
        <SidebarMenuButton
          size="icon"
          type="button"
          aria-label={label}
          {...rest}
          className={cn("relative size-7 shrink-0", className)}
        />
      }
      label={tooltip}
    >
      {children}
      <span
        aria-hidden
        className="pointer-events-none absolute left-1/2 top-1/2 size-[max(100%,3rem)] -translate-1/2 pointer-fine:hidden"
      />
    </SharedTooltipTrigger>
  );
}
