import { MachineError, type Call, type Compiled, type Machine, type Output } from "./machine";

export type CallRecord = Call & {
  /** Periods in which the call was active; backtracking can reopen a finished call. */
  spans: { from: number; to: number; end: "return" | "fail" | "open" }[];
  result?: string;
};

/** Upper bound for checkpoints; their distance doubles once there are more, which keeps memory in check. */
const CHECKPOINTS = 100;
export const MAX_STEPS = 50_000;

/** A complete recorded run. State `k` is the machine after `k` instructions; any state is rebuilt from a checkpoint. */
export class Session {
  readonly pcs: number[] = [];
  readonly depths: number[] = [];
  readonly calls = new Map<number, CallRecord>();
  readonly output: readonly Output[];
  readonly error?: string;
  /** Set if the program was still running when the step limit was reached. */
  readonly truncated: boolean;
  readonly result?: ReturnType<Compiled["result"]>;
  private checkpoints: Machine[] = [];
  private spacing = 100;
  private cursor: Machine | null = null;

  constructor(readonly program: Compiled, readonly limit = MAX_STEPS) {
    const m = program.start();
    let active: Call | null = null;
    let error: string | undefined;
    const log = () => {
      this.pcs.push(m.pc);
      this.depths.push(m.active?.depth ?? 0);
    };
    log();
    while (!m.halted && m.now < limit) {
      if (m.now % this.spacing === 0) {
        this.checkpoints.push(m.clone());
        if (this.checkpoints.length > CHECKPOINTS) {
          this.checkpoints = this.checkpoints.filter((_, i) => i % 2 === 0);
          this.spacing *= 2;
        }
      }
      try {
        m.step();
      } catch (e) {
        if (!(e instanceof MachineError)) throw e;
        error = e.message;
        break;
      }
      log();
      if (m.active !== active) {
        this.switchCall(active, m.active, m);
        active = m.active;
      }
    }
    for (let c = active; c; c = c.parent) this.calls.get(c.id)!.spans.at(-1)!.to = this.length;
    this.error = error;
    this.output = m.output;
    this.truncated = !error && !m.halted;
    if (m.halted) this.result = program.result(m);
  }

  /** Index of the last state. */
  get length(): number {
    return this.pcs.length - 1;
  }

  private switchCall(before: Call | null, after: Call | null, m: Machine): void {
    // walk both chains only down to their common caller: recursion can be thousands of calls deep
    const opened: Call[] = [];
    let old = before;
    let now = after;
    while (old !== now) {
      if (now && now.depth >= (old?.depth ?? 0)) {
        opened.push(now);
        now = now.parent;
      } else {
        this.close(old!, m);
        old = old!.parent;
      }
    }
    for (const c of opened.reverse()) {
      const span = { from: m.now, to: m.now, end: "open" as const };
      const known = this.calls.get(c.id);
      if (known) known.spans.push(span);
      else this.calls.set(c.id, { ...c, spans: [span] });
    }
  }

  private close(c: Call, m: Machine): void {
    const record = this.calls.get(c.id)!;
    const span = record.spans.at(-1)!;
    span.to = m.now;
    span.end = m.returned?.call === c.id ? "return" : "fail";
    if (span.end === "return") record.result = m.returned!.text;
  }

  at(step: number): Machine {
    const k = Math.max(0, Math.min(step, this.length));
    const base = this.checkpoints[Math.min(Math.floor(k / this.spacing), this.checkpoints.length - 1)]!;
    const from = this.cursor && this.cursor.now <= k && this.cursor.now >= base.now ? this.cursor : base;
    const m = from.clone();
    while (m.now < k) m.step();
    this.cursor = m;
    return m.clone();
  }

  line(step: number): number {
    return this.program.code[this.pcs[step]!]?.line ?? 0;
  }

  private find(from: number, ok: (k: number) => boolean): number {
    let k = from + 1;
    while (k < this.length && !ok(k)) k++;
    return Math.min(k, this.length);
  }
  /** Next instruction of this call, skipping calls it makes. */
  over(step: number): number {
    return this.find(step, (k) => this.depths[k]! <= this.depths[step]!);
  }
  out(step: number): number {
    return this.find(step, (k) => this.depths[k]! < this.depths[step]!);
  }
  /** Next instruction that belongs to another source line. */
  nextLine(step: number): number {
    return this.find(step, (k) => this.line(k) > 0 && (this.line(k) !== this.line(step) || this.depths[k] !== this.depths[step]));
  }
  previousLine(step: number): number {
    let k = step - 1;
    while (k > 0 && !(this.line(k) > 0 && (this.line(k) !== this.line(k - 1) || this.depths[k] !== this.depths[k - 1]))) k--;
    return Math.max(0, k);
  }
}
