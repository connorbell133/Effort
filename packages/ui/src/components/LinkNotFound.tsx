// A stale or mistyped link (EFT-262, EFT-263): what is not there, in words, and a way home. Never a bare
// "Not Found", an engine error, or a skeleton that never ends.
import { Link, type LinkProps } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { isElectron } from "../env";
import { usePageTitle } from "../hooks/usePageTitle";
import { useHosts } from "../hooks/useHosts";
import { useEffortsState } from "../lib/api";
import { sessionNotFoundCopy } from "../lib/linkNotFound.logic";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

/** The message alone, for a page that has its own frame (the Settings modal). */
export function LinkNotFoundMessage({ title, description, action, back }: {
  title: string;
  description: ReactNode;
  /** Another way out before Home, such as the archive. */
  action?: { label: string; to: LinkProps["to"] };
  /** The way home; Home by default. */
  back?: { label: string; to: LinkProps["to"] };
}) {
  const home = back ?? { label: "Go to Home", to: "/" as const };
  return (
    <Empty className="flex-1" role="status">
      <div className="w-full max-w-lg px-8 py-12">
        <EmptyHeader className="max-w-none">
          <EmptyTitle>{title}</EmptyTitle>
          <EmptyDescription>{description}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="mx-auto mt-6 flex-row justify-center gap-2">
          {action && <Button size="sm" variant="outline" render={<Link to={action.to} />}>{action.label}</Button>}
          <Button size="sm" render={<Link to={home.to} />}>{home.label}</Button>
        </EmptyContent>
      </div>
    </Empty>
  );
}

/** A whole page for a link that leads nowhere: its header names what kind of page it would have been. */
export function LinkNotFound({ heading, ...message }: Parameters<typeof LinkNotFoundMessage>[0] & { heading: string }) {
  // The tab names the page shown, never the address that led here (EFT-297).
  usePageTitle(heading === message.title ? heading : `${message.title} · ${heading}`);
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b border-border">
          <h1 className="text-sm font-medium">{heading}</h1>
        </WorkspacePageHeader>
        <LinkNotFoundMessage {...message} />
      </div>
    </SidebarInset>
  );
}

/** The router's answer to a path no route matches. */
export function PageNotFound() {
  return (
    <LinkNotFound
      heading="Page not found"
      title="Page not found"
      description="Nothing in Effort lives at this address. The link may be mistyped or from an older version."
    />
  );
}

/** A link to an effort or block that is not on its host, or to a host this app has no connection to (EFT-262, EFT-322). */
export function SessionNotFound({ host, effort }: { host: string; effort: string }) {
  // The hosts this app reaches: its connections and any host the portfolio lists efforts from.
  const hosts = useHosts().value;
  const portfolio = useEffortsState().value;
  const names = hosts && portfolio ? [...hosts.map((h) => h.name), ...portfolio.map((e) => e.host)] : null;
  return <LinkNotFound {...sessionNotFoundCopy(host, effort, names)} />;
}
