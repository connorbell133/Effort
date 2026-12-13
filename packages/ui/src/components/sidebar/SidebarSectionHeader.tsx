// A collapsible group under an effort folder (Agents, Services, Shells, Recorders). A section with a menu gets a
// Show / Sort trigger beside its count: a sibling of the header button, since a button cannot hold one (the
// new-thread button of t3code's SidebarProjectFolderHeader sits the same way).
import { ListFilterIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "../ui/menu";

/** An action under a section's Show / Sort (Retire finished, Mark all read, Select). */
export type SectionAction = { label: string; icon?: ReactNode; onClick: () => void; disabled?: boolean; pressed?: boolean; title?: string };

export type SectionMenuGroup = {
  label: string;
  value: string;
  defaultValue: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  onChange: (value: string) => void;
};

export function SidebarSectionHeader(props: {
  label: string;
  count: number | null;
  expanded: boolean;
  onToggle: () => void;
  /** This header's sidebar row id and its folder's. */
  rowId: string;
  parentRowId: string;
  menu?: readonly SectionMenuGroup[];
  actions?: readonly SectionAction[];
  quickAction?: SectionAction;
  /** Project peers align with Team lead; effort-local groups keep their existing inset. */
  projectLevel?: boolean;
}) {
  const { menu, actions = [], quickAction } = props;
  const changed = menu?.some((g) => g.value !== g.defaultValue) ?? false;
  const countInset = menu && quickAction ? "me-14 max-sm:me-16" : menu || quickAction ? "me-7 max-sm:me-8" : undefined;
  return (
    <li className={cn("relative h-8 list-none", !props.projectLevel && "ps-7")}>
      <CollapsibleSectionHeader
        data-sidebar-row={props.rowId}
        data-sidebar-parent={props.parentRowId}
        expanded={props.expanded}
        tone="muted"
        onClick={props.onToggle}
        accessory={<span className={cn("font-normal tabular-nums", countInset)}>{props.count}</span>}
      >
        {props.label}
      </CollapsibleSectionHeader>
      {menu || quickAction ? (
        // Left of the chevron; always shown, so it works on touch.
        <span className="absolute inset-y-0 end-6 flex items-center gap-1">
          {quickAction ? (
            <Button size="icon-xs" variant="ghost-muted" className={cn("disabled:pointer-events-auto", quickAction.pressed && "text-primary")}
              aria-label={quickAction.label} title={quickAction.title ?? quickAction.label} aria-pressed={quickAction.pressed}
              disabled={quickAction.disabled} onClick={quickAction.onClick}>
              {quickAction.icon}
            </Button>
          ) : null}
          {menu ? <Menu>
            <MenuTrigger
              aria-label={`${props.label}: show, sort and actions`}
              title={menu.map((g) => `${g.label}: ${g.options.find((o) => o.value === g.value)?.label}`).join(" · ")}
              render={<Button size="icon-xs" variant="ghost-muted" className={cn(changed && "text-primary")} />}
            >
              <ListFilterIcon aria-hidden />
            </MenuTrigger>
            <MenuPopup align="end" side="bottom">
              {menu.map((g, i) => [
                i > 0 ? <MenuSeparator key={`sep:${g.label}`} /> : null,
                <MenuGroup key={g.label}>
                  <MenuGroupLabel>{g.label}</MenuGroupLabel>
                  <MenuRadioGroup value={g.value} onValueChange={(v) => g.onChange(v as string)}>
                    {g.options.map((o) => (
                      <MenuRadioItem key={o.value} value={o.value}>
                        {o.label}
                      </MenuRadioItem>
                    ))}
                  </MenuRadioGroup>
                </MenuGroup>,
              ])}
              {actions.length ? <MenuSeparator /> : null}
              {actions.map((a) => (
                <MenuItem key={a.label} disabled={a.disabled} onClick={a.onClick}>
                  {a.icon}
                  {a.label}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu> : null}
        </span>
      ) : null}
    </li>
  );
}
