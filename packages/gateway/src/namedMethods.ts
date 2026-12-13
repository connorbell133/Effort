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
] as const;

export type BridgeMethod = (typeof names)[number];

export const isBridgeMethod = (name: string) => names.some(method => method === name);
