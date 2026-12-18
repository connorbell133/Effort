import { setupAction } from "./setupTerminal.ts";
import { effortHome } from "./localPaths.ts";
import type { SettingRow } from "@effort/client-ts";
import { harnessItems as probeHarness, runProbe, toolSetupItems, type HarnessSetup, type RunProbe } from "@effort/gateway/node";
import type { SetupItem, SetupSnapshot } from "@effort/ui/setup";
import { readLinearSetup } from "./linearSetup.ts";
import { legacyDesktopRead } from "./cli.ts";
import { viaServe } from "./rexConnection.ts";
import { effortRoot } from "./appPath.ts";

export { githubAuthenticated, githubItems, runProbe, setupHarnessConfig, setupHarnessKind, toolItem, type Probe, type RunProbe } from "@effort/gateway/node";

type DiscoverSkills = (kind: "claude" | "codex") => Promise<boolean>;
const discoverSkills: DiscoverSkills = kind =>
  viaServe("setup.skills", { kind }, () => legacyDesktopRead<boolean>("setup.skills", { kind }), "compatibility");

export const harnessItems = (run: RunProbe, c: HarnessSetup, discover: DiscoverSkills = discoverSkills): Promise<SetupItem[]> =>
  probeHarness(run, c, discover);

export async function collectSetup(
  link: boolean, pending: boolean, settings: () => Promise<SettingRow[]>, run: RunProbe = runProbe,
): Promise<SetupSnapshot> {
  const { items, kind } = await toolSetupItems(link, settings, discoverSkills, run);
  const { source, state, detail } = await readLinearSetup();
  items.push({id:"linear",label:"Linear",required:false,state,detail,evidence:state === "ready" ? "API identity verified" : undefined});
  for (const item of items) item.action = setupAction(item.id,kind,effortRoot(),effortHome(),process.env.GH_HOST || "github.com");
  return {checkedAt:new Date().toISOString(),items,linearSource:source,canManageLinearKey:process.platform === "darwin",canOpenSetupTerminal:process.platform === "darwin",engineRefreshPending:pending};
}
