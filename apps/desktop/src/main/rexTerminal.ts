import { isAbsolute } from "node:path";
import type { TerminalAttachment, TerminalAttachParams } from "@effort/client-ts";
import { Client, WebSocket } from "undici";
import { TerminalDecoder, terminalLimit } from "./terminalDecoder.ts";
import type { NativeTerminal, TerminalPacket, TerminalTarget } from "@effort/ui/terminal";

type Reply = { resolve(value: any): void; reject(error: Error): void; timer: NodeJS.Timeout };
const protocol = "rex.data.terminal.v1";

export type RexTerminalAttachment = Pick<TerminalAttachment, "socketPath" | "session" | "block" | "rexHost" | "apiRevision">;

function exactTerminalAttachment(target: TerminalAttachParams, attachment: TerminalAttachment): RexTerminalAttachment {
  if (!attachment || attachment.host !== "local" || attachment.effort !== target.effort || attachment.block !== target.block ||
      typeof attachment.session !== "string" || !/^session:[\w-]{1,64}$/.test(attachment.session) ||
      target.session !== undefined && attachment.session !== target.session ||
      typeof attachment.rexHost !== "string" || !attachment.rexHost ||
      typeof attachment.socketPath !== "string" || !isAbsolute(attachment.socketPath) || attachment.socketPath.includes("\0") ||
      !Number.isSafeInteger(attachment.apiRevision) || attachment.apiRevision <= 0)
    throw Error("The owning host returned a mismatched native terminal attachment.");
  return attachment;
}

/** Prepare the stream only after the owner authorizes this view's exact selection. */
export async function prepareRexTerminal(
  { host, effort, block }: TerminalTarget, request: (params: TerminalAttachParams) => Promise<TerminalAttachment>,
): Promise<() => RexTerminal> {
  if (host !== "local") throw Error("Unsupported terminal target.");
  const authorize = async (session?: string) => {
    const selection = { host, effort, block, ...(session === undefined ? {} : { session }) } as const;
    return exactTerminalAttachment(selection, await request(selection));
  };
  const attachment = await authorize();
  return () => new RexTerminal(attachment, () => authorize(attachment.session));
}

// X10 mouse coordinates are offset single bytes. Beyond column 95 they can be invalid UTF-8.
export function legacyMouseEvent(data: Uint8Array) {
  const flags = data[3] - 32, x = data[4] - 33, y = data[5] - 33;
  if (data.length !== 6 || data[0] !== 27 || data[1] !== 91 || data[2] !== 77 ||
      flags < 0 || flags >= 64 || x < 0 || y < 0) throw Error("Rex could not send this binary mouse event.");
  const button = ["left", "middle", "right", "none"][flags & 3];
  const action = flags & 32 ? "motion" : button === "none" ? "release" : "press";
  const mods = [flags & 4 && "shift", flags & 8 && "alt", flags & 16 && "ctrl"].filter(Boolean).join("+");
  return { action, button, mods, x, y };
}

