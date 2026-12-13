// Run against the built renderer with Node 24, jj on PATH, and headless Chrome.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { checkoutDiff } from "../src/main/diff.ts";
import { serveBridge } from "../src/main/http.ts";
import { fixtureBridge } from "../../../engine/node/src/shared/fixtureBridge.ts";

test("keyboard navigation in the built Changes panel", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "changes-navigation-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = join(dir, "repo"), file = join(cwd, "retry.ts");
  const jj = (...args) => execFileSync("jj", args, {
    cwd: dir, stdio: "pipe", env: { ...process.env, JJ_USER: "Fixture", JJ_EMAIL: "fixture@example.com" },
  });
  jj("git", "init", "--colocate", cwd);
  const base = Array.from({ length: 90 }, (_, i) => {
    if (i === 0) return "export const retryDelayMs = 100;";
    if (i === 39) return "  return retry(100);";
    if (i === 40) return "  // Next attempt";
    if (i === 71) return "  return retry(250);";
    if (i === 19 || i === 59) return "  return Math.floor(remaining);";
    return "// context " + i;
  }).join("\n") + "\n";
  writeFileSync(file, base);
  jj("-R", cwd, "commit", "-m", "base");
  const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
  git("remote", "add", "origin", join(dir, "unused-remote"));
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const committed = base.replace("return retry(100)", "return retry(250)");
  writeFileSync(file, committed);
  jj("-R", cwd, "commit", "-m", "commit first retry edit");
  const recorded = committed.replace("// Next attempt", "// Next attempt after delay").replace("retry(250);\n// context 72", "retry(300);\n// context 72").replace("100;", "250;").replaceAll("Math.floor", "Math.ceil");
  writeFileSync(file, recorded);
  jj("-R", cwd, "status");
  const live = "// Recovery delay\n" + recorded.replace("250;", "400;");
  writeFileSync(file, live);

  const home = await fixtureBridge.board("Demo"), block = home.blocks[0].id;
  const events = new Set();
  const server = serveBridge({
    ...fixtureBridge,
    diff: async (_effort, _block, recorded) => checkoutDiff(cwd, recorded, () => ({ projectKey: "demo", enabled: true })),
  }, cb => { events.add(cb); return () => events.delete(cb); }, undefined,
  process.env.RENDERER_DIR || fileURLToPath(new URL("../out/renderer", import.meta.url)));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ channel: "chrome", executablePath: process.env.CHROMIUM_PATH, headless: true });
  t.after(() => browser.close());
  async function open(t, split = false) {
    const page = await browser.newPage({ viewport: { width: 1430, height: 820 } });
    t.after(() => page.close());
    await page.goto(`http://127.0.0.1:${server.address().port}/local/Demo/${block}?panel=changes`);
    if (split) await page.getByLabel("Split diff view").click();
    const fileButton = page.getByRole("button", { name: /retry.ts/ });
    await fileButton.focus();
    await page.keyboard.press("Enter");
    const patch = page.locator('[data-changes-file="retry.ts"]');
    await patch.locator('[data-line][tabindex="0"]').first().waitFor();
    return { page, patch, fileButton };
  }
  const active = locator => locator.evaluate(el => el.matches(":focus"));
  await t.test("real refresh preserves actual row focus and respects focus leaving the patch", async t => {
    const { page, patch, fileButton } = await open(t);
    const ceil = patch.locator('[data-line="21"]').filter({ hasText: "Math.ceil" });
    const edit = async delay => {
      writeFileSync(file, live.replace("400;", delay + ";"));
      for (const notify of events) notify({ block });
      await patch.locator("[data-line]").filter({ hasText: `retryDelayMs = ${delay};` }).waitFor();
    };
    await ceil.focus();
    await edit(401);
    assert.ok(await active(ceil), "replacement row has actual DOM focus");
    await page.keyboard.press("ArrowUp");
    assert.ok(await ceil.evaluate(el => el.previousElementSibling.matches(":focus")), "arrows continue from the restored row");
    await fileButton.focus();
    await edit(402);
    assert.ok(await active(fileButton), "refresh leaves outside focus alone");
    await ceil.focus();
    await ceil.evaluate(el => el.blur());
    await edit(403);
    assert.ok(await page.evaluate(() => document.activeElement === document.body), "explicit blur stays blurred");
  });
  await t.test("source switch retains the shifted statement in its hunk", async t => {
    const { page, patch } = await open(t);
    const liveRow = patch.locator('[data-line="21"]').filter({ hasText: "Math.ceil" });
    await liveRow.focus();
    const offset = row => {
      const view = row.getRootNode().host.closest(".overflow-auto");
      return row.getBoundingClientRect().top - view.getBoundingClientRect().top;
    };
    await liveRow.evaluate(row => {
      const view = row.getRootNode().host.closest(".overflow-auto");
      view.style.maxHeight = "160px";
      view.scrollTop += row.getBoundingClientRect().top - view.getBoundingClientRect().top - 33;
    });
    await page.evaluate(() => new Promise(requestAnimationFrame));
    const before = await liveRow.evaluate(offset);
    const source = page.getByText("Recorded @", { exact: true });
    await source.click();
    await patch.locator("[data-line]").filter({ hasText: "retryDelayMs = 250;" }).waitFor();
    const entry = patch.locator('[data-line][tabindex="0"]');
    assert.equal(await entry.getAttribute("data-line"), "20");
    assert.match(await entry.textContent(), /Math.ceil/);
    assert.ok(Math.abs(await entry.evaluate(offset) - before) <= 1, "shifted statement stays at its reading offset");
    assert.ok(await active(source), "switch keeps focus on the toolbar");
  });
  await t.test("keyboard re-entry follows the after-side statement from addition to context and back", async t => {
    const { page, patch, fileButton } = await open(t);
    const added = patch.locator('[data-line-type="change-addition"]').filter({ hasText: "return retry(250);" });
    await added.click();
    await page.getByText("Recorded @", { exact: true }).click();
    const target = patch.locator('[data-line="40"][data-line-type="context"]').filter({ hasText: "return retry(250);" });
    await target.waitFor();
    assert.ok(await patch.locator('[data-line-type="change-deletion"]').filter({ hasText: "return retry(250);" }).count());
    await fileButton.focus();
    await page.keyboard.press("Tab");
    assert.ok(await active(target), "matching context keeps focus even with identical deleted text");
    await page.getByText("Live files", { exact: true }).click();
    await added.waitFor();
    await fileButton.focus();
    await page.keyboard.press("Tab");
    assert.ok(await active(added), "returning from unified context picks the after side");

    const deleted = patch.locator('[data-line-type="change-deletion"]').filter({ hasText: "return retry(250);" });
    await deleted.click();
    await page.getByText("Recorded @", { exact: true }).click();
    await target.waitFor();
    await fileButton.focus();
    await page.keyboard.press("Tab");
    assert.ok(await active(deleted), "a before-side reader stays on the deletion with identical text");
  });
  await t.test("both split columns support Tab, arrow and hunk navigation", async t => {
    const { page, patch, fileButton } = await open(t, true);
    await fileButton.focus();
    for (const side of ["deletions", "additions"]) {
      const column = patch.locator(`[data-code][data-${side}]`);
      const entry = column.locator('[data-line][tabindex="0"]');
      assert.equal(await entry.count(), 1);
      for (let n = 0; n < 4 && !(await active(entry)); n++) await page.keyboard.press("Tab");
      assert.ok(await active(entry), side + " reached from keyboard");
      await page.keyboard.press("PageDown");
      assert.ok(Number(await entry.getAttribute("data-line")) > 10);
      const line = Number(await entry.getAttribute("data-line"));
      await page.keyboard.press("ArrowDown");
      assert.equal(Number(await entry.getAttribute("data-line")), line + 1);
      assert.ok(await active(entry));
    }
    assert.equal(await patch.locator('[data-line][tabindex="0"]').count(), 2);
  });
});
