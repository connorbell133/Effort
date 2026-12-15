import { rex, type Bag } from "./core.ts";

type Run = (...args: string[]) => string;

/** Fold a session Effort just created to its header line in every connected Rex app's sidebar.
 * Rex has no hidden session, so this keeps Effort's terminals out of the way; Open in Rex still
 * selects the session. `burst` is the merged burst config, whose `collapse_in_rex: false` turns it off.
 * It is best effort: an app that refuses or is slow leaves the session expanded. */
export function collapseInRex(burst: Bag, sid: string | undefined, run: Run = rex): string[] {
  if (!sid || burst.collapse_in_rex === false) return [];
  let clients: Bag[];
  try {
    clients = JSON.parse(run("client", "ls", "--json")).clients ?? [];
  } catch {
    return [];
  }
  const apps = clients.filter((c) => c.info?.kind === "app" && c.connection_state === "connected").map((c) => c.client_id as string);
  return apps.filter((app) => {
    try {
      run("-C", app, "do", "session.collapse", `session_id=${sid}`, "--timeout", "5s");
      return true;
    } catch {
      return false;
    }
  });
}
