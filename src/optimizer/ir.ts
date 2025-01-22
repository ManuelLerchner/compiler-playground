/** Expressions, commands and the control-flow graph the analyses work on. All values are immutable except the CFG. */

export type Expr =
  | { k: "const"; v: number }
  | { k: "id"; name: string; reg?: boolean }
  | { k: "un"; op: string; e: Expr }
  | { k: "bin"; op: string; l: Expr; r: Expr }
  /** A read of the global memory `M`. Only appears as the key of a load, never inside another expression. */
  | { k: "mem"; e: Expr };

export type Id = Extract<Expr, { k: "id" }>;

export type Command =
  | { k: "skip"; keep?: boolean }
  | { k: "assign"; lhs: Id; rhs: Expr }
  | { k: "load"; lhs: Id; addr: Expr }
  | { k: "store"; addr: Expr; rhs: Expr }
  | { k: "pos"; e: Expr }
  | { k: "neg"; e: Expr }
  | { k: "call"; fn: string }
  | { k: "par"; assigns: { lhs: Id; rhs: Expr }[] };

export const id = (name: string, reg = false): Id => (reg ? { k: "id", name, reg } : { k: "id", name });
export const num = (v: number): Expr => ({ k: "const", v });
export const SKIP: Command = { k: "skip" };

const PREC: Record<string, number> = {
  "||": 1, "&&": 2, "==": 3, "!=": 3, "<": 4, "<=": 4, ">": 4, ">=": 4, "+": 5, "-": 5, "*": 6, "/": 6, "%": 6,
};

/** Doubles as the identity of an expression: two expressions are equal iff they print the same. */
export function show(e: Expr, outer = 0): string {
  switch (e.k) {
    case "const":
      return e.v < 0 && outer > 0 ? `(${e.v})` : String(e.v);
    case "id":
      return e.name;
    case "un":
      // `--x` would read as a decrement
      return e.e.k === "un" && e.e.op === e.op && e.op === "-" ? `-(${show(e.e)})` : `${e.op}${show(e.e, 7)}`;
    case "bin": {
      const p = PREC[e.op]!;
      const s = `${show(e.l, p)} ${e.op} ${show(e.r, p + 1)}`;
      return p < outer ? `(${s})` : s;
    }
    case "mem":
      return `M[${show(e.e)}]`;
  }
}

export function showCommand(c: Command): string {
  switch (c.k) {
    case "skip":
      return c.keep ? ";" : "";
    case "assign":
      return `${c.lhs.name} = ${show(c.rhs)}`;
    case "load":
      return `${c.lhs.name} = M[${show(c.addr)}]`;
    case "store":
      return `M[${show(c.addr)}] = ${show(c.rhs)}`;
    case "pos":
      return `Pos(${show(c.e)})`;
    case "neg":
      return `Neg(${show(c.e)})`;
    case "call":
      return `${c.fn}()`;
    case "par":
      return c.assigns.map((a) => `${a.lhs.name} = ${show(a.rhs)}`).join(" ∥ ");
  }
}

export function vars(e: Expr, out = new Set<string>()): Set<string> {
  switch (e.k) {
    case "id":
      out.add(e.name);
      break;
    case "un":
    case "mem":
      vars(e.e, out);
      break;
    case "bin":
      vars(e.l, out);
      vars(e.r, out);
      break;
    case "const":
      break;
  }
  return out;
}

/** Worth keeping in a register, i.e. neither a variable nor a constant. */
export const isCompound = (e: Expr): boolean => e.k !== "const" && e.k !== "id";

/** Expressions a command evaluates (loads count both their address and the memory cell). */
export function reads(c: Command): Expr[] {
  switch (c.k) {
    case "assign":
      return [c.rhs];
    case "load":
      return [c.addr, { k: "mem", e: c.addr }];
    case "store":
      return [c.addr, c.rhs];
    case "pos":
    case "neg":
      return [c.e];
    case "par":
      return c.assigns.map((a) => a.rhs);
    case "skip":
    case "call":
      return [];
  }
}

export function writes(c: Command): Id[] {
  if (c.k === "assign" || c.k === "load") return [c.lhs];
  if (c.k === "par") return c.assigns.map((a) => a.lhs);
  return [];
}

export function mapExpr(e: Expr, f: (v: Id) => Expr): Expr {
  switch (e.k) {
    case "const":
      return e;
    case "id":
      return f(e);
    case "un":
    case "mem":
      return { ...e, e: mapExpr(e.e, f) };
    case "bin":
      return { ...e, l: mapExpr(e.l, f), r: mapExpr(e.r, f) };
  }
}

export function mapCommand(c: Command, read: (e: Expr) => Expr, write: (v: Id) => Id = (v) => v): Command {
  switch (c.k) {
    case "assign":
      return { k: "assign", lhs: write(c.lhs), rhs: read(c.rhs) };
    case "load":
      return { k: "load", lhs: write(c.lhs), addr: read(c.addr) };
    case "store":
      return { k: "store", addr: read(c.addr), rhs: read(c.rhs) };
    case "pos":
    case "neg":
      return { k: c.k, e: read(c.e) };
    case "par":
      return { k: "par", assigns: c.assigns.map((a) => ({ lhs: write(a.lhs), rhs: read(a.rhs) })) };
    case "skip":
    case "call":
      return c;
  }
}

