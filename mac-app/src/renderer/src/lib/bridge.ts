import type { Bridge } from "../../../../../engine/node/src/shared/effort";
import { bridgeMethods } from "../../../../../engine/node/src/shared/bridgeMethods";
import { httpBridge } from "./httpBridge";

declare global {
  interface Window {
    rexEffort?: Bridge;
  }
}

/** Calls made while HTTP discovery is in flight wait for the selected backend. */
function lateBridge(ready: Promise<Bridge>): Bridge {
  const methods = bridgeMethods(async (name, ...args) => {
    const fn = (await ready)[name] as ((...a: unknown[]) => Promise<unknown>) | undefined;
    if (!fn) throw new Error(`${name}: not in this bridge`);
    return fn(...args);
  });
  const subscribe = <T>(attach: (b: Bridge, cb: (value: T) => void) => (() => void) | undefined, cb: (value: T) => void) => {
    let off: (() => void) | undefined;
    let active = true;
    void ready.then(b => { if (active) off = attach(b, cb); });
    return () => {
      active = false;
      off?.();
    };
  };
  return {
    ...methods,
    onChange: cb => subscribe((b, cb) => b.onChange(cb), cb),
    onPatch: cb => subscribe((b, cb) => b.onPatch?.(cb), cb),
  };
}

/** The renderer shows sample data, not Rex: say so on screen, so a fixture effort is never taken for a real one. */
export let sampleData = false;
export const api: Bridge = window.rexEffort ?? lateBridge(httpBridge().then(async bridge => {
  if (bridge) return bridge;
  const { fixtureBridge } = await import("../../../../../engine/node/src/shared/fixtureBridge");
  sampleData = true;
  document.title = `Sample data · ${document.title}`;
  return fixtureBridge;
}));
