// Inbox items as system notifications, the dock badge and the tab title's count. As t3code's
// ThreadNotificationCoordinator: the desktop app shows native ones from its main process (desktopBridge.notify), a
// browser the Web Notifications API; a click brings the window up and opens the item. The rules are
// notifications.logic.ts; the input is the shared portfolio, so no load of its own.
import { getClientSettings } from "../hooks/useSettings";
import { setTitleCount } from "../hooks/usePageTitle";
import type { AppRouter } from "../router";
import { effortsStore } from "./api";
import { inboxNotes, needsYouTotal, type Note, NOTHING_SEEN, type OnScreen } from "./notifications.logic";

/**
 * This page's notification permission. "unsupported": no Web Notifications API (iOS Safari outside a web app added to
 * the Home Screen, or a page not served over https).
 */
export function notificationPermission(): NotificationPermission | "unsupported" {
  return typeof Notification === "undefined" || !window.isSecureContext ? "unsupported" : Notification.permission;
}

// Kept until closed, so a click still finds its handler.
const open = new Set<Notification>();

/** Shows one notification; null once shown, else why it could not be. */
export async function showNotification(title: string, body: string, onClick: () => void): Promise<string | null> {
  if (window.desktopBridge) return window.desktopBridge.notify(title, body, onClick).catch((e) => String(e?.message ?? e));
  if (notificationPermission() !== "granted") return "not allowed in this browser";
  try {
    const n = new Notification(title, { body });
    open.add(n);
    n.onclose = () => open.delete(n);
    n.onclick = () => {
      n.close();
      open.delete(n);
      window.focus();
      onClick();
    };
    return null;
  } catch (e) {
    return String((e as Error)?.message ?? e); // Android Chrome has the API but shows notifications only from a service worker
  }
}

/** Watches the portfolio for the rest of the run. */
export function startNotifications(router: AppRouter) {
  let seen = NOTHING_SEEN;
  let last: unknown = null;
  // What the focused window shows; nothing while it is in the background.
  const onScreen = (): OnScreen => {
    if (document.visibilityState !== "visible" || !document.hasFocus()) return null;
    const p = (router.state.matches.at(-1)?.params ?? {}) as { host?: string; effort?: string; block?: string };
    return p.host && p.effort ? { host: p.host, effort: p.effort, block: p.block ?? null } : null;
  };
  const go = (n: Note) =>
    void (n.block
      ? router.navigate({ to: "/$host/$effort/$block", params: { host: n.host, effort: n.effort, block: n.block } })
      : router.navigate({ to: "/$host/$effort", params: { host: n.host, effort: n.effort } }));
  const update = () => {
    const efforts = effortsStore.get().value;
    if (!efforts || efforts === last) return; // an error leaves the value as it was
    last = efforts;
    const total = needsYouTotal(efforts);
    setTitleCount(total);
    void window.desktopBridge?.setBadgeCount(total).catch(() => {});
    const s = getClientSettings();
    const out = inboxNotes(seen, efforts, {
      kinds: { ask: s.notifications && s.notifyAsk, done: s.notifications && s.notifyDone, merge: s.notifications && s.notifyMerge },
      onScreen: onScreen(),
    });
    seen = out.seen;
    // A browser that hasn't allowed notifications is a setting, not a failure: Settings → Notifications says so and
    // asks. Only an attempt that could show and didn't is worth a warning (EFT-322: one per item was console noise).
    if (!window.desktopBridge && notificationPermission() !== "granted") return;
    for (const n of out.show)
      void showNotification(n.title, n.body, () => go(n)).then((why) => why && console.warn(`notification not shown: ${why}`));
  };
  effortsStore.subscribe(update);
  update();
}