export type Node = { name: string; start?: string; end?: string };
export type Edge = { src: Node; dst: Node; cmd: Command; line: number };

const OP_NAMES: Record<string, string> = {
  "+": "p", "-": "m", "*": "t", "/": "d", "%": "mod", "==": "eq", "!=": "neq",
  "<": "lt", "<=": "le", ">": "gt", ">=": "ge", "&&": "and", "||": "or", "!": "not",
};
const shortName = (e: Expr): string => {
  switch (e.k) {
    case "const":
      return String(e.v).replace("-", "m");
    case "id":
      return e.name;
    case "un":
      return OP_NAMES[e.op] + shortName(e.e);
    case "bin":
      return shortName(e.l) + OP_NAMES[e.op] + shortName(e.r);
    case "mem":
      return `M_${shortName(e.e)}`;
  }
};

export class CFG {
  edges: Edge[] = [];
  /** Variables whose value matters once the program has ended: current name to source name. */
  liveOut = new Map<string, string>([["result", "result"]]);
  /** Where renaming moved the initial values: current name to source name. Unlisted variables kept their name. */
  liveIn = new Map<string, string>();
  globals = new Set<string>();
  /** Local variables per function. */
  locals = new Map<string, Set<string>>();
  private counters = new Map<string, number>();
  private registers = new Map<string, string>();

  fresh(kind: string): Node {
    const n = (this.counters.get(kind) ?? 0) + 1;
    this.counters.set(kind, n);
    return { name: `${kind}_${n}` };
  }

  add(src: Node, dst: Node, cmd: Command, line = 0): Edge {
    const e = { src, dst, cmd, line };
    this.edges.push(e);
    return e;
  }

  remove(e: Edge): void {
    this.edges = this.edges.filter((x) => x !== e);
  }

  /** The register `T_e` reserved for an expression. Short names can clash (`a + p1`, `ap + 1`), so they are numbered. */
  register(e: Expr): Id {
    const key = show(e);
    let name = this.registers.get(key);
    if (!name) {
      const base = `T_${shortName(e)}`;
      const taken = new Set([...this.registers.values(), ...this.variables()]);
      name = base;
      for (let i = 2; taken.has(name); i++) name = `${base}_${i}`;
      this.registers.set(key, name);
    }
    return id(name, true);
  }

  out(n: Node): Edge[] {
    return this.edges.filter((e) => e.src === n);
  }
  in(n: Node): Edge[] {
    return this.edges.filter((e) => e.dst === n);
  }

  starts(): Node[] {
    return this.nodes().filter((n) => n.start);
  }
  entry(fn: string): Node | undefined {
    return this.nodes().find((n) => n.start === fn);
  }

  /** Depth-first preorder from the entries; nodes that cannot be reached come last. */
  nodes(): Node[] {
    const succ = new Map<Node, Node[]>();
    for (const e of this.edges) {
      if (!succ.has(e.src)) succ.set(e.src, []);
      if (!succ.has(e.dst)) succ.set(e.dst, []);
      succ.get(e.src)!.push(e.dst);
    }
    const seen = new Set<Node>();
    const visit = (root: Node) => {
      const stack = [root];
      while (stack.length) {
        const n = stack.pop()!;
        if (seen.has(n)) continue;
        seen.add(n);
        stack.push(...succ.get(n)!.toReversed());
      }
    };
    const all = [...succ.keys()];
    all.filter((n) => n.start).forEach(visit);
    all.forEach(visit);
    return [...seen];
  }

  /** Targets of depth-first back edges: every cycle passes through one, so widening there terminates. */
  loopHeads(): Set<Node> {
    const heads = new Set<Node>();
    const state = new Map<Node, "open" | "done">();
    for (const root of this.nodes()) {
      if (state.has(root)) continue;
      const stack: { n: Node; succ: Edge[] }[] = [{ n: root, succ: this.out(root) }];
      state.set(root, "open");
      while (stack.length) {
        const top = stack.at(-1)!;
        const e = top.succ.shift();
        if (!e) {
          state.set(top.n, "done");
          stack.pop();
        } else if (state.get(e.dst) === "open") heads.add(e.dst);
        else if (!state.has(e.dst)) {
          state.set(e.dst, "open");
          stack.push({ n: e.dst, succ: this.out(e.dst) });
        }
      }
    }
    return heads;
  }

  variables(): Set<string> {
    const s = new Set<string>();
    for (const e of this.edges) {
      for (const r of reads(e.cmd)) vars(r, s);
      for (const w of writes(e.cmd)) s.add(w.name);
    }
    return s;
  }

  /** Compound expressions evaluated anywhere, by their printed form. */
  expressions(): Map<string, Expr> {
    const m = new Map<string, Expr>();
    for (const e of this.edges) for (const r of reads(e.cmd)) if (isCompound(r)) m.set(show(r), r);
    return m;
  }

  clone(): CFG {
    const c = new CFG();
    const map = new Map(this.nodes().map((n) => [n, { ...n }]));
    c.edges = this.edges.map((e) => ({ ...e, src: map.get(e.src)!, dst: map.get(e.dst)! }));
    c.liveOut = new Map(this.liveOut);
    c.liveIn = new Map(this.liveIn);
    c.globals = new Set(this.globals);
    c.locals = new Map([...this.locals].map(([k, v]) => [k, new Set(v)]));
    c.counters = new Map(this.counters);
    c.registers = new Map(this.registers);
    return c;
  }
}
