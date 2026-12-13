// After t3code apps/web/src/components/settings/NotificationSettings.tsx: the permission request on turning
// notifications on, and its messages, are t3code's; the Off/sound modes are a switch per inbox kind here, and a test
// button stands in for waiting on a real ASK.
import { useState } from "react";

import { isElectron } from "../../env";
import { useGT } from "../../lib/i18n";
import { notificationPermission, showNotification } from "../../lib/notifications";
import { type ClientSettings, useClientSettings, useUpdateClientSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

type KindKey = "notifyAsk" | "notifyDone" | "notifyMerge";

export function NotificationsSettingsPanel() {
  const gt = useGT();
  const settings = useClientSettings();
  const updateSettings = useUpdateClientSettings();
  const [permission, setPermission] = useState(notificationPermission);
  const [message, setMessage] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);

  // The desktop app may always show them (macOS asks once, in System Settings); a browser asks per site.
  const allowed = isElectron || permission === "granted";
  const on = settings.notifications && allowed;

  /** Asks the browser, from a click as browsers require; true once granted. */
  const ask = async (): Promise<boolean> => {
    if (allowed) return true;
    if (permission === "unsupported") {
      setMessage(
        gt`This browser cannot show notifications here. On an iPhone, add the app to the Home Screen (Share, Add to Home Screen) and open it from there; elsewhere, open it over https.`,
      );
      return false;
    }
    setRequesting(true);
    const answer = await Notification.requestPermission().catch(() => "denied" as const);
    setRequesting(false);
    setPermission(answer);
    if (answer !== "granted") {
      setMessage(gt`Notifications are blocked for this site. Allow them in the browser's site settings, then turn this on again.`);
      return false;
    }
    return true;
  };

  const kinds: Array<{ key: KindKey; title: string; description: string }> = [
    { key: "notifyAsk", title: gt`Questions`, description: gt`A block asks you something (NEEDS YOU): its name and the question.` },
    { key: "notifyDone", title: gt`Done`, description: gt`A block says it is DONE: its name and the done line.` },
    { key: "notifyMerge", title: gt`Ready to merge`, description: gt`One of an effort's PRs is ready to merge: its number and title.` },
  ];

  return (
    <SettingsPageContainer>
      <SettingsSection
        id="notifications"
        title={gt`Notifications`}
        description={gt`On this device, while the app is open. Nothing for items that were there when it started, nor for the chat you are looking at.`}
      >
        <SettingsRow
          id="notifications-enabled"
          title={gt`System notifications`}
          description={
            message ??
            (isElectron
              ? gt`The dock badge counts what needs you across efforts. If none show up, allow them for the app in System Settings > Notifications.`
              : gt`The tab title counts what needs you across efforts.`)
          }
          control={
            <Switch
              checked={on}
              disabled={requesting}
              aria-label={gt`System notifications`}
              onCheckedChange={async (checked) => {
                setMessage(null);
                if (checked && !(await ask())) return;
                updateSettings({ notifications: Boolean(checked) });
              }}
            />
          }
        />
        {kinds.map((k) => (
          <SettingsRow
            key={k.key}
            id={`notifications-${k.key}`}
            title={k.title}
            description={k.description}
            aria-disabled={!on || undefined}
            control={
              <Switch
                checked={settings[k.key]}
                disabled={!on}
                aria-label={k.title}
                onCheckedChange={(checked) => updateSettings({ [k.key]: Boolean(checked) } as Partial<ClientSettings>)}
              />
            }
          />
        ))}
        <SettingsRow
          id="notifications-test"
          title={gt`Test`}
          description={gt`Shows a sample notification now, focused or not.`}
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={requesting}
              onClick={async () => {
                setMessage(null);
                if (!(await ask())) return;
                const why = await showNotification(gt`ASK example · Effort`, gt`This is how a block's question shows up.`, () => {});
                if (why)
                  setMessage(
                    isElectron
                      ? gt`macOS did not show it (${{ why }}). Allow notifications for the app (Electron, in development) in System Settings > Notifications.`
                      : gt`The browser did not show it (${{ why }}).`,
                  );
              }}
            >
              {gt`Send a test`}
            </Button>
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
