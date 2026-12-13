import type { DesktopIncident, RendererIncident } from "../../../../engine/node/src/shared/incidents.ts";

function exitCode(reason: string): DesktopIncident["code"] | undefined {
  switch (reason) {
    case "crashed": return "electron.renderer-crash";
    case "oom": return "electron.renderer-oom";
    case "killed": return "electron.renderer-killed";
    case "launch-failed": return "electron.renderer-launch-failed";
    case "integrity-failure": return "electron.renderer-integrity";
    case "abnormal-exit":
    case "memory-eviction": return "electron.renderer-abnormal";
  }
}

export function windowHealth(record: (event: DesktopIncident | RendererIncident) => void, quitting: () => boolean) {
  let closing = false;
  let hanging = false;
  let booting = true;
  let bootstrapRecorded = false;
  let active = true;
  const include = () => active && !closing && !quitting();
  const bootstrapFailed = () => {
    if (!bootstrapRecorded && include()) {
      bootstrapRecorded = true;
      record({ code: "renderer.bootstrap", frame: "renderer.bootstrap" });
    }
  };

  return {
    close: () => { closing = true; },
    keepOpen: () => { closing = false; },
    dispose: () => { active = false; },
    loading: () => { booting = true; bootstrapRecorded = false; },
    loaded: () => { booting = false; },
    loadFailed(code: number, mainFrame: boolean) {
      if (mainFrame && booting && code !== -3) bootstrapFailed();
    },
    preloadFailed: bootstrapFailed,
    exited(reason: string) {
      const code = exitCode(reason);
      hanging = false;
      if (code && include()) record({ code, frame: "electron.window" });
    },
    unresponsive() {
      if (!hanging && include()) {
        hanging = true;
        record({ code: "electron.renderer-hang", frame: "electron.window" });
      }
    },
    responsive: () => { hanging = false; },
  };
}
