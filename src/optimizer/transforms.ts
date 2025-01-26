import { SourceError } from "../lexer";
import {
  availableExpressions, constantPropagation, definedVariable, expressionStores, intervalAnalysis, intervalOf, liveVariables,
  predominators, reachingDefinitions, simplify, trueLiveVariables, veryBusyExpressions,
  type Analysis, type Constants, type Intervals,
} from "./analyses";
import { removeSkips } from "./frontend";
import {
  SKIP, id, isCompound, mapCommand, mapExpr, num, reads, show, vars, writes,
  type CFG, type Command, type Edge, type Expr, type Id, type Node,
} from "./ir";
import { reversePostorder, type Solution } from "./solver";

export type AnyAnalysis = Analysis<any>;

/** Extra result of register allocation. */
export type Allocation = {
  registers: Map<string, number>;
  /** Per program point, the variables live there. */
  live: { node: string; vars: string[] }[];
  interference: Set<string>;
  count: number;
};

export type Transform = {
  id: string;
  name: string;
  title: string;
  analyses: AnyAnalysis[];
  /** Rewrites `cfg` in place. `repeat` asks for another round of analyses and rewriting. */
  run(cfg: CFG, result: <S>(a: Analysis<S>) => Solution<S>): { repeat?: boolean; allocation?: Allocation } | void;
};

type NameSet = ReadonlySet<string>;

const t0: Transform = {
  id: "T0", name: "T0", title: "Remove skips", analyses: [],
  run: (cfg) => removeSkips(cfg, true),
};

const t11: Transform = {
  id: "T1.1", name: "T1.1", title: "Introduce registers", analyses: [],
  run(cfg) {
    const split = (e: Edge, steps: Command[]) => {
      let at = e.src;
      for (const c of steps.slice(0, -1)) {
        const mid = cfg.fresh("opt");
        cfg.add(at, mid, c, e.line);
        at = mid;
      }
      cfg.add(at, e.dst, steps.at(-1)!, e.line);
      cfg.remove(e);
    };
    const branched = new Map<Node, { key: string; mid: Node }>();
    for (const e of [...cfg.edges]) {
      const c = e.cmd;
      const setup: Command[] = [];
      const hold = (x: Expr): Expr => {
        if (!isCompound(x)) return x;
        const reg = cfg.register(x);
        if (!setup.some((s) => s.k === "assign" && s.lhs.name === reg.name)) setup.push({ k: "assign", lhs: reg, rhs: x });
        return reg;
      };
      if (c.k === "assign" && !c.lhs.reg && isCompound(c.rhs)) {
        const rhs = hold(c.rhs);
        split(e, [...setup, { ...c, rhs }]);
      } else if (c.k === "load" && !c.lhs.reg) {
        const addr = hold(c.addr);
        const reg = cfg.register({ k: "mem", e: addr });
        split(e, [...setup, { k: "load", lhs: reg, addr }, { k: "assign", lhs: c.lhs, rhs: reg }]);
      } else if (c.k === "store" && (isCompound(c.addr) || isCompound(c.rhs))) {
        const addr = hold(c.addr);
        const rhs = hold(c.rhs);
        split(e, [...setup, { k: "store", addr, rhs }]);
      } else if ((c.k === "pos" || c.k === "neg") && isCompound(c.e)) {
        // both branches test the same expression, so they share the node after its evaluation
        const key = show(c.e);
        let b = branched.get(e.src);
        if (!b) {
          b = { key, mid: cfg.fresh("opt") };
          branched.set(e.src, b);
          cfg.add(e.src, b.mid, { k: "assign", lhs: cfg.register(c.e), rhs: c.e }, e.line);
        }
        cfg.add(b.mid, e.dst, { k: c.k, e: cfg.register(c.e) }, e.line);
        cfg.remove(e);
      }
    }
  },
};

