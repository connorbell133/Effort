// Dictation (README, "Dictation"): the page records 16 kHz mono PCM, cuts it into segments at pauses and sends each
// to the bridge's `dictate`, which transcribes it on this Mac. Shared: the main process checks
// what the page sends against the same limits.

export const SAMPLE_RATE = 16_000;
/** The most one `dictate` takes: Whisper reads 30 s windows, and its prompt (the glossary) applies to the first only. */
export const MAX_SEGMENT_SECONDS = 30;
/** The least: shorter is a click, not a word. */
export const MIN_SEGMENT_SECONDS = 0.3;
/** 16-bit samples, base64: 30 s is 960,000 bytes, 1,280,000 characters. */
export const MAX_PCM_BASE64 = Math.ceil((MAX_SEGMENT_SECONDS * SAMPLE_RATE * 2) / 3) * 4;

// Implementation note: one fixed loudness threshold (RMS of a frame, full scale 1). The browser's auto gain is on, so speech sits
// far above it; tune here if a quiet voice is cut or a loud room never pauses.
export const SPEECH_RMS = 0.012;
/** The page closes a segment after this much quiet, once it holds MIN_SPEECH_SECONDS... */
export const PAUSE_SECONDS = 0.6;
export const MIN_SPEECH_SECONDS = 2;
/** ...and always at this length, under the bridge's cap. */
export const FORCE_SECONDS = 28;
/** Recording stops by itself after this much quiet, and at this length. */
export const AUTO_STOP_QUIET_SECONDS = 10;
export const AUTO_STOP_SECONDS = 300;

/** The model's state, as `dictation` answers it: the mic button's. */
export const DEFAULT_DICTATION_MODEL = "whisper";
export const OLLAMA_DICTATION_PREFIX = "ollama/";

export interface OllamaDictationModels {
  state: "ready" | "offline" | "unsupported" | "partial";
  names: string[];
}

export interface DictationModels {
  selected: string;
  ollama: OllamaDictationModels;
}

export interface DictationState {
  state: "ready" | "missing" | "downloading" | "error" | "unavailable";
  /** 0..1 while downloading. */
  progress?: number;
  /** Why the model is unavailable or the last download failed. */
  error?: string;
  /** The model file's size, for "Download speech model (257 MB)". */
  bytes: number;
}

/** Root mean square of samples (full scale 1). */
export function rms(pcm: Float32Array, from = 0, to = pcm.length): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += pcm[i]! * pcm[i]!;
  return to > from ? Math.sqrt(sum / (to - from)) : 0;
}

/** Whether any 20 ms frame of pcm is loud enough to be speech: Whisper writes "you" or "Thanks for watching!" on silence. */
export function hasSpeech(pcm: Float32Array, threshold = SPEECH_RMS / 2): boolean {
  const frame = SAMPLE_RATE / 50;
  for (let i = 0; i < pcm.length; i += frame) if (rms(pcm, i, Math.min(i + frame, pcm.length)) >= threshold) return true;
  return false;
}

/**
 * Cuts a stream of PCM chunks into segments at pauses: a segment closes after PAUSE_SECONDS of quiet once it is
 * MIN_SPEECH_SECONDS long and holds speech, and always at FORCE_SECONDS. A segment with no speech is dropped.
 */
export class Segmenter {
  private chunks: Float32Array[] = [];
  private length = 0;
  private quietRun = 0; // samples of quiet at the end of the current segment
  private speech = false; // the current segment holds speech
  /** Samples of quiet since the last speech (or the start): for the auto-stop. */
  quietSince = 0;
  /** Samples fed in all. */
  total = 0;

  /** Feeds one chunk; answers the segments it closed (zero or one). */
  feed(chunk: Float32Array): Float32Array[] {
    const loud = rms(chunk) >= SPEECH_RMS;
    this.chunks.push(chunk);
    this.length += chunk.length;
    this.total += chunk.length;
    if (loud) (this.speech = true), (this.quietRun = 0), (this.quietSince = 0);
    else (this.quietRun += chunk.length), (this.quietSince += chunk.length);
    const paused = this.speech && this.length >= MIN_SPEECH_SECONDS * SAMPLE_RATE && this.quietRun >= PAUSE_SECONDS * SAMPLE_RATE;
    if (!paused && this.length < FORCE_SECONDS * SAMPLE_RATE) return [];
    const out = this.flush();
    return out ? [out] : [];
  }

  /** The open segment, if it holds speech and is long enough to send; the segmenter starts empty again. */
  flush(): Float32Array | null {
    const { chunks, length, speech } = this;
    this.chunks = [];
    this.length = 0;
    this.quietRun = 0;
    this.speech = false;
    if (!speech || length < MIN_SEGMENT_SECONDS * SAMPLE_RATE) return null;
    const out = new Float32Array(length);
    let at = 0;
    for (const c of chunks) out.set(c, at), (at += c.length);
    return out;
  }
}

/** Float samples as base64 of 16-bit little-endian PCM: what `dictate` takes. */
export function pcmBase64(pcm: Float32Array): string {
  const ints = new Int16Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) ints[i] = Math.max(-1, Math.min(1, pcm[i]!)) * 32767;
  const bytes = new Uint8Array(ints.buffer);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(bin);
}

/** text inserted into value between start and end, spaced from its neighbours as typed words are. */
export function insertDictated(value: string, start: number, end: number, text: string): { value: string; caret: number } {
  const t = text.trim();
  if (!t) return { value, caret: end };
  const before = value.slice(0, start);
  const after = value.slice(end);
  const lead = before && !/\s$/.test(before) ? " " : "";
  const trail = after && !/^\s/.test(after) ? " " : "";
  const ins = lead + t + trail;
  return { value: before + ins + after, caret: start + lead.length + t.length };
}

/**
 * Linear resampling to SAMPLE_RATE across chunks, for a browser that will not record at 16 kHz itself (the page asks
 * its AudioContext for 16 kHz first; Firefox and maybe iOS Safari refuse to connect the microphone to one).
 */
export class Resampler {
  private pos = 0; // where the next output sample falls, in input samples from the start of the next chunk
  private last = 0; // the previous chunk's final sample
  private readonly from: number;
  constructor(from: number) {
    this.from = from;
  }
  push(chunk: Float32Array): Float32Array {
    if (this.from === SAMPLE_RATE) return chunk;
    const step = this.from / SAMPLE_RATE;
    const out: number[] = [];
    for (; this.pos < chunk.length; this.pos += step) {
      const i = Math.floor(this.pos);
      const a = i < 0 ? this.last : chunk[i]!;
      const b = i + 1 < chunk.length ? chunk[i + 1]! : a;
      out.push(a + (b - a) * (this.pos - i));
    }
    this.pos -= chunk.length;
    this.last = chunk[chunk.length - 1] ?? this.last;
    return Float32Array.from(out);
  }
}
