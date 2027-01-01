// A question waiting on you, in the sidebar under the row that asks. The question is cut to three lines; the
// rest is read where the row opens. Its actions are answers, or Reply and the voice button.
import { type ComponentProps, type ReactNode, useState } from "react";

import { cn } from "../../lib/utils";
import { Button, VoiceButton } from "./Button";
import { ModelMark } from "./ModelMark";
import { PixelSymbol } from "./PixelSymbol";

export function AskCard({
  name,
  owner = "burst",
  harness = null,
  question,
  onOpen,
  children,
  className,
}: {
  name: string;
  /** Who is asking. An effort's orchestrator uses the lane symbol and the name "Orchestrator". */
  owner?: "burst" | "effort" | "lead";
  harness?: string | null;
  question: string;
  /** Opens the asking block, where the whole question is. */
  onOpen?: () => void;
  /** The actions under the question: answers with the suggested one first, or a ReplyField. */
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex py-0.5 pl-(--space-indent)", className)}>
      <div className="flex min-w-0 flex-1 flex-col gap-(--space-gap) rounded-card bg-raised px-(--space-pad) pb-(--space-pad)">
        <div className="flex h-8.5 items-center gap-(--space-gap)">
          <PixelSymbol kind={owner} status="asks" />
          <span className="min-w-0 flex-1 truncate text-row font-semibold leading-5 text-text">{name}</span>
          <ModelMark harness={harness} />
        </div>
        <div className="flex flex-col gap-2.5 pl-6">
          <p className="line-clamp-3 text-menu leading-4.5 text-body">{question}</p>
          <div className="flex flex-wrap items-center gap-1.5">
            {children}
            {onOpen ? (
              <Button tone="text" onClick={onOpen}>
                Open
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * A one-line reply inside a card: a well, the voice button and Send. Enter sends. Empty text cannot be sent.
 * voice: the voice button's props (listening, onClick); leave out to hide it.
 */
export function ReplyField({
  onSend,
  voice,
  placeholder = "Reply",
  className,
}: {
  onSend: (text: string) => void;
  voice?: ComponentProps<typeof VoiceButton>;
  placeholder?: string;
  className?: string;
}) {
  const [text, setText] = useState("");
  const send = () => {
    const reply = text.trim();
    if (!reply) return;
    onSend(reply);
    setText("");
  };
  return (
    <form
      className={cn("flex min-w-0 flex-1 basis-full items-center gap-1.5", className)}
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <input
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-(--size-row) min-w-0 flex-1 rounded-row bg-field px-(--space-gap) text-menu leading-4.5 text-text outline-none placeholder:text-quiet focus-visible:inset-ring focus-visible:inset-ring-field-line"
      />
      {voice ? <VoiceButton {...voice} /> : null}
      <Button type="submit" tone="text" disabled={!text.trim()}>
        Send
      </Button>
    </form>
  );
}