const t12: Transform = {
  id: "T1.2", name: "T1.2", title: "Remove redundant evaluations", analyses: [availableExpressions],
  run(cfg, result) {
    const A = result(availableExpressions).states;
    const value = (c: Command): Expr | null => (c.k === "assign" ? c.rhs : c.k === "load" ? { k: "mem", e: c.addr } : null);
    // "available" only implies "in its register" if every evaluation goes through that register (T1.1 ensures it)
    const bypassed = new Set<string>();
    for (const { cmd } of cfg.edges) {
      const v = value(cmd);
      const target = writes(cmd)[0];
      for (const r of reads(cmd).filter(isCompound)) {
        const key = show(r);
        if (!v || show(v) !== key || target?.name !== cfg.register(r).name) bypassed.add(key);
      }
    }
    for (const e of cfg.edges) {
      const v = value(e.cmd);
      if (v && isCompound(v) && !bypassed.has(show(v)) && A.get(e.src)!.has(show(v))) e.cmd = SKIP;
    }
  },
};

const t2: Transform = {
  id: "T2", name: "T2", title: "Remove dead assignments", analyses: [trueLiveVariables],
  run(cfg, result) {
    const L = result(trueLiveVariables).states;
    for (const e of cfg.edges) {
      const live = L.get(e.dst)!;
      if (e.cmd.k === "par") {
        const assigns = e.cmd.assigns.filter((a) => live.has(a.lhs.name));
        e.cmd = assigns.length ? { k: "par", assigns } : SKIP;
      } else if (writes(e.cmd).some((w) => !live.has(w.name))) e.cmd = SKIP;
    }
  },
};

const t3: Transform = {
  id: "T3", name: "T3", title: "Replace copies by registers", analyses: [expressionStores],
  run(cfg, result) {
    const V = result(expressionStores).states;
    const table = cfg.expressions();
    for (const e of cfg.edges) {
      const here = V.get(e.src)!;
      const substitute = (v: Id): Expr => {
        if (v.reg) return v;
        for (const [key, holders] of here) {
          const reg = cfg.register(table.get(key)!);
          if (holders.has(v.name) && holders.has(reg.name)) return reg;
        }
        return v;
      };
      e.cmd = mapCommand(e.cmd, (x) => mapExpr(x, substitute));
    }
  },
};

/** Deletes the edges out of unreachable points, then the ones `infeasible` rules out. */
function prune(cfg: CFG, reachable: (n: Node) => boolean, truth: (e: Expr, at: Node) => boolean | undefined): void {
  for (const e of [...cfg.edges]) {
    if (!reachable(e.src)) {
      cfg.remove(e);
      continue;
    }
    if (e.cmd.k !== "pos" && e.cmd.k !== "neg") continue;
    const value = truth(e.cmd.e, e.src);
    if (value === undefined) continue;
    if (value === (e.cmd.k === "pos")) e.cmd = SKIP;
    else cfg.remove(e);
  }
}

const t4: Transform = {
  id: "T4", name: "T4", title: "Fold constants", analyses: [constantPropagation],
  run(cfg, result) {
    const D = result(constantPropagation).states as Map<Node, Constants>;
    prune(cfg, (n) => D.get(n) !== null, (e, at) => {
      const s = simplify(e, D.get(at)!.vars);
      return s.k === "const" ? s.v !== 0 : undefined;
    });
    for (const e of cfg.edges) {
      const s = D.get(e.src)!;
      e.cmd = mapCommand(e.cmd, (x) => simplify(x, s.vars));
      if (e.cmd.k === "load" && e.cmd.addr.k === "const") {
        const v = s.mem.get(e.cmd.addr.v);
        if (v !== undefined) e.cmd = { k: "assign", lhs: e.cmd.lhs, rhs: num(v) };
      }
    }
  },
};

const t5: Transform = {
  id: "T5", name: "T5", title: "Remove dead branches", analyses: [intervalAnalysis],
  run(cfg, result) {
    const I = result(intervalAnalysis).states as Map<Node, Intervals>;
    prune(cfg, (n) => I.get(n) !== null, (e, at) => {
      const [l, u] = intervalOf(e, I.get(at)!);
      return l === 0 && u === 0 ? false : l > 0 || u < 0 ? true : undefined;
    });
  },
};

