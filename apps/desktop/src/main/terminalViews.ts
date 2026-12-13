import type { TerminalTarget } from "../../../../engine/node/src/shared/terminal.ts";
import type { RexTerminal } from "./rexTerminal.ts";

export class TerminalViews {
  private views = new Map<number, { id: string; stream?: RexTerminal }>();
  async open(owner: number, id: string, target: TerminalTarget, connect: (target: TerminalTarget) => Promise<() => RexTerminal>) {
    if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id) || target?.host !== "local" ||
      !/^block:[a-f0-9-]{36}$/.test(target.block)) throw Error("Unsupported terminal target.");
    this.release(owner);
    const view: { id: string; stream?: RexTerminal } = { id };
    this.views.set(owner, view);
    try {
      const start = await connect(target);
      if (this.views.get(owner) !== view) throw Error("Terminal view closed.");
      view.stream = start();
      return view.stream.identity;
    } catch (error) {
      if (this.views.get(owner) === view) this.release(owner);
      throw error;
    }
  }
  get(owner: number, id: string) {
    const view = this.views.get(owner);
    if (!view?.stream || view.id !== id) throw Error("Terminal view closed.");
    return view.stream;
  }
  release(owner: number, id?: string) {
    const view = this.views.get(owner);
    if (!view || (id !== undefined && view.id !== id)) return;
    this.views.delete(owner);
    view.stream?.close();
  }
}
