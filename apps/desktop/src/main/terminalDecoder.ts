import type { TerminalPacket } from "../../../../engine/node/src/shared/terminal.ts";

export const terminalLimit = 16 << 20;

// Revision 31 begins with a v1 snapshot: magic, version, then tag/length/checksum records.
export class TerminalDecoder {
  private snapshot: Buffer | null = Buffer.alloc(4096);
  private used = 0;
  private record = 10;
  private prefix: Buffer;
  private tail = Buffer.alloc(0);
  constructor(nonce: bigint) { this.prefix = Buffer.from(`\x1b_rex1;${nonce};`); }
  feed(chunk: Buffer, emit: (packet: TerminalPacket) => void) {
    if (this.snapshot) {
      const size = this.used + chunk.length;
      if (size > terminalLimit) throw Error("Terminal snapshot exceeds the size limit.");
      if (size > this.snapshot.length) {
        const next = Buffer.alloc(Math.min(terminalLimit, Math.max(size, this.snapshot.length * 2)));
        this.snapshot.copy(next, 0, 0, this.used);
        this.snapshot = next;
      }
      chunk.copy(this.snapshot, this.used);
      this.used = size;
      if (size < 10) return;
      if (this.snapshot.toString("ascii", 0, 8) !== "GHOSTSNP" || this.snapshot.readUInt16LE(8) !== 1)
        throw Error("Unsupported Rex terminal snapshot.");
      for (;;) {
        if (this.record + 10 > size) return;
        const tag = this.snapshot.readUInt16LE(this.record);
        const end = this.record + 10 + this.snapshot.readUInt32LE(this.record + 2);
        if (end > terminalLimit) throw Error("Invalid Rex snapshot record.");
        if (end > size) return;
        this.record = end;
        if (tag !== 6) continue;
        emit({ kind: "snapshot", bytes: this.snapshot.subarray(0, end) });
        chunk = this.snapshot.subarray(end, size);
        this.snapshot = null;
        break;
      }
    }
    const bytes = this.tail.length ? Buffer.concat([this.tail, chunk]) : chunk;
    this.tail = Buffer.alloc(0);
    let at = 0;
    while (at < bytes.length) {
      const start = bytes.indexOf(this.prefix, at);
      if (start < 0) {
        let end = bytes.length;
        const esc = bytes.lastIndexOf(27);
        if (esc >= at && this.prefix.subarray(0, end - esc).equals(bytes.subarray(esc))) end = esc;
        if (end > at) emit({ kind: "output", bytes: bytes.subarray(at, end) });
        this.tail = Buffer.from(bytes.subarray(end));
        return;
      }
      if (start > at) emit({ kind: "output", bytes: bytes.subarray(at, start) });
      const end = bytes.indexOf("\x1b\\", start + this.prefix.length);
      if (end < 0) {
        if (bytes.length - start > 65536) throw Error("Invalid Rex control frame.");
        this.tail = Buffer.from(bytes.subarray(start));
        return;
      }
      const msg = JSON.parse(bytes.toString("utf8", start + this.prefix.length, end));
      if (msg.type === "resize" && Number.isSafeInteger(msg.cols) && Number.isSafeInteger(msg.rows) && msg.cols > 0 && msg.rows > 0)
        emit({ kind: "grid", columns: msg.cols, rows: msg.rows, owned: Boolean(msg.owner) });
      at = end + 2;
    }
  }
}
