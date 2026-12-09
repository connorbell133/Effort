export type TerminalPacket =
  | { kind: "snapshot" | "output"; bytes: Uint8Array }
  | { kind: "grid"; columns: number; rows: number };

export interface TerminalTarget { effort: string; block: string; host: string }
export interface NativeTerminal {
  open(id: string, target: TerminalTarget): Promise<void>;
  read(id: string): Promise<TerminalPacket>;
  input(id: string, data: string | Uint8Array): Promise<void>;
  resize(id: string, columns: number, rows: number): Promise<{ columns: number; rows: number }>;
  close(id: string): Promise<void>;
}
