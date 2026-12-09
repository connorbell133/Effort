// A collapsible group under an effort folder (Agents, Services, Shells, Recorders). A section with a menu gets a
// Show / Sort trigger beside its count: a sibling of the header button, since a button cannot hold one (the
// new-thread button of t3code's SidebarProjectFolderHeader sits the same way).
import { ListFilterIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "../ui/menu";

/** An action under a section's Show / Sort (Retire finished, Mark all read, Select). */
export type SectionAction = { label: string; icon?: ReactNode; onClick: () => void; disabled?: boolean };

export type SectionMenuGroup = {
  label: string;
  value: string;
  defaultValue: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  onChange: (value: string) => void;
};

export function SidebarSectionHeader(props: {
  label: string;
  count: number;
  expanded: boolean;
  onToggle: () => void;
  /** This header's sidebar row id and its folder's. */
  rowId: string;
  parentRowId: string;
  menu?: readonly SectionMenuGroup[];
  actions?: readonly SectionAction[];
  /** Project peers align with Team lead; effort-local groups keep their existing inset. */
  projectLevel?: boolean;
}) {
  const { menu, actions = [] } = props;
  const changed = menu?.some((g) => g.value !== g.defaultValue) ?? false;
  return (
    <li className={cn("relative h-8 list-none", !props.projectLevel && "ps-7")}>
      <CollapsibleSectionHeader
        data-sidebar-row={props.rowId}
        data-sidebar-parent={props.parentRowId}
        expanded={props.expanded}
        tone="muted"
        onClick={props.onToggle}
        accessory={<span className={cn("font-normal tabular-nums", menu && "me-7")}>{props.count}</span>}
      >
        {props.label}
      </CollapsibleSectionHeader>
      {menu ? (
        // Left of the chevron; always shown, so it works on touch.
        <span className="absolute inset-y-0 right-6 flex items-center">
          <Menu>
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
          </Menu>
        </span>
      ) : null}
    </li>
  );
}
