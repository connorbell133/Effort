import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { burstResultLine } from "../../../../shared/burstResult";
import type { BurstCreateReceipt } from "../../../../shared/effort";
import { api } from "~/lib/api";
import { burstRequests, subscribeBurstRequests, withBurstRequestLock } from "~/lib/burstRecovery";
import { SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

export function useBurstRecovery(effort: string, onStarted?: () => void) {
  const requestId = useSyncExternalStore(subscribeBurstRequests, () => burstRequests.get(effort));
  const [notice, setNotice] = useState<{ id: string; message: string } | null>(null);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const checks = useRef(new Set<string>());
  const activeEffort = useRef<string | null>(null);
  useLayoutEffect(() => {
    activeEffort.current = effort;
    return () => { activeEffort.current = null; };
  }, [effort]);

  const checking = !!requestId && requestId === checkingId;
  const message = notice?.id === requestId ? notice.message : "The host has not confirmed this burst.";
  const report = (id: string, message: string) => {
    if (activeEffort.current === effort && burstRequests.get(effort) === id) setNotice({ id, message });
  };
  const present = (id: string, result: string | BurstCreateReceipt, after?: string) => {
    if (burstRequests.get(effort) !== id) return;
    if (typeof result !== "string" && result.requestId !== id) {
      report(id, "The host replied with a different request ID.");
      return;
    }
    if (typeof result !== "string" && "message" in result && result.phase !== "failed") {
      report(id, result.message);
      return;
    }
    // Settle the original effort's request even if the user has navigated away. Its reply does not close another dialog.
    burstRequests.clear(effort, id);
    if (activeEffort.current !== effort) return;
    if (typeof result === "string") {
      toastManager.add({ type: "success", title: after ? "Burst submitted" : "Burst started", description: result });
    } else if ("message" in result) {
      toastManager.add({ type: "error", title: "Could not start the burst", description: result.message });
      return;
    } else {
      const waiting = result.phase === "starting" || (result.phase === "started" && result.harness === "waiting");
      toastManager.add({ type: "success", title: waiting ? "Burst starting" : result.phase === "queued" ? "Burst submitted" : "Burst started", description: burstResultLine(result) });
    }
    onStarted?.();
  };
  const check = async () => {
    if (!requestId || !api.operationLookup || checks.current.has(requestId)) return;
    checks.current.add(requestId);
    setCheckingId(requestId);
    try {
      const receipt = await api.operationLookup(effort, requestId);
      if (receipt?.result.phase === "uncertain" && receipt.evidence?.rexBlock === "present") {
        report(requestId, "Rex still shows the block from this request. Its launch did not finish confirming.");
      } else if (receipt) present(requestId, receipt.result);
      else report(requestId, "The host has no saved result for this request yet.");
    } catch (error) {
      report(requestId, String(error));
    } finally {
      checks.current.delete(requestId);
      setCheckingId(current => current === requestId ? null : current);
    }
  };
  const dismiss = async () => {
    if (!requestId || checks.current.has(requestId)) return;
    try {
      const dismissed = await withBurstRequestLock(effort, () => burstRequests.clear(effort, requestId));
      if (!dismissed) report(requestId, "Another app window is still waiting for this request.");
    } catch (error) {
      report(requestId, String(error));
    }
  };
  return { requestId, message, checking, check, dismiss, present, report };
}

export function BurstRecoveryNotice({ recovery, busy = false }: { recovery: ReturnType<typeof useBurstRecovery>; busy?: boolean }) {
  if (!recovery.requestId) return null;
  return (
    <div className="space-y-2">
      <p role="status" className="break-words text-xs text-muted-foreground">
        {recovery.message} Check the Board or Rex for the burst. Request {recovery.requestId}.
      </p>
      <div className="flex flex-wrap gap-2">
        {api.operationLookup && <Button type="button" size="sm" variant="outline" disabled={busy || recovery.checking} onClick={() => void recovery.check()}>Check request</Button>}
        <Button type="button" size="sm" variant="ghost" disabled={busy || recovery.checking} onClick={() => void recovery.dismiss()}>Dismiss after checking</Button>
      </div>
    </div>
  );
}

export function EffortBurstRecovery({ effort }: { effort: string }) {
  const recovery = useBurstRecovery(effort);
  if (!recovery.requestId) return null;
  return (
    <SettingsSection title="Pending burst request" aria-label="Pending burst request">
      <div className="px-3 py-3 sm:px-4">
        <BurstRecoveryNotice recovery={recovery} />
      </div>
    </SettingsSection>
  );
}
