// Ported from t3code apps/web/src/components/settings/settingsLayout.tsx: settings search targets, scopes
// (environment / project / checkout), managed policies, write permissions and the scope sentence are
// dropped. SettingsRow takes its inheritance marker as a node (`inheritance`), and `muted` hides it until
// hover as t3code does for values set where they are shown.
import { SettingsGroup } from "./SettingsGroup";
import { Undo2Icon } from "lucide-react";
import { type ComponentPropsWithoutRef, type ReactNode } from "react";

import { useRestoredScroll } from "../../hooks/useRestoredScroll";
import { useGT } from "../../lib/i18n";
import { cn } from "../../lib/utils";
import { WorkspacePageContainer, type WorkspacePageWidth } from "../WorkspacePageContainer";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function SettingsSection({
  title,
  hideTitle = false,
  icon,
  titleAction,
  headerAction,
  description,
  variant = "grouped",
  children,
  className,
  ...sectionProps
}: ComponentPropsWithoutRef<"section"> & {
  title: string;
  hideTitle?: boolean;
  icon?: ReactNode;
  titleAction?: ReactNode;
  headerAction?: ReactNode;
  /** A line under the title on what the section is for, when its rows don't say. */
  description?: ReactNode;
  variant?: "grouped" | "plain";
  children: ReactNode;
}) {
  return (
    <section
      {...sectionProps}
      tabIndex={sectionProps.id ? -1 : sectionProps.tabIndex}
      className={cn(!hideTitle && "space-y-2.5", className)}
    >
      {hideTitle ? (
        <h2 className="sr-only">{title}</h2>
      ) : (
        <div
          data-settings-scroll-target
          className="flex min-h-7 flex-wrap items-start justify-between gap-x-4 gap-y-1 px-3 sm:px-4"
        >
          <div className="flex min-w-0 items-center gap-1">
            <h2 className="flex min-h-7 items-center gap-2 text-base font-semibold text-foreground">
              {icon}
              {title}
            </h2>
            {titleAction}
          </div>
          {headerAction ? (
            <div className="flex min-h-7 min-w-7 items-center justify-end">{headerAction}</div>
          ) : null}
          {description ? (
            <p className="w-full text-xs text-muted-foreground">{description}</p>
          ) : null}
        </div>
      )}
      <SettingsGroup data-settings-scroll-target={hideTitle ? "" : undefined} variant={variant}>
        {children}
      </SettingsGroup>
    </section>
  );
}

export function SettingsRow({
  title,
  description,
  status,
  resetAction,
  inheritance,
  inheritanceMuted = false,
  control,
  children,
  className,
  ...rowProps
}: Omit<ComponentPropsWithoutRef<"div">, "title"> & {
  title: ReactNode;
  description?: ReactNode;
  status?: ReactNode;
  resetAction?: ReactNode;
  /** Where the value comes from (SettingInheritance). */
  inheritance?: ReactNode;
  /** Values set right here explain nothing new, so their marker waits for hover or focus. */
  inheritanceMuted?: boolean;
  control?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div
      {...rowProps}
      tabIndex={rowProps.tabIndex ?? -1}
      data-slot="settings-row"
      className={cn(
        "group/settings-row @container/settings-row rounded-xl px-3 sm:px-4 aria-disabled:opacity-64 aria-disabled:[&_*]:text-muted-foreground",
        children ? "pt-3 pb-1" : "py-3",
        className,
      )}
    >
      <div className="flex flex-col gap-3 @min-[32rem]/settings-row:grid @min-[32rem]/settings-row:grid-cols-[minmax(0,1fr)_auto] @min-[32rem]/settings-row:items-center @min-[32rem]/settings-row:gap-8">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-h-5 items-center gap-1.5">
            <h3 className="text-sm font-medium text-foreground">{title}</h3>
            {resetAction ? (
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center">
                {resetAction}
              </span>
            ) : null}
            {inheritance ? (
              <span
                className={cn(
                  "inline-flex h-5 w-5 shrink-0 items-center justify-center",
                  inheritanceMuted &&
                    "opacity-0 group-hover/settings-row:opacity-100 has-focus-visible:opacity-100 has-data-popup-open:opacity-100",
                )}
              >
                {inheritance}
              </span>
            ) : null}
          </div>
          {description ? (
            <p className="max-w-2xl text-pretty text-xs leading-normal text-muted-foreground">
              {description}
            </p>
          ) : null}
          {status ? <div className="pt-0.5 text-xs text-muted-foreground">{status}</div> : null}
        </div>
        {control ? (
          <div className="flex w-full min-w-0 shrink-0 items-center gap-2 @min-[32rem]/settings-row:w-auto @min-[32rem]/settings-row:justify-end @min-[32rem]/settings-row:[&_[data-slot=select-trigger]]:min-w-40">
            {control}
          </div>
        ) : null}
      </div>
      {children}
    </div>
  );
}

export function SettingResetButton({
  ariaLabel,
  tooltip,
  disabled = false,
  onClick,
}: {
  ariaLabel: string;
  tooltip?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-micro"
            variant="ghost-muted"
            aria-label={ariaLabel}
            disabled={disabled}
            onClick={(event) => {
              event.stopPropagation();
              // A reset usually unmounts this button. Keep focus beside the setting, or focus
              // recovery sends it to the area's default control and scrolls that into view.
              event.currentTarget.parentElement
                ?.closest<HTMLElement>("[tabindex]")
                ?.focus({ preventScroll: true });
              onClick();
            }}
          >
            <Undo2Icon className="size-3" />
          </Button>
        }
      />
      <TooltipPopup side="top">{tooltip ?? gt`Reset to default`}</TooltipPopup>
    </Tooltip>
  );
}

export function SettingsPageContainer({
  children,
  className,
  width = "readable",
}: {
  children: ReactNode;
  className?: string;
  width?: WorkspacePageWidth;
}) {
  const scroller = useRestoredScroll();
  return (
    <div
      ref={scroller}
      className="topbar-scroll-fade scrollbar-gutter-both flex-1 overflow-y-auto"
      data-settings-page-scroll
    >
      <WorkspacePageContainer width={width} className={cn("gap-8", className)}>
        {children}
      </WorkspacePageContainer>
    </div>
  );
}
