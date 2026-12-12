// The harnesses the app knows, by kind (Block.harness): per kind, how its chat, slash commands and models are read.
// Each kind is its own file; a function a kind does not have yet is null, and the bridge then answers as for a shell.
import type { BlockLive, BlockModels, BlockSession, HarnessKind, SlashCommand } from "../../shared/effort.ts";
import type { TranscriptParser } from "../transcript.ts";
import { claude } from "./claude.ts";
import { codex } from "./codex.ts";
import { opencode } from "./opencode.ts";

/** A block's running harness, as `rex block call process` and `ps` give it. */
export interface Running {
  home: string; // this Mac's home: where the harness keeps its config
  cwd: string; // the block's folder
  args: string; // its command line (`ps -o args=`)
}

export interface Harness {
  /** The transcript file its session record names → chat rows, and a tool result's image out of it. null: no chat yet. */
  transcript: { parser: () => TranscriptParser; image: (path: string, tool: string, index: number) => Promise<string> } | null;
  /** The slash commands the composer's menu offers. */
  commands: (b: Running) => Promise<SlashCommand[]>;
  /**
   * The models picker: list, levels and what it runs now, and the chat's channel (transcript, session: the recorded
   * path and session id, if any). null: no picker.
   */
  models: ((b: Running, transcript: string | null, session: string | null) => Promise<BlockModels>) | null;
  /** The harness's own server, for a block that is its client (Codex's app-server daemon); session: its thread. */
  server?: {
    readiness: (home: string, session: string) => Promise<"ready" | "notLoaded" | "unavailable">;
    /** Sends as the human's next message: false when the block is not the server's client (then it is typed). */
    send: (home: string, session: string, text: string) => Promise<boolean>;
    /** What it asks and writes now (subscribing to it first, when the server holds it). */
    live: (home: string, session: string) => Promise<BlockLive>;
    /** Answers an open approval question: false when it is not one of this session's. */
    approve: (home: string, session: string, id: number | string, decision: string) => Promise<boolean>;
    /** Called with a session whenever what it asks or writes changes. */
    onChange: (f: (session: string) => void) => void;
  };
  /** The Session tab out of its transcript (path) and session id; home: this Mac's. null: it records none yet. */
  session: ((path: string, session: string | null, home: string) => Promise<BlockSession>) | null;
  /** Milliseconds between typed text (a send, a nudge) and its Enter. As rexapi.SUBMIT_PAUSE. */
  submitPause: number;
}

const HARNESSES: Record<HarnessKind, Harness> = { claude, codex, opencode };

/** The harness of a kind; null for a shell, a raw command or a kind the app does not know. */
export const harnessFor = (kind: unknown): Harness | null =>
  typeof kind === "string" && Object.hasOwn(HARNESSES, kind) ? HARNESSES[kind as HarnessKind] : null;
