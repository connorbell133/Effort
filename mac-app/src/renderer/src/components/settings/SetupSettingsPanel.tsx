import { SetupStatusRow } from "./SetupStatusRow";
import { useEffect, useState } from "react";
import { usePostHog } from "@posthog/react";
import { api } from "../../lib/api";
import { useSetup } from "../../hooks/useSetup";
import { isSetupReminderDismissed, setSetupReminderDismissed } from "../../lib/setupReminders.store";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { IncidentHistory } from "../IncidentBoundary";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

export function SetupSettingsPanel() {
  const {value, error, retry, onOpen, stale, loading} = useSetup();
  const posthog = usePostHog();
  const [draft,setDraft] = useState("");
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  useEffect(() => {onOpen(); return () => setDraft("");}, []);
  const change = async (remove: boolean) => {
    const candidate = draft;
    setDraft(""); setBusy(true); setMessage("");
    try {
      if (remove) await api.removeLinearKey(); else await api.saveLinearKey(candidate);
      posthog?.capture(remove ? "linear_key_removed" : "linear_key_saved");
      setMessage(remove ? "Saved key removed. An inherited environment key may still be used." : "Key saved in macOS Keychain.");
    } catch (e) {setMessage(e instanceof Error ? e.message : "Credential change could not be verified. Check again.");}
    finally {setBusy(false);retry();}
  };
  return <SettingsPageContainer>
    <SettingsSection title="Global setup on this Mac" description="This setup applies across projects on this Mac. Rex and GitHub are required checks. Harnesses and Linear are optional. Open a setup command in Terminal when you need it; checks never install or sign in." headerAction={<Button onClick={retry} variant="outline">Check again</Button>}>
      {loading && <p role="status" className="p-4 text-sm">Checking setup…{value && " Showing last checked results."}</p>}
      {!value && !loading && !error && <p role="status" className="p-4 text-sm">Setup status unknown.</p>}
      {(error || stale) && <p role={error ? "alert" : "status"} className="p-4 text-sm">{error ? "Setup check failed." : "Setup results are stale."} Retained results are from the last check. Check again.</p>}
      <ul className="divide-y px-3 sm:px-4">{value?.items.map(item => <li key={item.id}><SetupStatusRow showReminder={isSetupReminderDismissed(item) ? () => setSetupReminderDismissed(item,false) : undefined} item={item} stale={stale || !!error} canOpenTerminal={value.canOpenSetupTerminal === true} /></li>)}</ul>
      {value && <p className="px-4 py-2 text-xs text-muted-foreground">Checked {new Date(value.checkedAt).toLocaleTimeString()}. {value.engineRefreshPending && "Engine refresh pending; reconnect to apply saved credentials to active work."}</p>}
    </SettingsSection>
    <SettingsSection title="Linear API key" description="Stored globally for this Effort home in macOS Keychain. A saved key takes precedence over the inherited environment. Removing it does not revoke it in Linear.">
      <SettingsRow title="API key" description={value?.canManageLinearKey ? "Enter a key from Linear → Settings → Security & access. A read-only identity check must pass before replacing the saved key." : "Enter or replace the key in the native Effort desktop app on this Mac. Other platforms can use LINEAR_API_KEY."}>
        {value?.canManageLinearKey && <form className="flex flex-wrap items-center gap-2 py-2" onSubmit={e=>{e.preventDefault();void change(false);}}>
          <label htmlFor="linear-api-key" className="sr-only">Linear API key</label>
          <Input id="linear-api-key" type="password" autoComplete="off" value={draft} onChange={e=>setDraft(e.target.value)} disabled={busy} maxLength={4096} className="min-w-0 flex-1" />
          <Button type="submit" disabled={busy || !draft}>Save key</Button>
          <Button type="button" variant="outline" disabled={busy || (value.linearSource !== "saved" && value.linearSource !== "unavailable")} onClick={()=>void change(true)}>Remove saved key</Button>
        </form>}
        <p role="status" aria-live="polite" className="py-2 text-sm">{busy ? "Validating credential change…" : message}</p>
      </SettingsRow>
    </SettingsSection>
    <SettingsSection title="Local incident history" description="Recent errors and hangs from this device. The preview contains event codes, build information and counts.">
      <div className="p-4"><IncidentHistory /></div>
    </SettingsSection>
  </SettingsPageContainer>;
}
