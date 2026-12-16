import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

test("a blocking Rex read is killed at the preflight deadline and releases worker capacity", (t) => {
  const dir = mkdtempSync("/tmp/effort-check-timeout-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pid = join(dir, "rex.pid");
  writeFileSync(join(dir, "rex"), `#!${process.execPath}
    require("node:fs").writeFileSync(${JSON.stringify(pid)}, String(process.pid));
    setInterval(() => {}, 1000);
  `, { mode: 0o700 });
  const program = `
    import assert from "node:assert/strict";
    import { readFileSync } from "node:fs";
    import { setTimeout as delay } from "node:timers/promises";
    import { checkBurstInWorker } from ${JSON.stringify(new URL("./burstCheckWorker.ts", import.meta.url).href)};
    // Hold the test process open while production workers remain unref'ed.
    const hold = setTimeout(() => {}, 8000);
    try {
      const checks = Array.from({ length: 4 }, () => checkBurstInWorker({ effort: "Fixture" }, 1500));
      const results = await Promise.allSettled(checks);
      for (const item of results) {
        assert.equal(item.status, "rejected");
        assert.match(item.reason.message, /ETIMEDOUT|deadline/);
      }
      const child = Number(readFileSync(${JSON.stringify(pid)}, "utf8"));
      assert.throws(() => process.kill(child, 0), { code: "ESRCH" });
      await delay(300);
      const next = await checkBurstInWorker({ effort: "Fixture", dir: ${JSON.stringify(dir)} }, 1500);
      assert.equal(next.checkout, ${JSON.stringify(dir)});
      // More checks than workers at once: the extra ones wait their turn instead of failing as busy.
      const side = await Promise.all(Array.from({ length: 10 }, () =>
        checkBurstInWorker({ effort: "Fixture", dir: ${JSON.stringify(dir)} }, 4000)));
      for (const check of side) assert.equal(check.checkout, ${JSON.stringify(dir)});
    } finally { clearTimeout(hold); }
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", program], {
    cwd: dir,
    env: { HOME: dir, PATH: dir + ":/usr/bin:/bin", REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir },
    stdio: "pipe", timeout: 9000,
  });
});