const t51: Transform = {
  id: "T5.1", name: "T5.1", title: "Hoist busy expressions", analyses: [veryBusyExpressions, availableExpressions],
  run(cfg, result) {
    const B = result(veryBusyExpressions).states;
    const avail = result(availableExpressions);
    const table = cfg.expressions();
    const evaluate = (keys: NameSet): Command[] =>
      [...keys].sort().map((k) => ({ k: "assign", lhs: cfg.register(table.get(k)!), rhs: table.get(k)! }));

    for (const e of [...cfg.edges]) {
      const before = avail.states.get(e.src)!.union(B.get(e.src)!);
      const missing = B.get(e.dst)!.difference(avail.problem.transfer(before, e));
      if (!missing.size) continue;
      let at = cfg.fresh("opt");
      cfg.add(e.src, at, e.cmd, e.line);
      for (const [i, c] of evaluate(missing).entries()) {
        const to = i === missing.size - 1 ? e.dst : cfg.fresh("opt");
        cfg.add(at, to, c, e.line);
        at = to;
      }
      cfg.remove(e);
    }
    // nothing precedes the entry, so what is busy there has to be evaluated first
    for (const start of cfg.starts()) {
      const busy = evaluate(B.get(start)!);
      if (!busy.length) continue;
      let at: Node = { ...start };
      start.name = cfg.fresh("opt").name;
      delete start.start;
      for (const [i, c] of busy.entries()) {
        const to = i === busy.length - 1 ? start : cfg.fresh("opt");
        cfg.add(at, to, c);
        at = to;
      }
    }
  },
};

const t52: Transform = {
  id: "T5.2", name: "T5.2", title: "Use the hoisted values", analyses: [expressionStores],
  run(cfg, result) {
    const V = result(expressionStores).states;
    for (const e of cfg.edges) {
      const target = writes(e.cmd)[0];
      if (target?.reg) continue;
      const use = (x: Expr): Expr => {
        if (!isCompound(x)) return x;
        const reg = cfg.register(x);
        return V.get(e.src)!.get(show(x))?.has(reg.name) ? reg : x;
      };
      e.cmd = mapCommand(e.cmd, use);
    }
  },
};

const t6: Transform = {
  id: "T6", name: "T6", title: "Rotate loops", analyses: [predominators],
  run(cfg, result) {
    const P = new Map([...result(predominators).states].map(([n, s]) => [n, s]));
    const heads = [...P.keys()];
    for (const v of heads) {
      const pos = cfg.out(v).filter((e) => e.cmd.k === "pos");
      const neg = cfg.out(v).filter((e) => e.cmd.k === "neg");
      if (pos.length !== 1 || neg.length !== 1 || pos[0]!.dst === v) continue;
      const body = pos[0]!.dst;
      for (const back of cfg.in(v)) {
        const dominators = P.get(back.src);
        if (!dominators?.has(v.name) || !dominators.has(body.name)) continue;
        const test = cfg.fresh("opt");
        cfg.add(back.src, test, back.cmd, back.line);
        cfg.add(test, body, pos[0]!.cmd, pos[0]!.line);
        cfg.add(test, neg[0]!.dst, neg[0]!.cmd, neg[0]!.line);
        cfg.remove(back);
      }
    }
  },
};

function reachableFrom(cfg: CFG, start: Node): Set<Node> {
  const seen = new Set([start]);
  for (const n of seen) for (const e of cfg.out(n)) seen.add(e.dst);
  return seen;
}

const isTemporary = (name: string) => /^m_\d+$/.test(name);

const t9: Transform = {
  id: "T9", name: "T9", title: "Inline functions", analyses: [],
  run(cfg) {
    // two rounds unfold calls inside inlined bodies, and recursion only that far
    for (let depth = 0; depth < 2; depth++) {
      for (const call of [...cfg.edges]) {
        if (call.cmd.k !== "call" || !cfg.edges.includes(call)) continue;
        const { fn } = call.cmd;
        const entry = cfg.entry(fn)!;
        const taken = cfg.variables();
        const renamed = new Map<string, string>();
        for (const x of cfg.locals.get(fn) ?? []) {
          let name = `${x}_${fn}`;
          for (let i = 2; taken.has(name); i++) name = `${x}_${fn}_${i}`;
          renamed.set(x, name);
        }
        const copies = new Map<Node, Node>();
        const copy = (n: Node): Node => {
          if (n.end) return call.dst;
          let c = copies.get(n);
          if (!c) {
            c = cfg.fresh("copy");
            copies.set(n, c);
            for (const e of cfg.out(n)) {
              const local = (v: Id): Id => (renamed.has(v.name) ? id(renamed.get(v.name)!) : v);
              cfg.add(c, copy(e.dst), mapCommand(e.cmd, (x) => mapExpr(x, local), local), e.line);
            }
          }
          return c;
        };
        // copy first: in a recursive function the edges added below would otherwise be copied as well
        const body = copy(entry);
        const caller = cfg.starts().find((s) => reachableFrom(cfg, s).has(call.src));
        // the caller owns the renamed variables now, so inlining it in turn renames them again
        for (const name of renamed.values()) cfg.locals.get(caller?.start ?? "main")!.add(name);
        let at = call.src;
        for (const [old, name] of renamed) {
          if (isTemporary(old)) continue;
          const next = cfg.fresh("stmt");
          cfg.add(at, next, { k: "assign", lhs: id(name), rhs: num(0) }, call.line);
          at = next;
        }
        cfg.remove(call);
        cfg.add(at, body, SKIP, call.line);
      }
    }
  },
};

