// Ported from t3code apps/web/src/components/settings/SettingInheritance.tsx: environment / project / checkout
// chains, machine icons and project overrides are dropped. rex-effort has one chain per setting: the effort's
// own config over the global ~/.rex-effort/burst.json over the built-in starter; the row's source wins.
import { CheckIcon, LayersIcon } from "lucide-react";

import type { SettingRow } from "../../../../../../engine/node/src/shared/effort";
import { useGT } from "~/lib/i18n";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export type SettingSource = Exclude<SettingRow["source"], "">;

const LAYERS: ReadonlyArray<{ key: SettingSource; label: string }> = [
  { key: "project", label: "This project" },
  { key: "effort", label: "This effort" },
  { key: "global", label: "Global (burst.json)" },
  { key: "built-in", label: "Built-in" },
];

export function SettingInheritance({ source, value }: { source: SettingSource; value: string }) {
  const gt = useGT();
  const summary =
    source === "project" ? gt`Shared by this project's efforts` : source === "effort"
      ? gt`Overridden for this effort`
      : source === "global"
        ? gt`Inherited from the global burst.json`
        : gt`Built-in default`;
  return (
    <Popover>
      <SharedTooltipTrigger
        render={
          <PopoverTrigger
            render={
              <Button
                size="icon-micro"
                variant="ghost-muted"
                aria-label={gt`${{ summary }}. Show where this value comes from`}
              />
            }
          />
        }
        label={summary}
      >
        <LayersIcon className={cn("size-3", source === "effort" && "text-primary")} />
      </SharedTooltipTrigger>
      <PopoverPopup align="start" width="md" padding="none">
        <section className="px-3 py-2.5">
          <ol role="list" className="text-sm">
            {LAYERS.map((layer) => {
              const effective = layer.key === source;
              return (
                <li
                  key={layer.key}
                  className={cn(
                    "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 rounded-md px-2 py-1",
                    effective && "bg-foreground/[0.06]",
                  )}
                >
                  <span
                    className={cn(
                      "min-w-0 truncate",
                      effective ? "font-medium text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {layer.label}
                  </span>
                  <span
                    className={cn(
                      "flex items-center gap-1.5 tabular-nums",
                      effective ? "text-foreground" : "text-muted-foreground/60",
                    )}
                  >
                    <span className="max-w-32 truncate">{effective ? value : ""}</span>
                    {effective ? (
                      <CheckIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
                    ) : (
                      <span aria-hidden className="size-3.5 shrink-0" />
                    )}
                  </span>
                </li>
              );
            })}
          </ol>
        </section>
      </PopoverPopup>
    </Popover>
  );
}
