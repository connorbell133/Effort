// The mic button (README, "Dictation"): records in this page, cuts the audio at pauses (Segmenter) and sends each
// segment as 16 kHz PCM to the bridge's `dictate`, which transcribes it on the Mac; the text lands at the caret of
// `target`, as typed text would (an input event, so a controlled textarea's onChange sees it).
// Tap starts and stops; holding over 300 ms is push-to-talk. While recording, Esc discards and Enter stops (it does
// not send). It shows only where recording can work: a secure context with getUserMedia and AudioWorklet, and a
// bridge with `dictation`.
import { DownloadIcon, MicIcon, MicOffIcon, SquareIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  AUTO_STOP_QUIET_SECONDS,
  AUTO_STOP_SECONDS,
  type DictationState,
  insertDictated,
  pcmBase64,
  Resampler,
  rms,
  SAMPLE_RATE,
  Segmenter,
} from "../../shared/dictation";
import { api } from "../../lib/api";
import { useGT } from "../../lib/i18n";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { errorText } from "../../lib/errorText";

const HOLD_MS = 300;
const canRecord = () =>
  typeof window !== "undefined" && window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && typeof AudioWorkletNode !== "undefined";

interface Recording {
  stream: MediaStream;
  ctx: AudioContext;
  seg: Segmenter;
  level: number;
}