const t11Tail: Transform = {
  id: "T11", name: "T11", title: "Turn tail calls into jumps", analyses: [],
  run(cfg) {
    for (const start of cfg.starts()) {
      const fn = start.start!;
      const reachable = reachableFrom(cfg, start);
      for (const call of [...cfg.edges]) {
        // only self-recursion: another function's body would end at its own exit
        if (call.cmd.k !== "call" || call.cmd.fn !== fn || !call.dst.end || !reachable.has(call.src)) continue;
        let at = call.src;
        for (const x of cfg.locals.get(fn) ?? []) {
          if (isTemporary(x)) continue;
          const next = cfg.fresh("stmt");
          cfg.add(at, next, { k: "assign", lhs: id(x), rhs: num(0) }, call.line);
          at = next;
        }
        cfg.add(at, start, SKIP, call.line);
        cfg.remove(call);
      }
    }
  },
};

const requireNoCalls = (cfg: CFG, what: string) => {
  const call = cfg.edges.find((e) => e.cmd.k === "call");
  if (call) throw new SourceError(`${what} works on one function at a time. Inline the calls first (T9); recursive ones only disappear if T11 can turn them into loops.`, call.line);
};

const ssaPrep: Transform = {
  id: "SSA.1", name: "SSA 1", title: "Split joins", analyses: [],
  run(cfg) {
    requireNoCalls(cfg, "SSA form");
    for (const start of cfg.starts()) {
      const fresh: Node = { ...start };
      start.name = cfg.fresh("opt").name;
      delete start.start;
      cfg.add(fresh, start, SKIP);
    }
    for (const n of cfg.nodes()) {
      const incoming = cfg.in(n);
      if (incoming.length < 2) continue;
      for (const e of incoming) {
        if (e.cmd.k === "skip") continue;
        const mid = cfg.fresh("opt");
        e.dst = mid;
        cfg.add(mid, n, SKIP, e.line);
      }
    }
  },
};

const ssaPhi: Transform = {
  id: "SSA.2", name: "SSA 2", title: "Place copies at joins", analyses: [reachingDefinitions, liveVariables],
  run(cfg, result) {
    requireNoCalls(cfg, "SSA form");
    const R = result(reachingDefinitions).states;
    const L = result(liveVariables).states;
    let changed = false;
    for (const v of cfg.nodes()) {
      const incoming = cfg.in(v);
      if (incoming.length < 2 || incoming.some((e) => e.cmd.k !== "skip" && e.cmd.k !== "par")) continue;
      const placed = new Set(incoming.flatMap((e) => writes(e.cmd).map((w) => w.name)));
      const size = placed.size;
      for (const x of L.get(v)!) {
        const defs = incoming.map((e) => [...R.get(e.src)!].filter((d) => definedVariable(d) === x).sort().join());
        if (new Set(defs).size > 1) placed.add(x);
      }
      if (placed.size === size) continue;
      changed = true;
      const assigns = [...placed].sort().map((x) => ({ lhs: id(x), rhs: id(x) }));
      for (const e of incoming) e.cmd = { k: "par", assigns };
    }
    return { repeat: changed };
  },
};

