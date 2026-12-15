/**
 * Whether Settings shows the "Could not open Team Lead" bar at `pathname`. A failure from a project's Team Lead page
 * (scoped to that project) stays on that page. A failure from the open dialog, whose "Open setup" leads here, shows
 * on the Setup page only, so the person can retry once setup is fixed; Appearance, Voice and the rest stay clear.
 */
export function settingsShowsLeadRecovery(pending: { scope?: string } | null, pathname: string) {
  return !!pending && !pending.scope && /^\/settings\/setup\/?$/.test(pathname);
}
