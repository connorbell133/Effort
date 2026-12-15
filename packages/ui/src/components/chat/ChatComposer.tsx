// Ported from t3code apps/web/src/components/chat/ChatComposer.tsx and ComposerPrimaryActions.tsx: the Tiptap
// editor is a textarea with the editor's classes; banners, pending input, stash, mentions, t3code's dictation,
// steer/queue/interrupt and prompt history are dropped; the model picker comes in as `footerControl`. Attachments keep
// t3code's attach button, paste and drop, image tiles and file rows (ComposerAttachmentStrip.tsx), without
// previews, snapshots or upload progress. The form, main surface, body, footer and round send button stay.
// Enter sends; Shift+Enter is a new line.
// A leading "/" opens the block's slash commands (ComposerCommandMenu): arrows move, Enter or Tab inserts, Esc closes.
// The footer's right holds the model picker (ModelPicker), which a bare /model or /effort opens instead of sending, and
// the mic button (DictateButton: speech to text on the Mac).
import { FileIcon, PaperclipIcon, XIcon } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type DragEvent, type FormEvent, type KeyboardEvent, type ReactNode } from "react";

import { formatSize, isImageName, MAX_UPLOAD_BYTES, pasteAttaches, uploadOnce } from "../../shared/attachments";
import type { Channel, SlashCommand } from "../../shared/effort";
import { projectDraft, writeDraft } from "../../lib/projectOpening";
import { useCommands } from "../../lib/api";
import { useGT } from "../../lib/i18n";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { errorText } from "../../lib/errorText";
import { ComposerCommandMenu, ComposerCommandMenuLayer, commandOptionId } from "./ComposerCommandMenu";
import { composerMainSurfaceClassName } from "./ComposerSurface";
import { DictateButton } from "./DictateButton";
import { applyCommand, searchCommands, slashQuery } from "./composerSlashCommands";
import { bareCommand } from "./ModelPicker.logic";

// Restore the caret only across the immediate shell-to-chat handoff for this same project.
let editing: { project: string; start: number; end: number } | null = null;

interface Attachment {
  id: string;
  file: File;
  /** An object URL for an image's tile; revoked when it leaves the composer. */
  previewUrl: string | null;
  /** Where it was uploaded, once it was: a retried send reuses it (see uploadOnce). */
  path?: string;
}

