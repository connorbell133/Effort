// Plain names and one-line descriptions for Settings → Effort, keyed by the config key `rex-effort config set`
// takes. The meanings follow docs/reference/config.md; change both together.

import type { EffortSummary } from "../../shared/effort";
import { plainSession } from "../../lib/effortState.logic.ts";

/**
 * The efforts Settings offers to pick: only sessions Effort manages. A plain Rex session (such as the Effort App's
 * own) has no config to write settings to (EFT-260).
 */
export const settingsEfforts = <T extends Pick<EffortSummary, "effort">>(efforts: readonly T[]): T[] =>
  efforts.filter((e) => !plainSession(e));

/** The effort Settings shows when the URL names none: the first live effort, else the first live session. */
export const defaultSettingsEffort = (efforts: readonly Pick<EffortSummary, "name" | "effort" | "live">[]): string | null =>
  (efforts.find((e) => e.live && !plainSession(e)) ?? efforts.find((e) => e.live))?.name ?? null;

/**
 * The effort a Settings page shows for the URL's `?effort=`. A name the list does not hold (a typo, a removed effort, a
 * stale link) is not an effort: reading it resolves the global values as if it were one, and every write to it is
 * refused, so the page says it is missing and shows the default effort in its place (EFT-347). Until the list loads
 * nothing is shown, so a missing name never stands in for an effort, even briefly.
 */
export function settingsEffortFor(
  picked: string | null,
  efforts: readonly Pick<EffortSummary, "name" | "effort" | "live">[] | null,
): { effort: string | null; missing: string | null } {
  if (!efforts) return { effort: null, missing: null };
  if (picked !== null && efforts.some((e) => e.name === picked)) return { effort: picked, missing: null };
  return { effort: defaultSettingsEffort(efforts), missing: picked };
}

/** What a Settings page says when the URL names no effort the list holds. */
export const missingEffortText = (missing: string, shown: string | null): string =>
  `No effort named “${missing}”.` + (shown ? ` Showing ${shown} instead.` : "");

export type EffortSettingCopy = { label: string; description: string };

export const effortSettingCopy: Readonly<Record<string, EffortSettingCopy>> = {
  orchestrator: {
    label: "Orchestrator block",
    description: "The effort's one orchestrator. It stays placed and receives kickoffs and DONE / NEEDS YOU notices.",
  },
  kickoff: {
    label: "Kickoff message",
    description: "What the orchestrator is sent to start a ticket. {ticket} is replaced by the ticket id.",
  },
  agent_cmd: {
    label: "Agent command",
    description: "The command that starts an agent when a burst's profile names none, such as claude --model opus.",
  },
  ticket: {
    label: "Ticket pattern",
    description: "A regular expression that finds ticket ids in PR titles and branches.",
  },
  tickets: {
    label: "Extra tickets",
    description: "Tickets this effort owns besides its bursts' own. A PR naming one belongs to the effort.",
  },
  since_days: {
    label: "PR lookback (days)",
    description: "How far back to look for your PRs in the effort's repos.",
  },
  pr_poll_seconds: {
    label: "PR refresh (seconds)",
    description: "How often open PRs are fetched from GitHub. 0 always asks.",
  },
  merge_ready: {
    label: "Merge-ready checks",
    description: "What an open PR needs before it counts as ready to merge: not a draft, checks green, review approved, proof current, or a named check command.",
  },
  proof_marker: {
    label: "Proof marker",
    description: "A PR comment counts as proof when it contains this text and its first line names a commit.",
  },
  ask_marker: {
    label: "Question marker",
    description: "Text printed on an agent's screen that means it needs you, when it can't signal directly.",
  },
  done_marker: {
    label: "Done marker",
    description: "Text printed on an agent's screen that means it finished, when it can't signal directly.",
  },
  typing_marker: {
    label: "Prompt pattern",
    description: "How an agent's prompt line starts. Text typed after it is never overwritten by a nudge or send.",
  },
  screen_chrome: {
    label: "Terminal overlay text",
    description: "Text a terminal draws over its own screen, such as its hint while scrolled up. A block's status line skips screen lines that contain it.",
  },
  notify_orchestrator: {
    label: "Tell the orchestrator about signals",
    description: "Types each new DONE or NEEDS YOU from an agent into the orchestrator once.",
  },
  nudge_after: {
    label: "Nudge after (seconds)",
    description: "How long a burst can sit idle and unfinished before it is reminded what is left.",
  },
  nudge_max: {
    label: "Nudges per burst",
    description: "How many reminders an idle burst gets at most.",
  },
  auto_detach: {
    label: "Detach new blocks",
    description: "Moves a block Effort started in its own window into its folder once its agent has started.",
  },
  folders: {
    label: "Folder rules",
    description: "Name patterns that put blocks in a folder other than the default.",
  },
  roles: {
    label: "Role rules",
    description: "Name patterns that set a block's role before it is guessed from its process.",
  },
  role_folders: {
    label: "Folders by role",
    description: "The folder for blocks that are not agents: recorders, services and shells.",
  },
  recorder: {
    label: "Proof recorder",
    description: "The plugin that records proof for PRs.",
  },
  interval: {
    label: "Refresh (seconds)",
    description: "How often the effort's state is recomputed.",
  },
  board_window: {
    label: "Open a Board window",
    description: "Also opens a terminal Board window when the effort is created.",
  },
  theme: {
    label: "Board theme",
    description: "The colour theme of the terminal Board.",
  },
  port_range: {
    label: "Port range",
    description: "The ports services and rex-effort port lease from.",
  },
  dictation_vocabulary: {
    label: "Dictation words",
    description: "Words dictation should spell exactly as written here, added to the effort's own glossary.",
  },
};

/**
 * A row's label and description: the plain copy when there is one. Every key this engine has carries copy (a test reads
 * core.ts `defaults`); a newer host's key this build does not know yet reads as words, never as a raw key.
 */
export function effortSettingText(key: string): EffortSettingCopy {
  const last = key.split(".").at(-1) || key;
  const words = last.replace(/[_-]+/g, " ").trim();
  return effortSettingCopy[key] ?? { label: words ? words[0]!.toUpperCase() + words.slice(1) : key, description: "" };
}
