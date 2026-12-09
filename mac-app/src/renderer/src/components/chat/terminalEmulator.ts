import wasmUrl from "@gespenst/core/ghostty-vt.wasm?url&inline";
import callbacksUrl from "@gespenst/core/ghostty-callbacks.wasm?url&inline";
export { createTerminal } from "@gespenst/core";

// Electron 45 decodes directly into typed arrays without a per-byte JS callback.
function decode(url: string) {
  return (Uint8Array as Uint8ArrayConstructor & { fromBase64(input: string): Uint8Array<ArrayBuffer> })
    .fromBase64(url.slice(url.indexOf(",") + 1));
}
export const wasm = decode(wasmUrl);
export const callbacksWasm = decode(callbacksUrl);
