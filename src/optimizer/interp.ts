import { foldBinary } from "./analyses";
import type { CFG, Edge, Expr, Node } from "./ir";

export type Outcome = { status: "done" | "trap" | "timeout"; result: number | null; memory: [number, number][]; steps: number };

export type RunOptions = {
  /** Value of a source variable nobody has assigned yet. */
  input(name: string): number;
  /** Names allowed to be read before their first assignment. */
  mayBeUnset(name: string): boolean;
  fuel?: number;
  visit?(n: Node, env: ReadonlyMap<string, number>): void;
};

class Trap extends Error {}

/** Executes the graph from main. Used to check that transformations preserve what a program computes. */
export function execute(cfg: CFG, opts: RunOptions): Outcome {
  const env = new Map<string, number>();
  const memory = new Map<number, number>();
  const fuel = opts.fuel ?? 5000;
  let steps = 0;

  const read = (name: string): number => {
    let v = env.get(name);
    if (v === undefined) {
      if (!cfg.liveIn.has(name) && !opts.mayBeUnset(name)) throw new Error(`'${name}' is read before it is assigned`);
      v = opts.input(cfg.liveIn.get(name) ?? name);
      env.set(name, v);
    }
    return v;
  };
  const load = (a: number) => memory.get(a) ?? opts.input(`M${a}`);
  const evaluate = (e: Expr): number => {
    switch (e.k) {
      case "const":
        return e.v;
      case "id":
        return read(e.name);
      case "un": {
        const x = evaluate(e.e);
        return e.op === "!" ? (x === 0 ? 1 : 0) : 0 - x;
      }
      case "bin": {
        const v = foldBinary(e.op, evaluate(e.l), evaluate(e.r));
        if (v === undefined) throw new Trap();
        return v;
      }
      case "mem":
        return load(evaluate(e.e));
    }
  };

  const call = (fn: string, depth: number): boolean => {
    const entry = cfg.entry(fn);
    if (!entry) throw new Error(`No function ${fn}`);
    let at: Node = entry;
    if (depth > 200) return false;
    while (!at.end) {
      opts.visit?.(at, env);
      if (++steps > fuel) return false;
      const next: Edge[] = cfg.out(at).filter((e) => {
        if (e.cmd.k === "pos") return evaluate(e.cmd.e) !== 0;
        if (e.cmd.k === "neg") return evaluate(e.cmd.e) === 0;
        return true;
      });
      if (next.length !== 1) throw new Error(`${next.length} ways to leave ${at.name}`);
      const { cmd: c, dst } = next[0]!;
      if (c.k === "assign") env.set(c.lhs.name, evaluate(c.rhs));
      if (c.k === "load") env.set(c.lhs.name, load(evaluate(c.addr)));
      if (c.k === "store") memory.set(evaluate(c.addr), evaluate(c.rhs));
      if (c.k === "par") {
        const values = c.assigns.map((a) => evaluate(a.rhs));
        c.assigns.forEach((a, i) => env.set(a.lhs.name, values[i]!));
      }
      if (c.k === "call") {
        const locals = [...(cfg.locals.get(c.fn) ?? [])];
        const saved = locals.map((x) => env.get(x));
        for (const x of locals) env.set(x, 0);
        if (!call(c.fn, depth + 1)) return false;
        locals.forEach((x, i) => (saved[i] === undefined ? env.delete(x) : env.set(x, saved[i])));
      }
      at = dst;
    }
    opts.visit?.(at, env);
    return true;
  };

  let status: Outcome["status"] = "done";
  try {
    if (!call("main", 0)) status = "timeout";
  } catch (e) {
    if (!(e instanceof Trap)) throw e;
    status = "trap";
  }
  const out = [...cfg.liveOut].find(([, source]) => source === "result")?.[0];
  const result = out && status === "done" ? (env.get(out) ?? opts.input(cfg.liveIn.get(out) ?? "result")) : null;
  return { status, result, memory: [...memory].sort(([a], [b]) => a - b), steps };
}
