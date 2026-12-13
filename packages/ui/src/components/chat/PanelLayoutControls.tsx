// Ported from t3code apps/web/src/components/chat/PanelLayoutControls.tsx: the thread details, terminal and
// maximize controls are dropped; the right-panel toggle and the fixed titlebar slot it sits in stay.
import { PanelRightIcon } from "lucide-react";
import { memo, type ReactNode } from "react";

import { useGT } from "../../lib/i18n";
import { cn } from "../../lib/utils";
import { useMobileSidebarSheetMounted } from "../ui/sidebar";
import { Toggle } from "../ui/toggle";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export interface PanelLayoutControlsProps {
  rightPanelOpen: boolean;
  onToggleRightPanel: () => void;
}

export const PanelLayoutControls = memo(function PanelLayoutControls({
  rightPanelOpen,
  onToggleRightPanel,
}: PanelLayoutControlsProps) {
  const gt = useGT();
  return (
    <div className="flex h-full shrink-0 items-center gap-1 [-webkit-app-region:no-drag]" data-panel-layout-controls>
      <SharedTooltipTrigger render={<span className="flex shrink-0" />} label={gt`Toggle right panel`} side="bottom">
        <Toggle
          className="shrink-0 [-webkit-app-region:no-drag]"
          pressed={rightPanelOpen}
          onPressedChange={onToggleRightPanel}
          aria-label={gt`Toggle right panel`}
          data-right-panel-toggle
          variant="ghost"
          size="sm"
        >
          <PanelRightIcon className="size-4" />
        </Toggle>
      </SharedTooltipTrigger>
    </div>
  );
});

export function WorkspaceTitlebarControls(props: { readonly children: ReactNode }) {
  const mobileSidebarSheetMounted = useMobileSidebarSheetMounted();
  return (
    <div
      className={cn(
        "pointer-events-none fixed top-[var(--workspace-controls-top)] right-[var(--workspace-controls-right)] z-50 mr-px flex h-[var(--workspace-topbar-height)] items-center gap-1 [-webkit-app-region:no-drag]",
        mobileSidebarSheetMounted && "hidden",
      )}
      data-workspace-titlebar-controls
    >
      <div className="pointer-events-auto flex h-full items-center">{props.children}</div>
    </div>
  );
}
