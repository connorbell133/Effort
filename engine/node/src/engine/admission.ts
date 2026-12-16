import { EngineError } from "../shared/engineProtocol.ts";

/** A held place in an admission. Releasing it more than once has no further effect. */
export type Slot = { release(): void };

type Waiter = { admit: (slot: Slot) => void; fail: (error: Error) => void };

/**
 * The share of a command's deadline it may spend waiting for a slot. The rest is kept for running it, so a command
 * that waited never starts with too little time to finish, and its caller, whose own timeout is a little longer than
 * the deadline, never gives up on a command that is still going to run.
 */
export const WAIT_SHARE = 0.5;

/** How many commands may wait behind each running one before new ones are refused. */
export const WAITING_PER_SLOT = 16;

/**
 * Limits how many commands of one kind run at once. A command that finds every slot taken waits its turn, first come
 * first served, until a slot frees, its wait budget ends or its caller cancels it. Only then, or when the waiting line
 * is itself full, is it refused, with the `busy` code: it never started, so it can be sent again.
 */
export class Admission {
  private held = 0;
  private readonly waiting: Waiter[] = [];
  private closed: (() => Error) | undefined;
  /** What the slots are for, in the busy message: "running commands", "checking bursts". */
  private readonly work: string;
  readonly capacity: number;
  private readonly maxWaiting: number;
  /** Called when a slot frees and nobody was waiting for it. */
  private readonly onFree?: () => void;

  constructor(work: string, capacity: number, maxWaiting = capacity * WAITING_PER_SLOT, onFree?: () => void) {
    this.work = work;
    this.capacity = capacity;
    this.maxWaiting = maxWaiting;
    this.onFree = onFree;
  }

  /** Slots a caller that does not wait may take now. None while others wait, so nobody passes the line. */
  get free(): number {
    return this.closed || this.waiting.length ? 0 : this.capacity - this.held;
  }

  get queued(): number {
    return this.waiting.length;
  }

  /** Takes a slot only if one is free now. */
  tryAcquire(): Slot | undefined {
    if (this.free < 1) return undefined;
    this.held++;
    return this.slot();
  }

  /**
   * Takes a slot, waiting in line for one until `waitUntil`. Fails with `busy` when the wait ends or the line is full,
   * and with the signal's reason when the caller cancels first.
   */
  acquire({ waitUntil, signal }: { waitUntil: number; signal?: AbortSignal }): Promise<Slot> {
    if (this.closed) return Promise.reject(this.closed());
    if (signal?.aborted) return Promise.reject(cancelled());
    const now = this.tryAcquire();
    if (now) return Promise.resolve(now);
    if (this.waiting.length >= this.maxWaiting)
      return Promise.reject(busy(`The engine is busy ${this.work}: ${this.waiting.length} commands are already waiting. Try again shortly.`));
    return new Promise<Slot>((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", aborted);
        const at = this.waiting.indexOf(waiter);
        if (at !== -1) this.waiting.splice(at, 1);
      };
      const waiter: Waiter = {
        admit: slot => { done(); resolve(slot); },
        fail: error => { done(); reject(error); },
      };
      const timer = setTimeout(() => waiter.fail(busy(
        `The engine is busy ${this.work}: no slot freed while this command waited. It did not start. Try again.`,
      )), Math.max(0, waitUntil - Date.now()));
      timer.unref();
      const aborted = () => waiter.fail(cancelled());
      signal?.addEventListener("abort", aborted, { once: true });
      this.waiting.push(waiter);
    });
  }

  /** Refuses new commands and fails every waiting one. Slots already held stay held until released. */
  close(error: () => Error) {
    this.closed = error;
    for (const waiter of [...this.waiting]) waiter.fail(error());
  }

  private slot(): Slot {
    let held = true;
    return {
      release: () => {
        if (!held) return;
        held = false;
        // The slot passes straight to the oldest waiter, so a newcomer cannot take it first.
        const next = this.waiting[0];
        if (next) next.admit(this.slot());
        else {
          this.held--;
          this.onFree?.();
        }
      },
    };
  }
}

/** The command never started because every slot for it was taken. Sending it again is safe. */
export function busy(message: string) {
  return new EngineError("busy", message);
}

function cancelled() {
  return new EngineError("operation_failed", "The command was cancelled before it started.");
}
