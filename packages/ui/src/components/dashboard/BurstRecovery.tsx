import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { burstResultLine } from "../../shared/burstResult";
import type { BurstCreateReceipt, OperationReceipt } from "../../shared/effort";
import { api } from "../../lib/api";
import { burstRequests, subscribeBurstRequests, withBurstRequestLock } from "../../lib/burstRecovery";
import { errorText } from "../../lib/errorText";
import { watchBurstReceipt } from "../../lib/burstConfirmation";
import { SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

/**
 * A burst request's outcome. `inline`: a refusal stays in the caller's dialog until dismissed (`failure`), where a toast
 * would vanish before it is read and leave the dialog as if nothing happened (EFT-288).
 */
export function useBurstRecovery(effort: string, onStarted?: () => void, { inline = false }: { inline?: boolean } = {}) {
  const requestId = useSyncExternalStore(subscribeBurstRequests, () => burstRequests.get(effort));
  const [notice, setNotice] = useState<{ id: string; message: string; checkout?: string } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const checks = useRef(new Set<string>());
  const activeEffort = useRef<string | null>(null);
  useLayoutEffect(() => {
    activeEffort.current = effort;
    return () => { activeEffort.current = null; };
  }, [effort]);

  const checking = !!requestId && requestId === checkingId;
  const currentNotice = notice?.id === requestId ? notice : null;
  const report = (id: string, message: string, checkout?: string) => {
    if (activeEffort.current === effort && burstRequests.get(effort) === id) setNotice({ id, message, checkout });
  };
  const present = (id: string, result: string | BurstCreateReceipt, details: Pick<OperationReceipt, "resources" | "evidence"> & { after?: string } = {}) => {
    if (burstRequests.get(effort) !== id) return;
    if (typeof result !== "string" && result.requestId !== id) {
      report(id, "The host replied with a different request ID.");
      return;
    }
    if (typeof result !== "string" && "message" in result && result.phase !== "failed") {
      const message = result.phase === "uncertain" && details.evidence?.rexBlock === "present"
        ? "Rex still shows the block from this request. Its launch did not finish confirming."
        : result.message;
      report(id, message, details.resources?.checkout);
      return;
    }
    // Settle the original effort's request even if the user has navigated away. Its reply does not close another dialog.
    const onPresented = watchBurstReceipt(effort, id, result);
    burstRequests.clear(effort, id);
    if (activeEffort.current !== effort) return;
    if (typeof result === "string") {
      toastManager.add({ type: "success", title: details.after ? "Burst submitted" : "Burst started", description: result });
    } else if ("message" in result) {
      if (inline) setFailure(result.message);
      else toastManager.add({ type: "error", title: "Could not start the burst", description: result.message });
      return;
    } else {
      const waiting = result.phase === "starting" || (result.phase === "started" && result.harness === "waiting");
      toastManager.add({
        type: "success", title: waiting ? "Burst starting" : result.phase === "queued" ? "Burst submitted" : "Burst started",
        description: burstResultLine(result), data: onPresented ? { onPresented } : undefined,
      });
    }
    onStarted?.();
  };
  const check = async () => {
    if (!requestId || !api.operationLookup || checks.current.has(requestId)) return;
    checks.current.add(requestId);
    setCheckingId(requestId);
    try {
      const receipt = await api.operationLookup(effort, requestId);
      if (receipt) present(requestId, receipt.result, receipt);
      else report(requestId, "The host has no saved result for this request yet.");
    } catch (error) {
      report(requestId, errorText(error));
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
      report(requestId, errorText(error));
    }
  };
  return { requestId, notice: currentNotice, checking, check, dismiss, present, report, failure, clearFailure: () => setFailure(null) };
}

/** Why the last burst did not start, kept in the dialog until dismissed. */
export function BurstFailureNotice({ recovery }: { recovery: ReturnType<typeof useBurstRecovery> }) {
  if (!recovery.failure) return null;
  return (
    <div role="alert" className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-2">
      <p className="break-words text-xs text-destructive-foreground">
        <span className="font-medium">Could not start the burst.</span> {recovery.failure}
      </p>
      <Button type="button" size="xs" variant="ghost" onClick={recovery.clearFailure}>Dismiss</Button>
    </div>
  );
}

export function BurstRecoveryNotice({ recovery, busy = false }: { recovery: ReturnType<typeof useBurstRecovery>; busy?: boolean }) {
  if (!recovery.requestId) return null;
  return (
    <div className="space-y-2">
      <div role="status" className="break-words text-xs text-muted-foreground">
        <p>{recovery.notice?.message ?? "The host has not confirmed this burst."} Check the Board or Rex for the burst. Request {recovery.requestId}.</p>
        {recovery.notice?.checkout && <p className="mt-1">Checkout to inspect <code className="break-all">{recovery.notice.checkout}</code></p>}
      </div>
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
