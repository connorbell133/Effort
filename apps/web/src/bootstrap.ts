import { startRenderer } from "@effort/ui";
import { httpBridge } from "@effort/ui/http";
import { version } from "../package.json";

startRenderer(httpBridge(), version);
