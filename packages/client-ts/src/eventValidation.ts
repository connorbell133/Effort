import { ENGINE_PROTOCOL_VERSION, type Patch, type RexEvent, type TranscriptChanged, type WireObject } from "./protocol.js";
import { matchesFrame } from "./resultValidation.js";

export type EngineDiagnostic = {
  frame: "link" | "event" | "patch" | "progress" | "json";
  message: string;
};

type Push =
  | { kind: "link"; link: "up" | "down" }
  | { kind: "event"; event: RexEvent }
  | { kind: "transcript"; event: TranscriptChanged }
  | { kind: "patch"; patch: Patch };

/** Validate the historical unversioned greeting and pushes against their shared payload shapes. */
export function readPush(frame: WireObject, allowUnversioned: boolean): Push | EngineDiagnostic | undefined {
  const kind = (["link", "event", "patch"] as const).find(key => Object.hasOwn(frame, key));
  if (kind === undefined) return;
  const versioned = !Object.hasOwn(frame, "version") && allowUnversioned
    ? { ...frame, version: ENGINE_PROTOCOL_VERSION }
    : frame;
  const invalid = { frame: kind, message: "The engine sent an invalid " + kind + " frame." };
  if (!matchesFrame(kind, versioned)) return invalid;
  if (kind === "link") return { kind, link: frame.link as "up" | "down" };
  if (kind === "event") {
    const event = frame.event as RexEvent;
    if (event.event === "transcript.changed") {
      if (frame.version !== ENGINE_PROTOCOL_VERSION) return invalid;
      return { kind: "transcript", event: event as TranscriptChanged };
    }
    return { kind, event };
  }
  const patch = frame.patch as Patch;
  if ("block" in patch && patch.block !== undefined && patch.fields.id !== undefined && patch.fields.id !== patch.block) return invalid;
  if ("home" in patch && patch.home !== undefined) {
    const { home, effort, revision } = patch;
    if (home.name !== effort) return invalid;
    if (revision && (home.host !== revision.host || home.revision?.host !== revision.host
      || home.revision.epoch !== revision.epoch || home.revision.sequence !== revision.sequence
      || home.revision.observedAt !== revision.observedAt)) return invalid;
  }
  return { kind, patch };
}
