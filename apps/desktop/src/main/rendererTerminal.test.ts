import assert from "node:assert/strict";
import { test } from "node:test";
import type { GespenstTerminal } from "@gespenst/core";
import { observeTerminalLayout } from "@effort/ui/terminal-layout";
import { resizeFocusedTerminal } from "@effort/ui/terminal-interaction";
import { RexTerminal } from "./rexTerminal.ts";

test("a stale resize retries a fresh permission only while focused and unowned", async t => {

  for (const outcome of ["fit", "clamp", "blur", "owner"]) {
    await t.test(outcome, async t => {
      const input = {}, inner = Object.assign(new EventTarget(), { activeElement: input });
      const frame = { contentDocument: inner, style: {} };
      const doc = Object.assign(new EventTarget(), { activeElement: frame as unknown, hasFocus: () => true });
      let nextFrame: FrameRequestCallback | undefined;
      for (const [name, value] of Object.entries({
        window: Object.assign(new EventTarget(), { devicePixelRatio: 1, matchMedia: () => new EventTarget() }),
        document: doc, ResizeObserver: class { observe() {} disconnect() {} },
        requestAnimationFrame: (cb: FrameRequestCallback) => { nextFrame = cb; return 1; },
        cancelAnimationFrame: () => { nextFrame = undefined; },
      })) {
        const original = Object.getOwnPropertyDescriptor(globalThis, name);
        Object.defineProperty(globalThis, name, { value, configurable: true });
        t.after(() => original ? Object.defineProperty(globalThis, name, original) : Reflect.deleteProperty(globalThis, name));
      }
      let columns = 120, owned = false, first = true;
      const writes: number[][] = [], calls: string[] = [];
      const viewport = { dataset: {} as Record<string,string>, getBoundingClientRect: () => ({ width: 800, height: 400 }) };
      const term = { geometry: { cellWidthPx: 10, cellHeightPx: 16 }, element: { contains: () => true }, resize() {} };
      let layout: ReturnType<typeof observeTerminalLayout>;
      function streamGrid(next: number) {
        columns = next;
        transport.enqueue({ kind: "grid", columns, rows: 25, owned });
        layout.grid(columns, 25, owned);
      }
      const transport = Object.assign(Object.create(RexTerminal.prototype), {
        gridRevision: 0, receivedPackets: 1, packets: [], buffered: 0,
        async call(method: string, args: { columns?: number; rows?: number }) {
          calls.push(method);
          if (method === "resize") {
            assert.equal(doc.activeElement, frame);
            assert.equal(owned, false);
            writes.push([args.columns!, args.rows!]);
            streamGrid(outcome === "clamp" ? 79 : args.columns!);
          }
          return { columns, rows: 25, owner: owned };
        },
      });
      const api = {
        size: () => transport.size(),
        async resize(_id: string, c: number, r: number, revision: number) {
          if (first) {
            first = false;
            assert.equal(revision, 0);
            owned = outcome === "owner";
            streamGrid(100);
            if (outcome === "blur") doc.activeElement = null;
          }
          const actual = await transport.resize(c, r, revision);
          return actual && { columns: actual.columns, rows: actual.rows, owned: Boolean(actual.owner) };
        },
      };
      layout = observeTerminalLayout(viewport as unknown as HTMLElement, frame as unknown as HTMLIFrameElement,
        term as unknown as GespenstTerminal, { columns, rows: 25 },
        (c, r, current) => resizeFocusedTerminal(api, "fixture", c, r, current, () => {}), error => assert.fail(String(error)));
      for (let i = 0; i < 5; i++) {
        await new Promise(resolve => setImmediate(resolve));
        const tick = nextFrame; nextFrame = undefined; tick?.(0);
        window.dispatchEvent(new Event("resize"));
      }
      const shouldFit = outcome === "fit" || outcome === "clamp";
      assert.deepEqual(writes, shouldFit ? [[80, 25]] : []);
      assert.deepEqual(calls, shouldFit ? ["size", "size", "resize", "size"] : ["size"]);
      assert.equal(viewport.dataset.ackCount, shouldFit ? "1" : undefined);
      assert.equal(viewport.dataset.grid, (shouldFit ? outcome === "fit" ? 80 : 79 : 100) + "x25");
      layout.close();
    });
  }
});