export class RexTerminal {
  private client: Client;
  private control: WebSocket;
  private data?: WebSocket;
  private decoder?: TerminalDecoder;
  private ended?: Error;
  private sequence = 0;
  private replies = new Map<string, Reply>();
  private packets: TerminalPacket[] = [];
  private buffered = 0;
  private reader?: { resolve(packet: TerminalPacket): void; reject(error: Error): void };
  private ready = false;
  private gridRevision = 0;
  private receivedPackets = 0;
  private permittedRevision?: number;
  private latestGrid?: Extract<TerminalPacket, { kind: "grid" }>;
  private deadline: NodeJS.Timeout;
  private attachment: RexTerminalAttachment;
  private authorizeRefresh?: () => Promise<RexTerminalAttachment>;
  private refreshing?: Promise<void>;
  get identity() { return { block: this.target.block_id, session: this.target.session_id }; }
  private target: { session_id: string; block_id: string };
  constructor(attachment: RexTerminalAttachment, authorizeRefresh?: () => Promise<RexTerminalAttachment>) {
    const { socketPath, session, block, apiRevision } = attachment;
    this.attachment = { ...attachment };
    this.authorizeRefresh = authorizeRefresh;
    this.target = { session_id: session, block_id: block };
    this.client = new Client("http://localhost", { socketPath });
    this.deadline = setTimeout(() => this.close("Timed out attaching to the Rex terminal."), 15000);
    this.control = this.socket("control", "rex.control.v1");
    this.control.onopen = () => this.control.send(JSON.stringify({ type: "hello", api_revision: apiRevision, api_min_revision: apiRevision,
      client: { kind: "cli", name: "Effort Terminal", version: "1", platform: process.platform } }));
    this.control.onmessage = e => {
      if (this.ended) return;
      try {
        const response = JSON.parse(String(e.data));
        if (response.type === "welcome") {
          void this.attach().catch(() => this.close("Rex could not attach to this terminal."));
        } else {
          const reply = this.replies.get(response.id);
          if (!reply) return;
          clearTimeout(reply.timer);
          this.replies.delete(response.id);
          if (response.type !== "response" || response.error) reply.reject(Error("Rex refused the terminal request."));
          else reply.resolve(response.payload);
        }
      } catch { this.close("Invalid Rex control response."); }
    };
  }
  private socket(path: string, subprotocol: string) {
    const ws = new WebSocket(`ws://localhost/api/${path}`, { protocols: [subprotocol], dispatcher: this.client });
    ws.binaryType = "arraybuffer";
    const current = () => path === "control" || this.data === ws;
    ws.onerror = () => { if (current()) this.close("Lost connection to Rex."); };
    ws.onclose = e => { if (current()) this.close(e.code === 4000 && /block closed/i.test(e.reason) ? "Block closed." : "Disconnected from Rex."); };
    return ws;
  }
  private rpc(method: string, payload: object): Promise<any> {
    if (this.ended || this.control.readyState !== WebSocket.OPEN) return Promise.reject(this.ended ?? Error("Disconnected from Rex."));
    if (this.replies.size >= 128) return Promise.reject(Error("Rex is busy. Try the input again."));
    const id = String(++this.sequence);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.close("Rex terminal request timed out."), 5000);
      this.replies.set(id, { resolve, reject, timer });
      this.control.send(JSON.stringify({ type: "request", id, method, payload }));
    });
  }
  private async attach() {
    await this.rpc("session.attach", { session_id: this.target.session_id });
    await this.connectData();
  }
  refresh() {
    if (!this.ready) return Promise.reject(this.ended ?? Error("Terminal is connecting."));
    return this.refreshing ??= this.refreshData().finally(() => { this.refreshing = undefined; });
  }
  private async refreshData() {
    if (this.authorizeRefresh) {
      try {
        const next = await this.authorizeRefresh();
        const original = this.attachment;
        if (next.socketPath !== original.socketPath || next.session !== original.session || next.block !== original.block ||
            next.rexHost !== original.rexHost || next.apiRevision !== original.apiRevision)
          throw Error("The Rex terminal attachment changed. Open the terminal again.");
      } catch (error) {
        this.close("The owning host could not confirm the Rex terminal attachment.");
        throw error;
      }
    }
    await this.connectData();
  }
  private async connectData() {
    const { ticket } = await this.rpc("data.connect", { ...this.target, data_ref_id: "terminal", subprotocol: protocol });
    if (this.ended) return;
    const previous = this.data;
    const ws = this.data = this.socket("data", protocol);
    previous?.close();
    this.decoder = undefined;
    ws.onopen = () => ws.send(Buffer.concat([Buffer.of(1), Buffer.from(ticket, "base64url")]));
    ws.onmessage = event => {
      if (this.ended || this.data !== ws) return;
      try {
        const bytes = Buffer.from(event.data as ArrayBuffer);
        if (!this.decoder) {
          if (bytes.length !== 32 || bytes[0] !== 129) throw Error("Rex rejected the terminal stream.");
          this.decoder = new TerminalDecoder(bytes.readBigUInt64LE(24));
        } else this.decoder.feed(bytes, packet => this.enqueue(packet));
      } catch (error) { this.close(error instanceof Error ? error.message : "Invalid terminal data."); }
    };
  }
  private enqueue(packet: TerminalPacket) {
    this.receivedPackets++;
    if (packet.kind === "grid") { this.latestGrid = packet; this.gridRevision++; }
    if (packet.kind === "snapshot") {
      if (this.ready) {
        this.gridRevision++;
        this.latestGrid = undefined;
        this.permittedRevision = undefined;
      }
      clearTimeout(this.deadline);
      this.ready = true;
    }
    if (this.reader) {
      this.reader.resolve(packet);
      this.reader = undefined;
    } else {
      this.buffered += "bytes" in packet ? packet.bytes.length : 16;
      if (this.buffered > terminalLimit || this.packets.length >= 4096) throw Error("Terminal output exceeded the display buffer.");
      this.packets.push(packet);
    }
  }
  async read(): Promise<TerminalPacket> {
    if (this.ended) throw this.ended;
    const packet = this.packets.shift();
    if (packet) { this.buffered -= "bytes" in packet ? packet.bytes.length : 16; return packet; }
    if (this.reader) throw Error("A terminal read is already pending.");
    return new Promise((resolve, reject) => { this.reader = { resolve, reject }; });
  }
  private call(method: string, args: object) {
    if (!this.ready || this.ended) throw this.ended ?? Error("Terminal is connecting.");
    return this.rpc(`com.superlogical.terminal.${method}`, { ...this.target, args });
  }
  async input(text: string | Uint8Array) {
    if (text instanceof Uint8Array) {
      const payload = legacyMouseEvent(text);
      if (!this.ready || this.ended) throw this.ended ?? Error("Terminal is connecting.");
      await this.rpc("block.event", { ...this.target, event: { type: "mouse", payload } });
      return;
    }
    if (typeof text !== "string" || Buffer.byteLength(text) > 1 << 20) throw Error("Invalid or oversized terminal input.");
    await this.call("write", { data: text });
  }
  async size(permit = true): ReturnType<NativeTerminal["size"]> {
    const revision = this.gridRevision;
    const current = await this.call("size", {});
    const latest = this.latestGrid;
    if (!latest && this.gridRevision !== revision) return this.size(permit);
    const size = latest && this.gridRevision !== revision
      ? { columns: latest.columns, rows: latest.rows, owned: latest.owned }
      : { columns: current.columns, rows: current.rows, owned: Boolean(current.owner) };
    this.permittedRevision = permit && !size.owned ? this.gridRevision : undefined;
    return { ...size, revision: this.gridRevision, through: this.receivedPackets };
  }
  async resize(columns: number, rows: number, revision: number) {
    if (![columns, rows].every(n => Number.isInteger(n) && n >= 1 && n <= 1000)) throw Error("Invalid terminal size.");
    // Renderer rechecked focus after size(). A newer signed grid invalidates its permission.
    if (!Number.isInteger(revision) || revision !== this.permittedRevision || revision !== this.gridRevision)
      return null;
    this.permittedRevision = undefined;
    await this.call("resize", { columns, rows });
    const size = await this.size(false);
    return { columns: size.columns, rows: size.rows, owner: size.owned, revision: size.revision, through: size.through };
  }
  close(reason = "Terminal view closed.") {
    if (this.ended) return;
    this.ended = Error(reason);
    clearTimeout(this.deadline);
    this.ready = false;
    this.reader?.reject(this.ended);
    this.reader = undefined;
    for (const reply of this.replies.values()) { clearTimeout(reply.timer); reply.reject(this.ended); }
    this.replies.clear();
    this.packets = [];
    this.decoder = undefined;
    this.data?.close();
    this.control?.close();
    void this.client.destroy();
  }
}