/** Sets a textarea's value as typing would: React's value tracker sees it, and onChange runs. */
function typeInto(el: HTMLTextAreaElement, text: string) {
  const { value, caret } = insertDictated(el.value, el.selectionStart, el.selectionEnd, text);
  if (value === el.value) return;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
  el.setSelectionRange(caret, caret);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const mb = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;

export function DictateButton({
  effort,
  blockId = null,
  target,
  disabled = false,
  className,
}: {
  effort: string;
  /** The block whose changed files join the glossary; null for a box that is not a block's. */
  blockId?: string | null;
  target: () => HTMLTextAreaElement | null;
  disabled?: boolean;
  className?: string;
}) {
  const gt = useGT();
  const [model, setModel] = useState<DictationState | null>(null); // null: hidden
  const [denied, setDenied] = useState<string | null>(null);
  const [recording, setRecording] = useState<{ at: number } | null>(null);
  const [, tick] = useState(0);
  const [pending, setPending] = useState(0);
  const rec = useRef<Recording | null>(null);
  const gen = useRef(0); // bumped by cancel: answers for an older recording are dropped
  const chain = useRef<Promise<void>>(Promise.resolve());
  const press = useRef<{ at: number; started: boolean } | null>(null);
  const starting = useRef(false); // getUserMedia is out: a stop meanwhile applies once it is in
  const wantStop = useRef(false);
  const targetRef = useRef(target);
  targetRef.current = target;

  // What the button can do: nothing (hidden), fetch the model, or record.
  useEffect(() => {
    if (!canRecord() || !api.dictation) return;
    let live = true;
    const refresh = () => api.dictation!().then((s) => live && setModel(s), () => {});
    void refresh(); // an older bridge without it stays hidden
    const off = api.onChange((change) => { if (change.dictation) void refresh(); });
    return () => { live = false; off(); };
  }, []);
  // While the model downloads: its progress, each second.
  useEffect(() => {
    if (model?.state !== "downloading") return;
    const t = setInterval(() => {
      api.dictation!().then((s) => {
        setModel(s);
        if (s.state === "error") toastManager.add({ type: "error", title: gt`Speech model`, description: s.error });
      }, () => {});
    }, 1000);
    return () => clearInterval(t);
  }, [model?.state, gt]);
  // The timer and level ring, while recording.
  useEffect(() => {
    if (!recording) return;
    const t = setInterval(() => tick((n) => n + 1), 100);
    return () => clearInterval(t);
  }, [recording]);
  // Esc discards and Enter stops, before the composer sees either (it would send on Enter).
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || (e.key !== "Escape" && !(e.key === "Enter" && !e.shiftKey))) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") cancel();
      else stop();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  });
  useEffect(() => () => cancel(), []); // unmounted while recording: let the microphone go

  const fail = (title: string, e: unknown) =>
    toastManager.add({ type: "error", title, description: errorText(e) });

  /** Sends one segment; answers land in order, at the caret as it is then. */
  const post = (pcm: Float32Array) => {
    const g = gen.current;
    const b64 = pcmBase64(pcm);
    setPending((n) => n + 1);
    chain.current = chain.current
      .then(() => api.dictate!(effort, blockId, b64))
      .then(
        (r) => {
          const el = targetRef.current();
          if (g === gen.current && el && r.text) typeInto(el, r.text);
        },
        (e) => {
          if (g !== gen.current) return;
          fail(gt`Dictation failed`, e);
          void api.dictation!().then(setModel, () => {});
        },
      )
      .finally(() => setPending((n) => n - 1));
  };

  const teardown = () => {
    const r = rec.current;
    rec.current = null;
    setRecording(null);
    r?.stream.getTracks().forEach((t) => t.stop());
    void r?.ctx.close().catch(() => {});
    return r;
  };
  function stop() {
    if (!rec.current && starting.current) return void (wantStop.current = true);
    const r = teardown();
    const last = r?.seg.flush();
    if (last) post(last);
  }
  function cancel() {
    gen.current++;
    wantStop.current = starting.current;
    teardown();
  }

  async function start() {
    if (rec.current || starting.current) return;
    starting.current = true;
    wantStop.current = false;
    try {
      await record();
    } finally {
      starting.current = false;
    }
    if (wantStop.current) stop();
  }
  async function record() {
    let stream: MediaStream;
    try {
      // Auto gain on: speech then sits well above the pause threshold (SPEECH_RMS). The rest would colour the voice.
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true } });
    } catch (e) {
      const name = (e as { name?: string })?.name;
      const why =
        name === "NotAllowedError" || name === "SecurityError"
          ? gt`Microphone permission denied: allow it in the browser's (or System Settings') privacy settings`
          : name === "NotFoundError"
            ? gt`No microphone found`
            : String((e as Error)?.message ?? e);
      setDenied(why);
      return fail(gt`Cannot record`, why);
    }
    setDenied(null);
    try {
      // 16 kHz from the browser itself; one that refuses to connect a microphone to it gets resampled here.
      let ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
      let src: MediaStreamAudioSourceNode;
      try {
        src = ctx.createMediaStreamSource(stream);
      } catch {
        void ctx.close();
        ctx = new AudioContext();
        src = ctx.createMediaStreamSource(stream);
      }
      await ctx.audioWorklet.addModule(new URL("../../lib/dictationWorklet.js", import.meta.url));
      const tap = new AudioWorkletNode(ctx, "dictation-tap");
      const r: Recording = { stream, ctx, seg: new Segmenter(), level: 0 };
      const rs = new Resampler(ctx.sampleRate);
      tap.port.onmessage = (e: MessageEvent<Float32Array>) => {
        if (rec.current !== r) return;
        const chunk = rs.push(e.data);
        r.level = r.level * 0.8 + rms(chunk) * 0.2;
        for (const s of r.seg.feed(chunk)) post(s);
        if (r.seg.quietSince >= AUTO_STOP_QUIET_SECONDS * SAMPLE_RATE || r.seg.total >= AUTO_STOP_SECONDS * SAMPLE_RATE) stop();
      };
      src.connect(tap);
      rec.current = r;
      setRecording({ at: performance.now() });
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop());
      fail(gt`Cannot record`, e);
    }
  }

  if (!model) return null;

  // Download the default model, or recheck the selected Ollama model.
  if (model.state !== "ready") {
    const label =
      model.state === "downloading"
        ? gt`Downloading the speech model: ${{ pct: Math.round((model.progress ?? 0) * 100) }}%`
        : model.state === "error"
          ? `${model.error} ${gt`Press to try again.`}`
          : model.state === "unavailable"
            ? `${model.error} ${gt`Press to refresh.`}`
            : gt`Download speech model (${{ size: mb(model.bytes) }})`;
    return (
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size={model.state === "downloading" ? "sm" : "icon-sm"}
            className={className}
            data-dictate={model.state}
            aria-label={label}
            disabled={disabled}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => {
              if (model.state === "downloading") return;
              api.dictation!(model.state !== "unavailable").then(setModel, (e) => fail(gt`Speech model`, e));
            }}
          />
        }
        label={label}
      >
        {model.state === "downloading" ? (
          <>
            <Spinner size="sm" aria-hidden />
            <span className="tabular-nums text-xs">{Math.round((model.progress ?? 0) * 100)}%</span>
          </>
        ) : model.state === "error" || model.state === "unavailable" ? (
          <MicOffIcon className="text-destructive-foreground" />
        ) : (
          <DownloadIcon />
        )}
      </SharedTooltipTrigger>
    );
  }

  const r = rec.current;
  const label = recording ? gt`Stop dictating (Enter); Esc discards` : denied ?? gt`Dictate (hold to talk)`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          variant={recording ? "destructive" : "ghost"}
          size={recording ? "sm" : "icon-sm"}
          className={cn(recording && "rounded-full tabular-nums transition-shadow", className)}
          style={recording ? { boxShadow: `0 0 0 ${Math.min(8, 1 + (r?.level ?? 0) * 60).toFixed(1)}px color-mix(in srgb, var(--color-destructive, red) 28%, transparent)` } : undefined}
          data-dictate={recording ? "recording" : pending ? "transcribing" : "idle"}
          aria-label={label}
          aria-pressed={!!recording}
          disabled={disabled && !recording}
          // Pointer: down starts; up stops a hold over HOLD_MS, or a second tap. Keyboard (click with detail 0) toggles.
          onPointerDown={(e) => {
            e.preventDefault(); // the textarea keeps focus and its caret
            if (e.button !== 0) return;
            press.current = { at: performance.now(), started: !rec.current };
            if (!rec.current) void start();
          }}
          onPointerUp={() => {
            const p = press.current;
            press.current = null;
            if (!p) return;
            if (!p.started || performance.now() - p.at > HOLD_MS) stop();
          }}
          onClick={(e) => {
            if (e.detail !== 0) return;
            if (rec.current) stop();
            else void start();
          }}
        />
      }
      label={label}
    >
      {recording ? (
        <>
          <SquareIcon className="size-3 fill-current" />
          <span className="text-xs">{mmss((performance.now() - recording.at) / 1000)}</span>
        </>
      ) : pending ? (
        <Spinner size="sm" aria-hidden />
      ) : denied ? (
        <MicOffIcon />
      ) : (
        <MicIcon />
      )}
    </SharedTooltipTrigger>
  );
}
