import { useSyncExternalStore } from "react";

import type { Bridge } from "../shared/effort";
import { bridgeMethods, type BridgeMethod } from "../shared/bridgeMethods.ts";

declare global {
  interface Window {
    rexEffort?: Bridge;
  }
}

/** The connected bridge does not offer this method, such as a browser on a gateway without the desktop app. */
export class UnsupportedBridgeMethod extends Error {
  readonly method: string;
  constructor(method: string) {
    super(`This client can't use ${method}: the host's bridge does not offer it.`);
    this.method = method;
    this.name = "UnsupportedBridgeMethod";
  }
}

export const isUnsupportedBridgeMethod = (error: unknown): error is UnsupportedBridgeMethod =>
  error instanceof UnsupportedBridgeMethod;

/**
 * What the connected client declares it can do: the desktop preload names every method, a browser's /bridge lists only
 * the ones its gateway routes (packages/gateway browserRoutes). null until the client is known. The late bridge below
 * defines every method, so `api.x` existing says nothing about whether the client can do it.
 */
let offered: ReadonlySet<string> | null = null;
const known = new Set<() => void>();

function declare(bridge: Bridge) {
  offered = new Set(Object.keys(bridge).filter(name => typeof (bridge as unknown as Record<string, unknown>)[name] === "function"));
  known.forEach(cb => cb());
}

/** Whether this client can call the method. false while the client is not known yet, so nothing is offered early. */
export const supports = (method: BridgeMethod): boolean => offered?.has(method) ?? false;

const onKnown = (cb: () => void) => {
  known.add(cb);
  return () => { known.delete(cb); };
};

/** supports(), rendering again once the client is known. */
export const useSupports = (method: BridgeMethod): boolean => useSyncExternalStore(onKnown, () => supports(method));

/** Calls made while HTTP discovery is in flight wait for the selected backend. */
function lateBridge(ready: Promise<Bridge>): Bridge {
  const methods = bridgeMethods(async (name, ...args) => {
    const fn = (await ready)[name] as ((...a: unknown[]) => Promise<unknown>) | undefined;
    if (!fn) throw new UnsupportedBridgeMethod(name);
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
export let api: Bridge;
export let rendererVersion = "unknown";

export function configureBridge(source: Bridge | Promise<Bridge | null>, version: string) {
  rendererVersion = version;
  offered = null;
  if (!(source instanceof Promise)) {
    api = source;
    declare(source);
    return;
  }
  api = lateBridge(source.then(async bridge => {
    if (bridge) return bridge;
    const { fixtureBridge } = await import("../shared/fixtureBridge");
    sampleData = true;
    document.title = `Sample data · ${document.title}`;
    return fixtureBridge;
  }).then(bridge => {
    declare(bridge);
    return bridge;
  }));
}
