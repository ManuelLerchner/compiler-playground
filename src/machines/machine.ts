import type { TreeNode } from "../c/parser";

/** Jump target; `at` is filled in once the code after it is emitted. */
export class Label {
  at = -1;
  constructor(readonly name: string) {}
}

export type Instr = {
  op: string;
  args: (number | string | Label)[];
  line: number;
  /** What the value left on top of the stack stands for, in terms of the source. */
  what?: string;
  /** Names of the cells an allocation creates. */
  cells?: string[];
  /** Local variables visible here, with their machine-specific position. */
  scope?: ReadonlyMap<string, number>;
};

export class Assembler {
  readonly code: Instr[] = [];
  readonly labels: Label[] = [];
  line = 0;
  scope: ReadonlyMap<string, number> | undefined;

  emit(op: string, args: Instr["args"] = [], what?: string): Instr {
    const i: Instr = { op, args, line: this.line, what, scope: this.scope };
    this.code.push(i);
    return i;
  }
  place(l: Label): void {
    l.at = this.code.length;
    this.labels.push(l);
  }
  /** Runs `f` with the current source line set to `line`. */
  at<T>(line: number, f: () => T): T {
    const saved = this.line;
    this.line = line;
    try {
      return f();
    } finally {
      this.line = saved;
    }
  }
}

export type CellKind = "int" | "stack" | "heap" | "code" | "none";
/** Immutable; `at` is the step that wrote it. An undefined value was never initialised. */
export type Cell = { v: number | undefined; k: CellKind; what?: string; at: number };

export type CellView = Cell & {
  addr: number;
  text: string;
  label: string;
  role: "org" | "arg" | "local" | "temp" | "global" | "result";
};
export type Segment = {
  key: string;
  title: string;
  /** Step of the call this frame belongs to. */
  call?: number;
  state: "active" | "waiting" | "building" | "kept" | "base";
  cells: CellView[];
};
export type HeapField = { name: string; text: string; kind: CellKind | "atom"; target?: number; at: number };
export type HeapView = { addr: number; tag: string; fields: HeapField[]; text: string; names: string[]; garbage: boolean; at: number };
export type View = {
  segments: Segment[];
  heap: HeapView[];
  registers: { name: string; value: string; hint: string }[];
  trail?: { addr: number; text: string }[];
};

/** Activation of a function, closure or predicate; `id` is the step that started it. */
export type Call = { id: number; parent: Call | null; depth: number; title: string; line: number };

export type Output = { step: number; text: string; kind: "print" | "solution" | "end" };

/** An error at run time of the interpreted program. */
export class MachineError extends Error {}

export interface Machine {
  readonly code: readonly Instr[];
  pc: number;
  /** Number of instructions executed so far. */
  now: number;
  halted: boolean;
  active: Call | null;
  /** Result of the most recently finished call. */
  returned: { call: number; text: string } | null;
  output: readonly Output[];
  /** What the last instruction did internally, in order. */
  events: readonly string[];
  step(): void;
  clone(): Machine;
  view(): View;
}

export type Compiled = {
  tree: TreeNode;
  code: Instr[];
  labels: Label[];
  start(): Machine;
  /** Final value as source-level text. */
  result(m: Machine): { title: string; value: string; detail?: string };
};

export type OpInfo = {
  text: (a: string[]) => string;
  kind: "stack" | "memory" | "arith" | "control" | "unify";
  /** Placeholders for the arguments, one each. */
  args?: string[];
  /** How the instruction of the same name differs on the other machines. */
  elsewhere?: string;
};

export const argText = (a: Instr["args"][number]): string => (a instanceof Label ? a.name : String(a));

export function target(i: Instr, n = 0): number {
  const l = i.args[n];
  if (!(l instanceof Label) || l.at < 0) throw new Error(`${i.op} has no target`);
  return l.at;
}
export const number = (i: Instr, n = 0): number => i.args[n] as number;

/** Two's complement arithmetic shared by the machines. */
export function arithmetic(op: string, a: number, b: number): number {
  switch (op) {
    case "ADD": return (a + b) | 0;
    case "SUB": return (a - b) | 0;
    case "MUL": return Math.imul(a, b);
    case "DIV":
    case "MOD":
      if (b === 0) throw new MachineError("Division by zero");
      return (op === "DIV" ? a / b : a % b) | 0;
    case "LE": return Number(a <= b);
    case "GE": return Number(a >= b);
    case "LT": return Number(a < b);
    case "GT": return Number(a > b);
    case "EQ": return Number(a === b);
    case "NEQ": return Number(a !== b);
    default: throw new Error(`Unknown operation ${op}`);
  }
}
export const BINARY: Record<string, string> = {
  "+": "ADD", "-": "SUB", "*": "MUL", "/": "DIV", "%": "MOD", "<=": "LE", ">=": "GE", "<": "LT", ">": "GT", "==": "EQ", "!=": "NEQ",
};
const binaryInfo = (verb: string): OpInfo => ({ kind: "arith", text: () => `${verb} the two topmost cells and replaces them by the result` });
export const ARITHMETIC_INFO: Record<string, OpInfo> = {
  ADD: binaryInfo("Adds"),
  SUB: binaryInfo("Subtracts"),
  MUL: binaryInfo("Multiplies"),
  DIV: binaryInfo("Divides"),
  MOD: { kind: "arith", text: () => "Replaces the two topmost cells by the remainder of their division" },
  ...Object.fromEntries(["LE", "GE", "LT", "GT", "EQ", "NEQ"].map((o) => [o, binaryInfo("Compares")])),
  NEG: { kind: "arith", text: () => "Negates the topmost cell" },
  NOT: { kind: "arith", text: () => "Turns 0 into 1 and everything else into 0" },
};
