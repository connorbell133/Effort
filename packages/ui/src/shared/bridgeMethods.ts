import type { Bridge } from "./effort.ts";

type Methods = Required<Omit<Bridge, "onChange" | "onPatch" | "settingsWrites" | "localOnly">>;
export type BridgeMethod = keyof Methods;

const names = [
  "openSetupTerminal", "setupStatus", "saveLinearKey", "removeLinearKey",
  "portfolio", "board", "transcript", "transcriptSlice", "toolImage", "send",
  "upload", "file", "findFiles", "readFile", "openInRex", "commands",
  "diff", "capture", "models", "key", "answerPrompt", "switchTargets", "switchHarness", "switchCheck", "burstCheck", "profileModels",
  "newTargets", "favorites", "favorite", "live", "session", "approve",
  "run", "settings", "profiles", "projectConfig", "projectConfigUpdate", "configPatch", "configSet", "configUnset",
  "prompt", "promptSet", "which", "burst", "operationLookup", "reviewAction", "upkeepPreview", "upkeepApply", "sweep", "retire",
  "doctor", "checkoutActions", "checkoutAction", "closeBlock", "reopen", "archived", "closeEffort", "init", "handoff",
  "notes", "addNote", "newEffort", "inspectProject", "projectProvider", "leadBinding", "openProjectLead", "poll", "dictate", "dictation", "dictationModels",
  "hosts", "hostSet", "addProject", "folders",
] as const satisfies readonly BridgeMethod[];

export const isBridgeMethod = (name: string) => names.some(method => method === name);

/** Only these request channels cross the bridge. Subscriptions use their transport’s event stream. */
export function bridgeMethods(invoke: (name: BridgeMethod, ...args: unknown[]) => Promise<unknown>): Methods {
  return Object.fromEntries(names.map((name) => [name, (...args: unknown[]) => invoke(name, ...args)])) as Pick<Methods, (typeof names)[number]>;
}
