import { invoke } from "./bridge.ts";

try {
  await invoke(process.argv.slice(2), process.env.RUNE_WORKER_OWNER);
  process.stdout.write(JSON.stringify({ ok: true }) + "\n");
} catch (error) {
  process.stdout.write(JSON.stringify({ ok: false, message: error instanceof Error ? error.message : String(error) }) + "\n");
  process.exitCode = 1;
}
