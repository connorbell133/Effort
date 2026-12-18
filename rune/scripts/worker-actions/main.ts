import { invoke } from "./bridge.ts";
import { openInRexPrefix, openInRexFeedback } from "../../../packages/ui/src/shared/openInRexFeedback.ts";

try {
  await invoke(process.argv.slice(2), process.env.RUNE_WORKER_OWNER);
  process.stdout.write(JSON.stringify({ ok: true }) + "\n");
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stdout.write(JSON.stringify({ ok: false, message: message.startsWith(openInRexPrefix) ? openInRexFeedback(error) : message }) + "\n");
  process.exitCode = 1;
}
