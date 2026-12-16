// The effort's handoff (`rex-effort handoff`) and notes (`rex-effort note`) on its dashboard: the notes newest first
// with an inline add, then the handoff as markdown with its time and a copy button. An archived effort shows its last
// handoff and notes, read only.
import { SendHorizontalIcon } from "lucide-react";
import { useRef, useState } from "react";

import { NOTE_MAX, type Handoff, type Note } from "../../shared/effort";
import { api, useLive, useLiveState } from "../../lib/api";
import ChatMarkdown from "../ChatMarkdown";
import { MessageCopyButton } from "../chat/MessageCopyButton";
import { LoadError } from "../LoadError";
import { SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { RefreshIcon } from "../ui/refresh-icon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { errorText } from "../../lib/errorText";

const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

function AddNote({ effort, onAdded }: { effort: string; onAdded: (notes: Note[]) => void }) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const add = async () => {
    const t = text.trim();
    if (!t) return;
    setSending(true);
    try {
      onAdded(await api.addNote!(effort, t));
      setText("");
    } catch (e) {
      toastManager.add({ type: "error", title: "Could not add the note", description: errorText(e) });
    } finally {
      setSending(false);
    }
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <InputGroup>
        <InputGroupInput
          size="sm"
          value={text}
          disabled={sending}
          onChange={(e) => setText(e.currentTarget.value)}
          placeholder="Add a note for the next orchestrator…"
          aria-label="Add a note"
          maxLength={NOTE_MAX}
        />
        <InputGroupAddon align="inline-end">
          <Button type="submit" size="icon-xs" variant="ghost" aria-label="Add note" disabled={!text.trim() || sending}>
            <SendHorizontalIcon />
          </Button>
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
}

export function HandoffSection({ effort, archived = false }: { effort: string; archived?: boolean }) {
  // The handoff runs a collect: written when the section opens, on Regenerate and after a note, not on every Rex event.
  const [stamp, setStamp] = useState(0);
  const handoff = useLiveState(api.handoff ? `${effort}#${stamp}` : null, () => api.handoff!(effort), { keep: `handoff\n${effort}` });
  // Notes change by the app's own edit (the stamp) or a `rex-effort note` in a terminal (seen on focus), never by a Rex event.
  const loaded = useLive<Note[]>(api.notes ? `${effort}#${stamp}` : null, () => api.notes!(effort), { onFocus: true, keep: `notes\n${effort}` });
  // The last list stays on screen while the next loads (after a note, Regenerate).
  const last = useRef<{ effort: string; notes: Note[] } | null>(null);
  if (loaded) last.current = { effort, notes: loaded };
  const notes = loaded ?? (last.current?.effort === effort ? last.current.notes : null);
  const lastHandoff = useRef<{ effort: string; handoff: Handoff } | null>(null);
  if (handoff.value) lastHandoff.current = { effort, handoff: handoff.value };
  const h = handoff.value ?? (lastHandoff.current?.effort === effort ? lastHandoff.current.handoff : null);
  const writing = !handoff.value && !handoff.error;
  if (!api.handoff) return null; // an older HTTP bridge
  const canAdd = !archived && Boolean(api.addNote);

  return (
    <SettingsSection
      title="Handoff"
      description={
        archived
          ? "The handoff it wrote when it was archived, and its notes."
          : "What a new orchestrator needs after losing context. Notes end every handoff."
      }
      headerAction={
        <div className="flex items-center gap-1.5">
          {h?.at ? (
            <span className="text-xs text-muted-foreground tabular-nums" title={h.at}>
              {h.final ? "Final" : "Written"} {when(h.at)}
            </span>
          ) : null}
          {h?.text ? <MessageCopyButton text={h.text} label="Copy handoff" variant="ghost" size="icon-xs" /> : null}
          {archived ? null : (
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label="Regenerate handoff"
                  onClick={() => setStamp((n) => n + 1)}
                />
              }
              label="Regenerate"
            >
              <RefreshIcon refreshing={writing} />
            </SharedTooltipTrigger>
          )}
        </div>
      }
    >
      <div data-slot="settings-row" className="space-y-2 px-3 py-3 sm:px-4">
        <h3 className="text-xs font-medium text-muted-foreground">Notes</h3>
        {canAdd ? (
          <AddNote
            effort={effort}
            onAdded={(n) => {
              last.current = { effort, notes: n };
              setStamp((s) => s + 1); // the handoff ends with the notes: write it again
            }}
          />
        ) : null}
        {notes === null ? (
          <p className="text-xs text-muted-foreground">Loading…</p>
        ) : notes.length === 0 ? (
          <p className="text-xs text-muted-foreground">No notes.</p>
        ) : (
          <ol className="space-y-1">
            {notes.map((n) => (
              <li key={n.n} className="flex min-w-0 gap-3 text-xs">
                <span className="w-28 shrink-0 text-muted-foreground tabular-nums">{n.at ?? `#${n.n}`}</span>
                <span className="min-w-0 flex-1 whitespace-pre-wrap text-foreground/85 [overflow-wrap:anywhere]">{n.text}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
      <div data-slot="settings-row" className="px-3 py-3 sm:px-4">
        {h?.text ? (
          <div className="max-h-[32rem] overflow-y-auto pe-1">
            <ChatMarkdown text={h.text} />
          </div>
        ) : handoff.error ? (
          <LoadError title="Could not write the handoff" error={handoff.error} retry={handoff.retry} />
        ) : (
          <p className="text-xs text-muted-foreground">
            {h ? "It wrote no handoff." : archived ? "Loading…" : "Writing the handoff…"}
          </p>
        )}
      </div>
    </SettingsSection>
  );
}
