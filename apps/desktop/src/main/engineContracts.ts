import type { EngineOperation, EngineResult as SdkResult } from "@effort/client-ts";
import type {
  ArchivedBlock, EffortHome, EffortSummary, ProjectConfig, SettingRow, SkillCheck,
} from "@effort/ui/bridge";

// The legacy desktop helper and bridge use renderer views of these results.
type RendererResults = {
  // Chat cards use the known action variants in the desktop's Board model.
  board: EffortHome;
  // The renderer uses activity and inbox rows for portfolio badges and notifications.
  portfolio: EffortSummary[];
  // Archived chat metadata uses the renderer's archived block model.
  archived: ArchivedBlock[];
  // The settings form models each row with a value, including an undefined value.
  settings: SettingRow[];
  "settings.global": SettingRow[];
  // The project form edits named profile override objects.
  "project.config": ProjectConfig;
  "project.config.update": ProjectConfig;
  // Callers use the same preflight view for both the socket and legacy helper.
  "burst.check": SkillCheck;
  "switch.check": SkillCheck;
};

// A view can refine the named wire fields. Open wire rows also accept future
// fields, which do not require a string index signature on the renderer model.
type NamedFields<T> = T extends (infer Item)[] ? NamedFields<Item>[]
  : T extends object ? { [K in keyof T as string extends K ? never : K]: NamedFields<T[K]> }
  : T;
type CheckViews<T extends Record<keyof RendererResults, true>> = T;
type CheckedRendererResults = CheckViews<{
  [K in keyof RendererResults]: NamedFields<RendererResults[K]> extends NamedFields<SdkResult<K>> ? true : false;
}>;

export type EngineResult<K extends EngineOperation> =
  K extends keyof CheckedRendererResults ? RendererResults[K] : SdkResult<K>;

export type EngineRead =
  | "archived" | "archived.screen" | "block.diff" | "board" | "burst.check" | "call" | "handoff"
  | "harness.commands" | "harness.models" | "harness.profileModels" | "harness.catalog"
  | "operation.lookup" | "portfolio" | "profiles" | "project.config" | "project.inspect" | "project.lead.binding"
  | "project.provider" | "prompt.read" | "screen" | "settings" | "settings.global" | "notes"
  | "setup.skills" | "effort.diagnosis";