export function ChatComposer({
  visible,
  effort,
  blockId,
  blockName,
  draftKey,
  terminalInput = false,
  harness = null,
  disabled,
  onSend,
  upload,
  placeholder,
  channel,
  footerControl,
  onBareCommand,
}: {
  visible: boolean;
  /** The block's effort: with it, a mic button dictates into the box (DictateButton). */
  effort?: string;
  blockId: string;
  blockName: string;
  draftKey?: string;
  terminalInput?: boolean;
  /** The board's harness for the block (its burst's kind), over the guess from its process. */
  harness?: string | null;
  /** In place of "Message BLOCK…". */
  placeholder?: string;
  /** How a send reaches the block (BlockModels.channel): over its harness's server, the placeholder says so. */
  channel?: Channel;
  /** Why sending is impossible, or null. */
  disabled: string | null;
  /** Uploads one file, answering its path. Absent where the client cannot upload: files are refused as they are added. */
  upload?: (file: File) => Promise<string>;
  /** Sends the text with the uploaded files' paths. */
  onSend: (text: string, paths: string[]) => Promise<void>;
  /** Beside the send button: the model picker. */
  footerControl?: ReactNode;
  /** A bare /model or /effort, which opens the picker in place of being sent. */
  onBareCommand?: (name: "model" | "effort") => void;
}) {
  const gt = useGT();
  const [prompt, updatePrompt] = useState(() => draftKey ? projectDraft(draftKey) : "");
  const setPrompt = (value: string) => {
    if (draftKey) writeDraft(draftKey, value);
    updatePrompt(value);
  };
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [dragging, setDragging] = useState(false);
  const [isSendBusy, setIsSendBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const hasSendableContent = prompt.trim().length > 0 || attachments.length > 0;
  const images = attachments.filter((a) => a.previewUrl !== null);
  const files = attachments.filter((a) => a.previewUrl === null);

  const urls = useRef(new Set<string>());
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);
  const release = (a: Attachment) => {
    if (!a.previewUrl) return;
    URL.revokeObjectURL(a.previewUrl);
    urls.current.delete(a.previewUrl);
  };

  const attach = (picked: File[]) => {
    if (!upload) {
      if (picked.length) toastManager.add({ type: "error", title: gt`Attach files from the Effort desktop app`, description: gt`This browser cannot send files to the block.` });
      return;
    }
    const tooLarge = picked.filter((f) => f.size > MAX_UPLOAD_BYTES);
    if (tooLarge.length)
      toastManager.add({
        type: "error",
        title: gt`Files over ${{ size: formatSize(MAX_UPLOAD_BYTES) }} cannot be attached`,
        description: tooLarge.map((f) => f.name).join(", "),
      });
    const added = picked
      .filter((f) => f.size <= MAX_UPLOAD_BYTES)
      .map((file): Attachment => {
        const previewUrl = isImageName(file.name) || file.type.startsWith("image/") ? URL.createObjectURL(file) : null;
        if (previewUrl) urls.current.add(previewUrl);
        return { id: `${file.name}-${file.size}-${file.lastModified}-${Math.random()}`, file, previewUrl };
      });
    if (added.length) setAttachments((prev) => [...prev, ...added]);
  };
  const remove = (a: Attachment) => {
    release(a);
    setAttachments((prev) => prev.filter((x) => x.id !== a.id));
  };

  const commands = useCommands(blockId || null, harness);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (!draftKey) return;
    const input = textareaRef.current;
    if (!input) return;
    // The last slot changes from null to the new block during the first open.
    const project = JSON.parse(draftKey.slice("effort.lead.draft.".length))[0] as string;
    if (editing?.project === project && (document.activeElement === document.body || !document.activeElement)) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(editing.start, editing.end);
    }
    editing = null;
    return () => {
      if (document.activeElement !== input) return;
      const saved = { project, start: input.selectionStart, end: input.selectionEnd };
      editing = saved;
      queueMicrotask(() => { if (editing === saved) editing = null; });
    };
  }, [draftKey]);
  const listId = useId();
  const [caret, setCaret] = useState(0);
  const [dismissedOn, setDismissedOn] = useState<string | null>(null); // the prompt Esc closed the menu on
  const [highlight, setHighlight] = useState<{ query: string; name: string } | null>(null);
  const query = slashQuery(prompt, caret);
  const menuOpen = visible && query !== null && dismissedOn !== prompt && !!commands?.length;
  const items = menuOpen ? searchCommands(commands, query, prompt.startsWith("$") ? "$" : "/") : [];
  const active = items.find((c) => highlight?.query === query && c.name === highlight.name) ?? items[0] ?? null;

  const pick = (command: SlashCommand) => {
    const next = applyCommand(prompt, caret, command);
    setPrompt(next.text);
    setCaret(next.caret);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(next.caret, next.caret);
    });
  };

  /** Arrows, Enter, Tab and Esc while the menu lists something; true when the key was the menu's. */
  const menuKey = (event: KeyboardEvent): boolean => {
    if (!active || query === null) return false;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step) {
      const i = (items.indexOf(active) + step + items.length) % items.length;
      setHighlight({ query, name: items[i]!.name });
    } else if (event.key === "Escape") {
      setDismissedOn(prompt);
    } else if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
      // The whole name typed already: Enter sends it as it is.
      if (event.key === "Enter" && query === active.name) return false;
      pick(active);
    } else return false;
    event.preventDefault();
    return true;
  };

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const text = prompt.trim();
    if ((!text && !attachments.length) || disabled !== null || isSendBusy) return;
    const bare = attachments.length ? null : bareCommand(text);
    if (bare && onBareCommand) {
      onBareCommand(bare);
      setPrompt("");
      setCaret(0);
      return;
    }
    setIsSendBusy(true);
    try {
      const paths = upload ? await uploadOnce(attachments, (a) => upload(a.file)) : [];
      if (!mounted.current) return;
      await onSend(text, paths);
      if (!draftKey || projectDraft(draftKey) === prompt) setPrompt("");
      setCaret(0);
      attachments.forEach(release);
      setAttachments([]);
    } catch (e) {
      toastManager.add({ type: "error", title: gt`Could not send`, description: errorText(e) });
    } finally {
      setIsSendBusy(false);
    }
  };

  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");

  const submitLabel = terminalInput ? gt`Type in terminal` : gt`Send message`;

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="mx-auto w-full min-w-0 max-w-(--chat-content-max-width)"
      data-chat-composer-form="true"
      onDragOver={(event) => {
        if (!hasFiles(event) || disabled !== null) return;
        event.preventDefault();
        setDragging(!!upload);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(event) => {
        if (!hasFiles(event) || disabled !== null) return;
        event.preventDefault();
        setDragging(false);
        attach(Array.from(event.dataTransfer.files));
      }}
    >
      <div className="relative">
        {menuOpen ? (
          <ComposerCommandMenuLayer anchor={textareaRef.current}>
            <ComposerCommandMenu
              listId={listId}
              items={items}
              isLoading={false}
              activeName={active?.name ?? null}
              onHighlight={(name) => query !== null && setHighlight({ query, name })}
              onSelect={pick}
            />
          </ComposerCommandMenuLayer>
        ) : null}
        <div data-chat-composer-main-surface="true" className={composerMainSurfaceClassName()}>
          {/* Why Send is off: shown while the composer still takes a draft, else read to screen readers only. */}
          {disabled && <p data-composer-reason className={draftKey ? "px-4 pt-3 text-xs text-muted-foreground" : "sr-only"} id={listId + "-reason"}>{disabled}</p>}
          <div
            data-chat-composer-surface="true"
            className={cn("rounded-2xl transition-[background-color] duration-200", dragging && "bg-accent/60")}
          >
            <div data-chat-composer-body="true" className="relative px-4 pb-2 pt-3.5 sm:pt-4">
              {images.length > 0 ? (
                <div data-chat-composer-images="true" className="mb-3 flex max-w-full flex-wrap gap-2">
                  {images.map((a) => (
                    <div
                      key={a.id}
                      className="group/attachment relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-border/80 bg-background"
                    >
                      <img src={a.previewUrl!} alt={a.file.name} className="h-full w-full object-cover" />
                      <Button
                        variant="overlay"
                        size="icon-xs"
                        className="absolute right-1 top-1 opacity-0 transition-opacity group-hover/attachment:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                        onClick={() => remove(a)}
                        aria-label={gt`Remove ${{ name: a.file.name }}`}
                      >
                        <XIcon />
                      </Button>
                    </div>
                  ))}
                </div>
              ) : null}
              {files.length > 0 ? (
                <div data-chat-composer-files="true" className="mb-3 flex flex-col gap-1">
                  {files.map((a) => (
                    <div key={a.id} className="flex min-w-0 items-center gap-2 py-1 text-sm text-foreground">
                      <FileIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{a.file.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{formatSize(a.file.size)}</span>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => remove(a)}
                        aria-label={gt`Remove ${{ name: a.file.name }}`}
                      >
                        <XIcon />
                      </Button>
                    </div>
                  ))}
                </div>
              ) : null}
              <textarea
                ref={textareaRef}
                aria-autocomplete="list"
                aria-expanded={menuOpen}
                aria-controls={menuOpen && items.length ? listId : undefined}
                aria-activedescendant={active ? commandOptionId(listId, active.name) : undefined}
                aria-label={gt`Message ${{ title: blockName }}`}
                data-testid="composer-editor"
                className={cn(
                  "composer-tiptap -m-1 block max-h-52 min-h-[round(up,calc(2lh+--spacing(2)),1px)] w-[calc(100%+--spacing(2))] resize-none overflow-y-auto p-1 whitespace-pre-wrap wrap-break-word bg-transparent leading-relaxed text-foreground [field-sizing:content] placeholder:text-placeholder focus:outline-none",
                  "text-(length:--font-size-prompt,var(--text-sm))",
                )}
                aria-describedby={disabled ? listId + "-reason" : undefined}
                disabled={!draftKey && disabled !== null}
                placeholder={
                  placeholder ??
                  (draftKey ? null : disabled) ??
                  (channel?.send === "server" ? gt`Message ${{ title: blockName }}… (to its thread, not typed)` : gt`Message ${{ title: blockName }}…`)
                }
                value={prompt}
                onChange={(event) => {
                  setPrompt(event.target.value);
                  setCaret(event.target.selectionStart);
                }}
                onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
                onPaste={(event) => {
                  if (disabled) return;
                  const pasted = Array.from(event.clipboardData.files);
                  if (!pasteAttaches(pasted.map((f) => f.name), event.clipboardData.getData("text/plain"))) return;
                  event.preventDefault();
                  attach(pasted);
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || menuKey(event)) return;
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void submit();
                  }
                }}
              />
            </div>
            <div
              data-chat-composer-footer="true"
              className="flex min-w-0 flex-nowrap items-center overflow-visible px-2 pb-2"
            >
              <input
                ref={fileInput}
                type="file"
                multiple
                className="hidden"
                onChange={(event) => {
                  const picked = Array.from(event.currentTarget.files ?? []);
                  event.currentTarget.value = "";
                  attach(picked);
                }}
              />
              {upload ? (
                <SharedTooltipTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={disabled !== null}
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => fileInput.current?.click()}
                      aria-label={gt`Attach files`}
                    />
                  }
                  label={gt`Attach files`}
                >
                  {/* The clip's weight sits in its upper loop; 1px down reads as centered on the row. */}
                  <PaperclipIcon className="translate-y-px" />
                </SharedTooltipTrigger>
              ) : null}
              <div
                data-chat-composer-actions="right"
                className="flex min-w-0 flex-1 flex-nowrap items-center justify-end gap-2"
              >
                <div
                  data-chat-composer-controls="footer"
                  className="min-w-0 flex-1"
                />
                {visible && footerControl}
                {visible && effort ? (
                  <DictateButton effort={effort} blockId={blockId} target={() => textareaRef.current} disabled={disabled !== null} />
                ) : null}
                <SharedTooltipTrigger render={<span className="inline-flex" />} label={submitLabel}>
                  <button
                    type="submit"
                    className={cn(
                      "relative isolate flex h-9 w-9 items-center justify-center overflow-hidden rounded-full shadow-xs transition-all duration-150 enabled:cursor-pointer enabled:inset-shadow-control-highlight hover:scale-105 active:inset-shadow-control-pressed active:shadow-none disabled:pointer-events-none disabled:shadow-none disabled:hover:scale-100 sm:h-8 sm:w-8 [&_svg]:pointer-events-none",
                      "bg-message-action text-message-action-foreground enabled:shadow-message-action/24 hover:bg-message-action-hover disabled:bg-foreground/12 disabled:text-muted-foreground",
                    )}
                    disabled={isSendBusy || disabled !== null || !hasSendableContent}
                    aria-label={submitLabel}
                    aria-busy={isSendBusy || undefined}
                  >
                    {isSendBusy ? (
                      <Spinner size="sm" aria-hidden="true" />
                    ) : (
                      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                        <path
                          d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    )}
                  </button>
                </SharedTooltipTrigger>
              </div>
            </div>
          </div>
        </div>
      </div>
    </form>
  );
}