const ssaRename: Transform = {
  id: "SSA.3", name: "SSA 3", title: "Rename variables", analyses: [reachingDefinitions],
  run(cfg, result) {
    requireNoCalls(cfg, "SSA form");
    const R = result(reachingDefinitions).states;
    const original = cfg.variables();
    const versions = new Map<string, string>();
    /** The value a variable has on entry keeps the plain name. */
    const version = (def: string): string => {
      let name = versions.get(def);
      if (!name) {
        const x = definedVariable(def);
        const at = def.slice(x.length + 1);
        name = cfg.starts().some((s) => s.name === at) ? x : `${x}_${at}`;
        while (name !== x && original.has(name)) name += "_";
        versions.set(def, name);
      }
      return name;
    };
    const current = (x: string, n: Node): string => {
      const defs = [...(R.get(n) ?? [])].filter((d) => definedVariable(d) === x);
      if (defs.length > 1) throw new SourceError(`${x} still has several definitions at ${n.name}. Run “Place copies at joins” first.`);
      return defs[0] ? version(defs[0]) : x;
    };
    const liveOut = new Map<string, string>();
    for (const end of cfg.nodes().filter((n) => n.end === "main")) {
      for (const [x, source] of cfg.liveOut) liveOut.set(current(x, end), source);
    }
    for (const e of cfg.edges) {
      e.cmd = mapCommand(
        e.cmd,
        (x) => mapExpr(x, (v) => id(current(v.name, e.src))),
        (v) => id(version(`${v.name}@${e.dst.name}`)),
      );
    }
    cfg.liveOut = liveOut;
  },
};

const allocate: Transform = {
  id: "RA", name: "RA", title: "Allocate registers", analyses: [liveVariables],
  run(cfg, result) {
    requireNoCalls(cfg, "Register allocation");
    const L = result(liveVariables).states;
    const order = reversePostorder(cfg);
    const conflicts = new Map<string, Set<string>>();
    const clash = (a: string, b: string) => {
      for (const [x, y] of [[a, b], [b, a]] as const) {
        if (!conflicts.has(x)) conflicts.set(x, new Set());
        if (x !== y) conflicts.get(x)!.add(y);
      }
    };
    // In SSA form the live ranges form a chordal graph; visiting definitions in dominance order colours it optimally.
    const sequence = new Set<string>();
    for (const n of order) {
      const live = [...L.get(n)!].sort();
      const defined = n.start ? live : cfg.in(n).flatMap((e) => writes(e.cmd).map((w) => w.name));
      for (const x of defined) {
        sequence.add(x);
        for (const y of [...live, ...defined]) clash(x, y);
      }
    }
    for (const x of cfg.variables()) sequence.add(x);

    const registers = new Map<string, number>();
    for (const x of sequence) {
      const used = new Set([...(conflicts.get(x) ?? [])].map((y) => registers.get(y)));
      let r = 0;
      while (used.has(r)) r++;
      registers.set(x, r);
    }
    const reg = (v: string): Id => id(`R_${registers.get(v)!}`);
    const allocation: Allocation = {
      registers,
      live: order.map((n) => ({ node: n.name, vars: [...L.get(n)!] })),
      interference: new Set([...conflicts].flatMap(([x, ys]) => [...ys].map((y) => `${x},${y}`))),
      count: Math.max(-1, ...registers.values()) + 1,
    };

    const atEntry = new Set(cfg.starts().flatMap((s) => [...L.get(s)!]));
    for (const x of atEntry) cfg.liveIn.set(reg(x).name, x);
    cfg.liveOut = new Map([...cfg.liveOut].map(([x, source]) => [registers.has(x) ? reg(x).name : x, source]));
    for (const e of cfg.edges) {
      e.cmd = mapCommand(e.cmd, (x) => mapExpr(x, (v) => reg(v.name)), (v) => reg(v.name));
      if (e.cmd.k === "par") {
        const assigns = e.cmd.assigns.filter((a) => show(a.rhs) !== a.lhs.name);
        e.cmd = assigns.length ? { k: "par", assigns } : SKIP;
      }
    }
    return { allocation };
  },
};

export const TRANSFORMS: Transform[] = [t0, t11, t12, t2, t3, t4, t5, t51, t52, t6, t9, t11Tail, ssaPrep, ssaPhi, ssaRename, allocate];
export const transformById = new Map(TRANSFORMS.map((t) => [t.id, t]));

/** Names of all variables an edge touches, for highlighting. */
export const touched = (c: Command) => new Set([...writes(c).map((w) => w.name), ...reads(c).flatMap((r) => [...vars(r)])]);
