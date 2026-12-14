import { startRenderer } from "@effort/ui";
import { httpBridge } from "@effort/ui/http";
import { version } from "../../package.json";

// The packaged HTTP server also serves this build. Only Electron has a preload.
startRenderer(window.rexEffort ?? httpBridge(), version);
