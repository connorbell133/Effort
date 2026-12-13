import type { ChatMessage } from "../../../../../engine/node/src/shared/effort.ts";
import type { LeadBinding } from "../../../../../engine/node/src/shared/projectOpen.ts";
import { sameBinding } from "../../../../../engine/node/src/shared/projectOpen.ts";

export class ProjectIntents {
  private generation = 0;
  private opening = new Map<string, Promise<unknown>>();
  begin() { return ++this.generation; }
  current(generation: number) { return generation === this.generation; }
  once<T>(key: string, start: () => Promise<T>): Promise<T> {
    const pending = this.opening.get(key);
    if (pending) return pending as Promise<T>;
    const job = Promise.resolve().then(start).finally(() => this.opening.delete(key));
    this.opening.set(key, job);
    return job;
  }
}

export type OpenStage = "selected" | "identity" | "shell" | "provider" | "lead-created" | "lead-reused" |
  "transport-bound" | "send-writable" | "message-accepted" | "assistant-reply";
let sequence = 0;
export class OpenTrace {
  readonly attempt = ++sequence;
  private stages = new Set<OpenStage>();
  mark(stage: OpenStage) {
    if (this.stages.has(stage)) return;
    this.stages.add(stage);
    performance.mark("effort.project." + stage, { detail: { attempt: this.attempt } });
  }
}

/** Contents and native identifiers stay in the local observer. Performance marks carry only an attempt number. */
export class FirstExchange {
  private user: { id: string; index: number } | null = null;
  private superseded = false;
  readonly trace: OpenTrace;
  readonly binding: LeadBinding;
  private text: string;
  private after: number;
  constructor(trace: OpenTrace, binding: LeadBinding, text: string, after: number) {
    this.trace = trace;
    this.binding = binding;
    this.text = text;
    this.after = after;
  }
  accepted() {
    this.trace.mark("message-accepted");
  }
  observe(binding: LeadBinding, start: number, rows: ChatMessage[]) {
    if (this.superseded || !sameBinding(this.binding, binding)) return false;
    for (let index = Math.max(0, this.after - start); index < rows.length; index++) {
      const row = rows[index]!;
      if (this.user && start + index <= this.user.index) continue;
      if (!this.user) {
        if (row.role === "user" && row.text === this.text) {
          this.user = { id: row.id, index: start + index };
          this.accepted();
        }
      } else if (row.id === this.user.id) continue;
      else if (row.role === "user") { this.superseded = true; return false; }
      else if (row.role === "assistant" && row.id !== this.user.id && row.text.trim()) {
        this.trace.mark("assistant-reply");
        return true;
      }
    }
    return false;
  }
}

function sessionKey(project: string, block: string) {
  return "effort.lead.last-session." + JSON.stringify([project, block]);
}
export function draftKey(project: string, block?: string | null, session?: string) {
  const knownSession = block ? session || projectDraft(sessionKey(project, block)) : "";
  return "effort.lead.draft." + JSON.stringify([project, block ?? null, knownSession || null]);
}
const drafts = new Map<string, string>();
export function projectDraft(key: string): string {
  try { return sessionStorage.getItem(key) ?? drafts.get(key) ?? ""; } catch { return drafts.get(key) ?? ""; }
}
export function writeDraft(key: string, text: string) {
  if (text) drafts.set(key, text); else drafts.delete(key);
  try { if (text) sessionStorage.setItem(key, text); else sessionStorage.removeItem(key); } catch { /* Keep this window's draft. */ }
}
export function bindDraft(project: string, block: string, session?: string) {
  const previous = draftKey(project, block);
  const priorSession = projectDraft(sessionKey(project, block));
  if (session) writeDraft(sessionKey(project, block), session);
  const ready = draftKey(project, block);
  const pending = priorSession || !projectDraft(previous) ? draftKey(project) : previous;
  if (pending !== ready && projectDraft(pending) && !projectDraft(ready)) {
    writeDraft(ready, projectDraft(pending)); writeDraft(pending, "");
  }
  return ready;
}
