import type { NativeTerminal } from "../../../../../../engine/node/src/shared/terminal";
import type { TerminalInputEvent } from "@gespenst/core";

export function terminalInput(focused: () => boolean, write: (data: string | Uint8Array, source: TerminalInputEvent["source"]) => Promise<void>, notice: (message: string) => void, hasFocus = focused) {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let reportedFocus = false;
  return async ({ source, data }: TerminalInputEvent) => {
    if (source === "reply") return;
    if (source === "focus") {
      // Ghostty emits CSI O during blur, after the element has already lost focus.
      const entering = data.length === 3 && data[2] === 0x49;
      if (entering ? !hasFocus() || reportedFocus : !reportedFocus) return;
      reportedFocus = entering;
    } else if (!focused()) return;
    let input: string | Uint8Array;
    try { input = decoder.decode(data); }
    catch {
      if (source !== "mouse") { notice("Rex could not send this binary terminal input."); return; }
      input = data;
    }
    try { await write(input, source); notice(""); }
    catch (e) { notice(e instanceof Error ? e.message : String(e)); }
  };
}

// Coalesce layout changes during a Rex size request, checking focus before every dispatch.
export function focusedFit(focused: () => boolean, resize: () => Promise<void>) {
  let fitting = false, dirty = false;
  return async () => {
    if (!focused()) return;
    dirty = true;
    if (fitting) return;
    fitting = true;
    try {
      while (dirty && focused()) {
        dirty = false;
        await resize();
      }
    } finally { fitting = false; }
  };
}

export async function resizeFocusedTerminal(
  api: Pick<NativeTerminal, "size" | "resize">, id: string, columns: number, rows: number,
  current: () => boolean, writing: () => void,
) {
  const size = await api.size(id);
  if (!current()) return;
  if (size.owned || (size.columns === columns && size.rows === rows)) return size;
  writing();
  return api.resize(id, columns, rows, size.revision);
}
