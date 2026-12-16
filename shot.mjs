import { createRequire } from "node:module";
const { chromium } = createRequire("/opt/node22/lib/node_modules/")("playwright");
const browser = await chromium.launch();
for (const [name, port] of [["before", 5300], ["after", 5301]]) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  const log = [];
  page.on("response", r => { if (r.url().includes("/bridge/")) log.push(r.status() + " " + new URL(r.url()).pathname); });
  await page.goto(`http://127.0.0.1:${port}/local/Demo/` + encodeURIComponent("block:00000000-0000-4000-8000-000000000001"));
  await page.waitForTimeout(12000);
  await page.screenshot({ path: `/tmp/proof/${name}-chat.png` });
  console.log(name, log.filter(l => /capture|transcript/.test(l)).slice(0, 6).join(" | "));
  console.log(name, "text:", (await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 400));
}
await browser.close();
const b2 = await chromium.launch();
for (const [name, port] of [["before", 5300], ["after", 5301]]) {
  const page = await b2.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  await page.goto(`http://127.0.0.1:${port}/local/Demo/` + encodeURIComponent("block:00000000-0000-4000-8000-000000000001"));
  await page.waitForTimeout(2000);
  await page.getByText("Terminal", { exact: true }).first().click().catch(e => console.log("click", e.message));
  await page.waitForTimeout(6000);
  await page.screenshot({ path: `/tmp/proof/${name}-terminal.png` });
  console.log(name, "terminal:", (await page.locator("main").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 300));
}
await b2.close();
