import type { EngineOperation, EngineResult as SdkResult } from "@effort/client-ts";
import type {
  ArchivedBlock, EffortHome, EffortSummary, Handoff, Profile, SettingRow, SkillCheck,
} from "@effort/ui/bridge";
import type { ReviewOperation } from "@effort/ui/review-actions";

type Results = Record<ReviewOperation, string> & {
  board: EffortHome;
  portfolio: EffortSummary[];
  archived: ArchivedBlock[];
  handoff: Handoff;
  profiles: Profile[];
  settings: SettingRow[];
  "settings.global": SettingRow[];
  "burst.check": SkillCheck;
  "switch.check": SkillCheck;
};
export type EngineResult<K extends EngineOperation> =
  K extends keyof Results ? Results[K] : SdkResult<K>;

export type EngineRead =
  | "archived" | "archived.screen" | "block.diff" | "board" | "burst.check" | "call" | "handoff"
  | "harness.commands" | "harness.models" | "harness.profileModels" | "harness.catalog"
  | "operation.lookup" | "portfolio" | "profiles" | "project.config" | "project.inspect" | "project.lead.binding"
  | "project.provider" | "prompt.read" | "screen" | "settings" | "settings.global" | "notes";
