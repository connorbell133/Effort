import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
// Integration regression against an isolated packaged renderer and an in-memory echo target.
const root = resolve(dirname(fileURLToPath(import.meta.url)), ".."),
  out = process.env.RENDERER_DIR || root + "/out/renderer";
const require = createRequire(root + "/package.json");
const { chromium } = require("playwright-core");
const { fixtureBridge } = await import(root + "/src/shared/fixtureBridge.ts");
const home = await fixtureBridge.board("Demo"),
  [summary] = await fixtureBridge.portfolio();
const block = "block:00000000-0000-4000-8000-000000000047",
  effort = "Loader-fixture",
  session = "session:loader-fixture";
const row = {
  ...summary,
  name: effort,
  session: effort,
  host: "local",
  projectName: "Loader Fixture",
  projectKey: "loader-test",
  orchestrator: home.orchestrator,
};
const board = {
  ...home,
  ...row,
  blocks: [
    home.blocks[0],
    {
      ...home.blocks[0],
      id: block,
      name: "read-all-refresh",
      role: "agent",
      profile: "ui",
      host: "local",
    },
  ],
};
board.blocks.push({
  ...board.blocks[1],
  id: block.replace(/47$/, "48"),
  name: "Second fixture",
});
const dist = resolve(root, "node_modules/@gespenst/core/dist");
const { createCoreRuntime } = await import(dist + "/core.js");
const runtime = await createCoreRuntime({
  wasm: readFileSync(dist + "/ghostty-vt.wasm"),
  callbacksWasm: readFileSync(dist + "/ghostty-callbacks.wasm"),
});
function markedSnapshot(columns, rows) {
  const tty = runtime.createTerminal();
  try {
    tty.resize(columns, rows);
    for (const [r, c] of [
      [1, 1],
      [1, columns],
      [rows, 1],
      [rows, columns],
    ])
      tty.write(`\x1b[${r};${c}H\x1b[48;2;221;32;101m#\x1b[0m`);
    tty.write("\x1b[2;1H\x1b[?1004h");
    return Array.from(tty.snapshot());
  } finally {
    tty.dispose();
  }
}
const snap = markedSnapshot(91, 27);
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH,
  args: ["--disable-background-networking"],
});
try {
  for (const panelName of ["Inbox", "closed", "Session"]) {
    const inbox = panelName !== "closed";
    const context = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      serviceWorkers: "block",
    });
    const page = await context.newPage();
    const fake = "https://terminal-fixture.invalid";
    await context.route("**/*", async (route) => {
      const u = new URL(route.request().url());
      if (u.origin !== fake) throw Error("Unexpected origin " + u.origin);
      const path = resolve(out, "." + u.pathname);
      if (!path.startsWith(out + "/") || !existsSync(path))
        return route.fulfill({ status: 404, body: "" });
      await route.fulfill({ path });
    });
    await page.exposeFunction("markedSnapshot", markedSnapshot);
    await page.exposeFunction("fixtureCall", async (name, args) => {
      if (name === "board") return board;
      if (name === "portfolio") return [row];
      if (name === "transcriptSlice")
        return {
          log: "test",
          rev: 1,
          start: 0,
          total: 1,
          changed: [],
          messages: [
            { id: "sample", role: "assistant", text: "Fixture conversation" },
          ],
        };
      if (typeof fixtureBridge[name] !== "function")
        throw Error("Unexpected fixture method " + name);
      return fixtureBridge[name](...args);
    });
    await page.addInitScript(
      ({ methods, block, session, snap }) => {
        if (window !== top) return;
        window.rexEffort = Object.fromEntries(
          methods.map((k) => [k, (...args) => window.fixtureCall(k, args)]),
        );
        window.rexEffort.onChange = () => () => {};
        const views = new Map();
        window.audit = {};
        function assertMasked() {
          const pane = document.querySelector("[data-terminal-block]");
          if (pane.querySelector("iframe").hasAttribute("data-painted"))
            throw Error("revealed before fresh snapshot");
        }
        function push(v, p) {
          v.through++;
          if (v.read) {
            const r = v.read;
            v.read = null;
            r.resolve(p);
          } else v.queue.push(p);
        }
        window.desktopBridge = {
          platform: "darwin",
          setBadgeCount: async () => {},
          terminal: {
            open: async (id, t) => {
              if (t.block !== block) throw Error("wrong block");
              const v = {
                queue: [{ kind: "snapshot", bytes: Uint8Array.from(snap) }],
                c: 91,
                r: 27,
                writes: 0,
                revision: 0,
                through: 1,
              };
              views.set(id, v);
              window.current = id;
              if (window.hold) await new Promise((r) => (window.release = r));
              return { block, session };
            },
            read: async (id) => {
              const v = views.get(id);
              if (!v) throw Error("closed");
              return (
                v.queue.shift() ??
                new Promise((resolve, reject) => (v.read = { resolve, reject }))
              );
            },
            size: async (id) => {
              const v = views.get(id);
              return {
                columns: v.c,
                rows: v.r,
                owned: window.owned,
                revision: v.revision,
                through: v.through,
              };
            },
            refresh: async (id) => {
              const v = views.get(id);
              assertMasked();
              const bytes = await window.markedSnapshot(v.c, v.r);
              assertMasked();
              v.revision++;
              push(v, { kind: "snapshot", bytes: Uint8Array.from(bytes) });
            },
            resize: async (id, c, r) => {
              if (window.owned) throw Error("stole ownership");
              const v = views.get(id);
              v.c = c;
              v.r = r;
              v.revision++;
              push(v, { kind: "grid", columns: c, rows: r, owned: false });
              if (window.noise)
                push(v, { kind: "output", bytes: Uint8Array.of(7) });
              return {
                columns: c,
                rows: r,
                owned: false,
                revision: v.revision,
                through: v.through,
              };
            },
            input: async (id, data) => {
              if (id !== window.current || !views.has(id))
                throw Error("wrong attachment");
              if (data === "\x1b[I" || data === "\x1b[O") {
                const name = data.endsWith("I") ? "focusIn" : "focusOut";
                window.audit[name] = (window.audit[name] ?? 0) + 1;
                return;
              }
              if (data !== "q") throw Error("unexpected fixture input");
              const v = views.get(id);
              window.audit.writes = ++v.writes;
              window.audit.received = performance.now();
              window.audit.target = block;
              push(v, {
                kind: "output",
                bytes: new TextEncoder().encode(
                  "\x1b[2;1H\x1b[48;2;17;209;98mq-ECHO-ONCE\x1b[0m",
                ),
              });
            },
            close: async (id) => {
              const v = views.get(id);
              views.delete(id);
              v?.read?.reject(Error("Disconnected"));
            },
          },
        };
        window.drop = () => window.desktopBridge.terminal.close(window.current);
        document.addEventListener(
          "click",
          (e) => {
            if (e.target.closest("[data-terminal-toggle]")) {
              window.audit = { click: performance.now() };
            }
          },
          true,
        );
      },
      { methods: Object.keys(fixtureBridge), block, session, snap },
    );
    await page.goto(
      fake + "/index.html#/local/" + effort + "/" + encodeURIComponent(block),
    );
    const toggle = page.locator("[data-terminal-toggle]"),
      chat = page
        .locator('[aria-label="Conversation view"]')
        .getByRole("button", { name: "Chat", exact: true });
    await toggle.waitFor();
    const panel = page.getByRole("button", {
      name: "Toggle right panel",
      exact: true,
    });
    if (((await panel.getAttribute("aria-pressed")) === "true") !== inbox)
      await panel.click();
    if (inbox) {
      const tab = page
        .locator("[data-right-panel-tab-list]")
        .getByRole("tab", { name: new RegExp(panelName) });
      await tab.evaluate((el) => el.click());
      assert.equal(await tab.getAttribute("aria-selected"), "true");
      await page
        .locator("[data-right-panel-surface-content]")
        .waitFor({ state: "visible" });
      if (panelName === "Session")
        await page
          .locator("[data-session-surface]")
          .waitFor({ state: "visible" });
    }
    await page.evaluate(
      (noise) => (window.noise = noise),
      panelName === "Session",
    );
    for (const phase of ["cold", "warm"]) {
      await page.evaluate((owned) => (window.owned = owned), phase === "warm");
      const firstFrame = page.evaluate(async () => {
        for (let i = 0; i < 360; i++) {
          await new Promise(requestAnimationFrame);
          const v = document.querySelector("[data-terminal-block]"),
            f = v?.querySelector("iframe");
          if (
            v?.getAttribute("aria-busy") === "false" &&
            !v.inert &&
            getComputedStyle(f).opacity === "1"
          ) {
            const a = window.audit;
            a.reveal = performance.now();
            const log = f.contentDocument.querySelector("[role=log]");
            const observer = new MutationObserver(() => {
              if (log.textContent.includes("ECHO-ONCE")) {
                a.echo = performance.now();
                observer.disconnect();
              }
            });
            observer.observe(log, {
              subtree: true,
              childList: true,
              characterData: true,
            });
            for (const d of [document, f.contentDocument])
              d.addEventListener("keydown", () => (a.key = performance.now()), {
                once: true,
                capture: true,
              });
            const bounds = f.getBoundingClientRect(),
              view = v.getBoundingClientRect();
            return {
              grid: v.dataset.grid,
              requested: v.dataset.requestedGrid ?? null,
              scale: f.style.transform,
              area: [view.width, view.height, bounds.width, bounds.height],
              focus:
                document.activeElement === f &&
                f.contentDocument.activeElement?.tagName === "TEXTAREA",
              top: document.activeElement.tagName,
              child: f.contentDocument.activeElement.tagName,
            };
          }
        }
        throw Error("frame timed out");
      });
      await toggle.click();
      const state = await firstFrame;
      await page.keyboard.press("KeyQ");
      if (state.focus)
        await page.waitForFunction(() =>
          document
            .querySelector('iframe[title$=" terminal"]')
            .contentDocument.querySelector("[role=log]")
            .textContent.includes("ECHO-ONCE"),
        );
      if (state.focus) {
        const frame = page.locator("[data-terminal-block] iframe");
        const screenshot = await frame.screenshot({
          path:
            process.env.PROOF_DIR &&
            resolve(process.env.PROOF_DIR, panelName + "-" + phase + ".png"),
        });
        const cells = await page.evaluate(
          async ({ png, grid }) => {
            const image = new Image();
            image.src = "data:image/png;base64," + png;
            await image.decode();
            const copy = document.createElement("canvas");
            copy.width = image.width;
            copy.height = image.height;
            const ctx = copy.getContext("2d");
            ctx.drawImage(image, 0, 0);
            const [columns, rows] = grid.split("x").map(Number),
              cw = image.width / columns,
              ch = image.height / rows;
            function contains(col, row, r, g, b) {
              const rgba = ctx.getImageData(
                Math.ceil(col * cw),
                Math.ceil(row * ch),
                Math.floor(cw) - 1,
                Math.floor(ch) - 1,
              ).data;
              for (let i = 0; i < rgba.length; i += 4)
                if (
                  Math.abs(rgba[i] - r) +
                    Math.abs(rgba[i + 1] - g) +
                    Math.abs(rgba[i + 2] - b) <
                  12
                )
                  return true;
              return false;
            }
            return [
              [0, 0],
              [columns - 1, 0],
              [0, rows - 1],
              [columns - 1, rows - 1],
            ]
              .map(([c, r]) => contains(c, r, 221, 32, 101))
              .concat(contains(0, 1, 17, 209, 98));
          },
          { png: screenshot.toString("base64"), grid: state.grid },
        );
        assert.deepEqual(
          cells,
          [true, true, true, true, true],
          "four corner markers and the echoed cell must be visible in the screenshot",
        );
      }
      const result = await page.evaluate(() => {
        const v = document.querySelector("[data-terminal-block]");
        return { ...window.audit, timing: JSON.parse(v.dataset.timing) };
      });
      console.log(JSON.stringify({ phase, panelName, ...state, ...result }));
      assert(
        state.focus,
        "first unblurred frame must accept the first printable key without another click",
      );
      assert.equal(result.focusIn, 1);
      assert.equal(result.writes, 1);
      assert.equal(result.target, block);
      const [w, h, fw, fh] = state.area;
      assert(
        fw <= w + 1 &&
          fh <= h + 1 &&
          (Math.abs(fw - w) < 1 || Math.abs(fh - h) < 1),
      );
      if (phase === "warm") {
        assert.equal(state.requested, null);
        assert.equal(state.grid, "91x27");
      } else assert.equal(state.requested, state.grid);
      if (state.focus) {
        const attachment = await page.evaluate(() => window.current);
        await page.keyboard.press("Shift+Tab");
        assert(await toggle.evaluate((el) => document.activeElement === el));
        await toggle.click();
        assert(
          await page.evaluate(
            (id) =>
              window.current === id &&
              document.activeElement.tagName === "IFRAME",
            attachment,
          ),
        );
      }
      await chat.click();
    }
    await page.evaluate(() => {
      window.hold = true;
    });
    await toggle.click();
    await page.waitForFunction(() => !!window.release);
    await page.keyboard.press("KeyQ");
    assert.equal(await page.evaluate(() => window.audit.writes || 0), 0);
    await chat.click();
    await page.evaluate(() => {
      window.hold = false;
      window.release();
      window.release = null;
    });
    await toggle.click();
    await page.waitForFunction(
      () =>
        document
          .querySelector("[data-terminal-block]")
          ?.getAttribute("aria-busy") === "false",
    );
    await page.evaluate(() => window.drop());
    await page.getByRole("button", { name: "Reconnect" }).waitFor();
    await page.keyboard.press("a");
    assert.equal(await page.evaluate(() => window.audit.writes || 0), 0);
    await page.getByRole("button", { name: "Reconnect" }).click();
    await page.waitForFunction(
      () =>
        document.activeElement.tagName === "IFRAME" &&
        document
          .querySelector("[data-terminal-block]")
          ?.getAttribute("aria-busy") === "false",
    );
    await chat.click();
    await page.evaluate(() => (window.hold = true));
    await toggle.click();
    await page.waitForFunction(() => !!window.release);
    await panel.focus();
    await page.evaluate(() => {
      window.hold = false;
      window.release();
      window.release = null;
    });
    await page.waitForFunction(
      () =>
        document
          .querySelector("[data-terminal-block]")
          ?.getAttribute("aria-busy") === "false",
    );
    assert(await panel.evaluate((el) => document.activeElement === el));
    // Returning to a remembered terminal is a passive mount, even for the last explicitly opened block.
    await page.evaluate((id) => {
      location.hash = location.hash.replace(
        encodeURIComponent(id),
        encodeURIComponent(id.replace(/47$/, "48")),
      );
    }, block);
    await page.waitForFunction(
      () => !document.querySelector("[data-terminal-block]"),
    );
    await page.goBack();
    await page.waitForFunction(
      () =>
        document
          .querySelector("[data-terminal-block]")
          ?.getAttribute("aria-busy") === "false",
    );
    assert(
      await page.evaluate(
        () =>
          document.activeElement.tagName !== "IFRAME" &&
          !document.querySelector("[data-terminal-block]").dataset
            .requestedGrid,
      ),
    );
    await context.close();
  }
} finally {
  runtime.dispose();
  await browser.close();
}
