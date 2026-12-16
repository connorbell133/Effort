// A stale or mistyped link (EFT-262, EFT-263): what is not there, in words, and a way home. Never a bare
// "Not Found", an engine error, or a skeleton that never ends.
import { Link, type LinkProps } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useHosts } from "../hooks/useHosts";
import { linkHost } from "../lib/linkNotFound.logic";
import { isElectron } from "../env";
import { usePageTitle } from "../hooks/usePageTitle";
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

/** A link to an effort or block whose Rex session is not on this host (EFT-262). */
export function SessionNotFound({ host, effort }: { host: string; effort: string }) {
  // /settings/nope falls through to the effort routes (a connection may be named "settings", so no route claims
  // the path): with no such host, it was a Settings section that does not exist (EFT-263).
  if (host === "settings")
    return (
      <LinkNotFound
        heading="Settings"
        title="No such settings section"
        description={`Settings has no section named “${effort}”.`}
        back={{ label: "Open Settings", to: "/settings" }}
      />
    );
  const where = host === "local" ? "this Mac" : host;
  return (
    <LinkNotFound
      heading="Session not found"
      title={`No session named ${effort}`}
      description={`No effort or Rex session named ${effort} is on ${where}. The link may be old: the session may have been closed or renamed. An archived effort's blocks are in Settings → Archived.`}
      action={{ label: "Archived blocks", to: "/settings/archived" }}
    />
  );
}

/** A link to a host this app has no connection to, or a host segment no host can have (EFT-317). */
export function HostNotFound({ host }: { host: string }) {
  return (
    <LinkNotFound
      heading="Host not found"
      title={`No connection named ${host}`}
      description={`This link is for a host named ${host}, and Effort is not connected to one. Settings → Connections lists the hosts it reaches; This Mac is “local”.`}
      action={{ label: "Connections", to: "/settings/connections" }}
    />
  );
}

/**
 * The gate of every /$host/$effort page: it renders the page only when the link's host segment and its ids name the
 * same host. The ids decide whose effort every read and action reaches, so a page under another host's name would
 * show, and act on, the wrong host's effort (EFT-317): such a link is a not-found page, and the page never mounts.
 */
export function HostLink({ host, effort, block, children }: { host: string; effort: string; block?: string; children: ReactNode }) {
  const { value: connections, error } = useHosts();
  // A list that could not load reads as no connections: every id is This Mac's, as on a host with none.
  const names = connections?.map((c) => c.name) ?? (error ? [] : null);
  const verdict = linkHost(host, [effort, block], names);
  const known = host === "local" || !names ? null : names.includes(host);
  if (verdict === "host" || (known === false && host !== "settings")) return <HostNotFound host={host} />;
  if (verdict === "ok") return children;
  // Whose ids these are, or which page says so, waits for the connections rather than show the wrong page first.
  if (verdict === "pending" || (known === null && host !== "local" && host !== "settings")) return <SidebarInset className="h-dvh min-h-0" aria-busy />;
  // /settings/nope reaches here as host "settings": SessionNotFound says it is no Settings section (EFT-263).
  return <SessionNotFound host={host} effort={effort} />;
}
