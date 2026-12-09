export type TerminalPacket =
  | { kind: "snapshot" | "output"; bytes: Uint8Array }
  | { kind: "grid"; columns: number; rows: number; owned: boolean };

export interface TerminalTarget { effort: string; block: string; host: string }
export interface NativeTerminal {
  open(id: string, target: TerminalTarget): Promise<{ block: string; session: string }>;
  refresh(id: string): Promise<void>;
  read(id: string): Promise<TerminalPacket>;
  input(id: string, data: string | Uint8Array, measure?: boolean): Promise<void | { rexWriteMs: number }>;
  size(id: string): Promise<{ columns: number; rows: number; owned: boolean; revision: number; through: number }>;
  resize(id: string, columns: number, rows: number, revision: number): Promise<{ columns: number; rows: number; owned: boolean; revision?: number; through?: number } | null>;
  close(id: string): Promise<void>;
}
