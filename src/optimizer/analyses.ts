import { isCompound, reads, show, vars, writes, type CFG, type Command, type Edge, type Expr, type Node } from "./ir";

/** One line of an abstract state, e.g. `i` ↦ `[0, 4]`. `trivial` marks lines that carry no information. */
export type StateLine = { key?: string; value: string; trivial?: boolean };

/** An analysis instantiated for one graph. States are never mutated, so traces can share them. */
export type Problem<S> = {
  bot: S;
  start(n: Node): S;
  join(a: S, b: S): S;
  eq(a: S, b: S): boolean;
  /** Effect of an edge: from source to target for forward analyses, the other way round for backward ones. */
  transfer(s: S, e: Edge): S;
  widen?(a: S, b: S): S;
  narrow?(a: S, b: S): S;
  show(s: S): StateLine[];
  /** Right-hand side of the constraint an edge contributes; `x` is the unknown at the other end. */
  constraint(e: Edge, x: string): string;
};

export type Analysis<S> = {
  id: string;
  title: string;
  symbol: string;
  direction: "forward" | "backward";
  join: "∪" | "∩" | "⊔";
  order: "⊇" | "⊆" | "⊒";
  prepare(cfg: CFG): Problem<S>;
};

// ---- set analyses ----

type Names = ReadonlySet<string>;
const union = (a: Names, b: Names): Names => a.union(b);
const sameSet = (a: Names, b: Names) => a.size === b.size && a.isSubsetOf(b);
const showSet = (s: Names): StateLine[] =>
  [{ value: s.size ? `{${[...s].sort().join(", ")}}` : "∅", trivial: s.size === 0 }];

function mentions(e: Expr, names: Names): boolean {
  return !vars(e).isDisjointFrom(names);
}
const names = (c: Command): Names => new Set(writes(c).map((w) => w.name));

/** Drops the expressions whose value may change when the command runs. */
function survivors(c: Command, state: Names, table: Map<string, Expr>): Names {
  if (c.k === "call") return new Set();
  const written = names(c);
  return new Set([...state].filter((k) => {
    const e = table.get(k)!;
    return !mentions(e, written) && !(c.k === "store" && e.k === "mem");
  }));
}
const evaluated = (c: Command) => new Set(reads(c).filter(isCompound).map((e) => show(e)));
const listOf = (s: Names) => (s.size ? ` ∪ {${[...s].join(", ")}}` : "");
const lhsNames = (c: Command) => [...names(c)].join(", ");

export const availableExpressions: Analysis<Names> = {
  id: "available", title: "Available expressions", symbol: "A", direction: "forward", join: "∩", order: "⊆",
  prepare(cfg) {
    const table = cfg.expressions();
    return {
      bot: new Set(table.keys()),
      start: () => new Set(),
      join: (a, b) => a.intersection(b),
      eq: sameSet,
      transfer: (s, e) => survivors(e.cmd, union(s, evaluated(e.cmd)), table),
      show: showSet,
      constraint: (e, x) => {
        const gen = `${x}${listOf(evaluated(e.cmd))}`;
        if (e.cmd.k === "store") return `(${gen}) \\ Loads`;
        if (e.cmd.k === "call") return "∅";
        return names(e.cmd).size ? `(${gen}) \\ Expr(${lhsNames(e.cmd)})` : gen;
      },
    };
  },
};

export const veryBusyExpressions: Analysis<Names> = {
  id: "verybusy", title: "Very busy expressions", symbol: "B", direction: "backward", join: "∩", order: "⊆",
  prepare(cfg) {
    // loads are left out: hoisting them would need alias information about M
    const table = new Map([...cfg.expressions()].filter(([, e]) => e.k !== "mem"));
    const gen = (c: Command) => new Set([...evaluated(c)].filter((k) => table.has(k)));
    return {
      bot: new Set(table.keys()),
      start: () => new Set(),
      join: (a, b) => a.intersection(b),
      eq: sameSet,
      transfer: (s, e) => union(survivors(e.cmd, s, table), gen(e.cmd)),
      show: showSet,
      constraint: (e, x) =>
        e.cmd.k === "call" ? "∅" : (names(e.cmd).size ? `(${x} \\ Expr(${lhsNames(e.cmd)}))` : x) + listOf(gen(e.cmd)),
    };
  },
};

function liveness(onlyTrue: boolean): Analysis<Names> {
  return {
    id: onlyTrue ? "truelive" : "live",
    title: onlyTrue ? "True liveness" : "Live variables",
    symbol: onlyTrue ? "L*" : "L",
    direction: "backward", join: "∪", order: "⊇",
    prepare(cfg) {
      const all = cfg.variables();
      const gen = (s: Names, c: Command): Names => {
        if (c.k === "call") return all;
        const pairs = c.k === "par" ? c.assigns : c.k === "assign" ? [c] : c.k === "load" ? [{ lhs: c.lhs, rhs: c.addr }] : null;
        const out = new Set<string>();
        if (pairs) for (const p of pairs) if (!onlyTrue || s.has(p.lhs.name)) vars(p.rhs, out);
        if (!pairs) for (const r of reads(c)) vars(r, out);
        return out;
      };
      return {
        bot: new Set(),
        // other functions hand their results back through globals
        start: (n) => {
          const observable = new Set(cfg.liveOut.keys());
          return (n.end === "main" ? observable : observable.union(cfg.globals)).intersection(all);
        },
        join: union,
        eq: sameSet,
        transfer: (s, e) => union(s.difference(names(e.cmd)), gen(s, e.cmd)),
        show: showSet,
        constraint: ({ cmd }, x) => {
          if (cmd.k === "call") return "Vars";
          const w = lhsNames(cmd);
          const used = reads(cmd).filter((r) => r.k !== "mem").flatMap((r) => [...vars(r)]);
          const g = used.length ? `{${[...new Set(used)].join(", ")}}` : "";
          if (!w) return g ? `${x} ∪ ${g}` : x;
          const kept = `(${x} \\ {${w}})`;
          if (!g) return kept;
          return `${kept} ∪ ${onlyTrue ? `(${w} ∈ ${x} ? ${g} : ∅)` : g}`;
        },
      };
    },
  };
}
export const liveVariables = liveness(false);
export const trueLiveVariables = liveness(true);

export const predominators: Analysis<Names> = {
  id: "predominators", title: "Predominators", symbol: "P", direction: "forward", join: "∩", order: "⊆",
  prepare: (cfg) => ({
    bot: new Set(cfg.nodes().map((n) => n.name)),
    start: (n) => new Set([n.name]),
    join: (a, b) => a.intersection(b),
    eq: sameSet,
    transfer: (s, e) => union(s, new Set([e.dst.name])),
    show: showSet,
    constraint: (e, x) => `${x} ∪ {${e.dst.name}}`,
  }),
};

/** Definitions are written `x@node`, where node is the point right after the assignment. */
export const definition = (name: string, n: Node) => `${name}@${n.name}`;
export const definedVariable = (d: string) => d.slice(0, d.lastIndexOf("@"));

export const reachingDefinitions: Analysis<Names> = {
  id: "reaching", title: "Reaching definitions", symbol: "R", direction: "forward", join: "∪", order: "⊇",
  prepare(cfg) {
    const all = cfg.variables();
    return {
      bot: new Set(),
      start: (n) => new Set([...all].map((v) => definition(v, n))),
      join: union,
      eq: sameSet,
      transfer: (s, e) => {
        const w = names(e.cmd);
        if (!w.size) return s;
        return union(new Set([...s].filter((d) => !w.has(definedVariable(d)))), new Set([...w].map((v) => definition(v, e.dst))));
      },
      show: showSet,
      constraint: (e, x) => {
        const w = [...names(e.cmd)];
        return w.length ? `(${x} \\ Defs(${w.join(", ")})) ∪ {${w.map((v) => definition(v, e.dst)).join(", ")}}` : x;
      },
    };
  },
};

// ---- which variables hold which expression ----

/**
 * Per expression, the variables that hold its current value. Copies of an earlier value are dropped on purpose: a
 * register that is only read while it equals its expression can be recomputed anywhere, so passes combine in any order.
 */
export type Holders = ReadonlyMap<string, Names>;

export const expressionStores: Analysis<Holders> = {
  id: "stores", title: "Copies of expressions", symbol: "V", direction: "forward", join: "∩", order: "⊆",
  prepare(cfg) {
    const table = cfg.expressions();
    const fill = (names: Names): Holders => new Map([...table.keys()].map((k) => [k, names]));
    const nothing = fill(new Set());
    return {
      bot: fill(cfg.variables()),
      start: () => nothing,
      join: (a, b) => new Map([...a].map(([k, v]) => [k, v.intersection(b.get(k)!)])),
      eq: (a, b) => [...a].every(([k, v]) => sameSet(v, b.get(k)!)),
      transfer: (s, { cmd: c }) => {
        if (c.k === "call") return nothing;
        const w = names(c);
        const pairs = c.k === "par" ? c.assigns : c.k === "assign" ? [c] : c.k === "load" ? [{ lhs: c.lhs, rhs: { k: "mem", e: c.addr } as Expr }] : [];
        if (!pairs.length && c.k !== "store") return s;
        return new Map([...s].map(([k, v]) => {
          const e = table.get(k)!;
          if (mentions(e, w) || (c.k === "store" && e.k === "mem")) return [k, new Set<string>()];
          const added = pairs.filter((p) => show(p.rhs) === k || (p.rhs.k === "id" && v.has(p.rhs.name))).map((p) => p.lhs.name);
          return [k, v.difference(w).union(new Set(added))];
        }));
      },
      show: (s) => {
        const lines = [...s].filter(([, v]) => v.size).map(([k, v]) => ({ key: k, value: `{${[...v].sort().join(", ")}}` }));
        return lines.length ? lines : [{ value: "∅", trivial: true }];
      },
      constraint: ({ cmd: c }, x) => {
        if (c.k === "call") return "∅";
        if (c.k === "store") return `${x} without loads`;
        const drop = names(c).size ? `${x} \\ Expr(${lhsNames(c)})` : x;
        if (c.k === "load") return `${drop}, ${c.lhs.name} holds M[${show(c.addr)}]`;
        if (c.k === "assign" && isCompound(c.rhs)) return `${drop}, ${c.lhs.name} holds ${show(c.rhs)}`;
        if (c.k === "assign" && c.rhs.k === "id") return `${drop}, ${c.lhs.name} joins ${c.rhs.name}`;
        return drop;
      },
    };
  },
};

// ---- constant propagation ----

/** Known values only: a missing entry is ⊤. `null` is ⊥, i.e. the point is unreachable. */
export type Constants = { vars: ReadonlyMap<string, number>; mem: ReadonlyMap<number, number> } | null;

const inInt32 = (n: number) => n === (n | 0);

export function foldBinary(op: string, a: number, b: number): number | undefined {
  const bool = (x: boolean) => (x ? 1 : 0);
  let r: number;
  switch (op) {
    case "+": r = a + b; break;
    case "-": r = a - b; break;
    case "*": r = a * b; break;
    case "/": if (b === 0) return undefined; r = Math.trunc(a / b); break;
    case "%": if (b === 0) return undefined; r = a % b; break;
    case "<": return bool(a < b);
    case "<=": return bool(a <= b);
    case ">": return bool(a > b);
    case ">=": return bool(a >= b);
    case "==": return bool(a === b);
    case "!=": return bool(a !== b);
    case "&&": return bool(a !== 0 && b !== 0);
    case "||": return bool(a !== 0 || b !== 0);
    default: throw new Error(`Unknown operator ${op}`);
  }
  return inInt32(r) ? r + 0 : undefined;
}

/** Replaces known variables and folds constant subexpressions. */
export function simplify(e: Expr, known: ReadonlyMap<string, number>): Expr {
  switch (e.k) {
    case "const":
      return e;
    case "id": {
      const v = known.get(e.name);
      return v === undefined ? e : { k: "const", v };
    }
    case "un": {
      const x = simplify(e.e, known);
      if (x.k !== "const") return { ...e, e: x };
      return { k: "const", v: e.op === "!" ? (x.v === 0 ? 1 : 0) : 0 - x.v };
    }
    case "bin": {
      const l = simplify(e.l, known);
      const r = simplify(e.r, known);
      const v = l.k === "const" && r.k === "const" ? foldBinary(e.op, l.v, r.v) : undefined;
      return v === undefined ? { ...e, l, r } : { k: "const", v };
    }
    case "mem":
      return { ...e, e: simplify(e.e, known) };
  }
}
export function constantValue(e: Expr, known: ReadonlyMap<string, number>): number | undefined {
  const s = simplify(e, known);
  return s.k === "const" ? s.v : undefined;
}

export const constantPropagation: Analysis<Constants> = {
  id: "constants", title: "Constant propagation", symbol: "D", direction: "forward", join: "⊔", order: "⊒",
  prepare(cfg) {
    const all = [...cfg.variables()].sort();
    const agree = <K>(a: ReadonlyMap<K, number>, b: ReadonlyMap<K, number>) => new Map([...a].filter(([k, v]) => b.get(k) === v));
    const same = <K>(a: ReadonlyMap<K, number>, b: ReadonlyMap<K, number>) => a.size === b.size && agree(a, b).size === a.size;
    return {
      bot: null,
      start: () => ({ vars: new Map(), mem: new Map() }),
      join: (a, b) => (!a ? b : !b ? a : { vars: agree(a.vars, b.vars), mem: agree(a.mem, b.mem) }),
      eq: (a, b) => (a && b ? same(a.vars, b.vars) && same(a.mem, b.mem) : a === b),
      transfer: (s, { cmd: c }) => {
        if (!s) return null;
        const set = (pairs: [string, number | undefined][]) => {
          const next = new Map(s.vars);
          for (const [k, v] of pairs) v === undefined ? next.delete(k) : next.set(k, v);
          return { vars: next, mem: s.mem };
        };
        const value = (e: Expr) => constantValue(e, s.vars);
        switch (c.k) {
          case "skip":
            return s;
          case "call":
            return { vars: new Map(), mem: new Map() };
          case "assign":
            return set([[c.lhs.name, value(c.rhs)]]);
          case "par":
            return set(c.assigns.map((a) => [a.lhs.name, value(a.rhs)]));
          case "load": {
            const a = value(c.addr);
            return set([[c.lhs.name, a === undefined ? undefined : s.mem.get(a)]]);
          }
          case "store": {
            const a = value(c.addr);
            const v = value(c.rhs);
            const mem = new Map(a === undefined ? [] : s.mem);
            if (a !== undefined) v === undefined ? mem.delete(a) : mem.set(a, v);
            return { vars: s.vars, mem };
          }
          case "pos":
          case "neg": {
            const v = value(c.e);
            if (v !== undefined) return (v !== 0) === (c.k === "pos") ? s : null;
            const eq = c.e.k === "bin" && c.e.op === (c.k === "pos" ? "==" : "!=") ? c.e : null;
            if (eq?.l.k === "id") return set([[eq.l.name, value(eq.r) ?? s.vars.get(eq.l.name)]]);
            if (eq?.r.k === "id") return set([[eq.r.name, value(eq.l) ?? s.vars.get(eq.r.name)]]);
            return s;
          }
        }
      },
      show: (s) => {
        if (!s) return [{ value: "⊥ (unreachable)" }];
        return [
          ...all.map((v) => ({ key: v, value: String(s.vars.get(v) ?? "⊤"), trivial: !s.vars.has(v) })),
          ...[...s.mem].sort(([a], [b]) => a - b).map(([a, v]) => ({ key: `M[${a}]`, value: String(v) })),
        ];
      },
      constraint: ({ cmd: c }, x) => valueConstraint(c, x, "D"),
    };
  },
};

function valueConstraint(c: Command, x: string, sym: string): string {
  switch (c.k) {
    case "skip":
      return x;
    case "call":
      return "⊤";
    case "assign":
      return `${x} ⊕ {${c.lhs.name} ↦ ⟦${show(c.rhs)}⟧♯}`;
    case "par":
      return `${x} ⊕ {${c.assigns.map((a) => `${a.lhs.name} ↦ ⟦${show(a.rhs)}⟧♯`).join(", ")}}`;
    case "load":
      return `${x} ⊕ {${c.lhs.name} ↦ ${sym === "D" ? `M♯[${show(c.addr)}]` : "⊤"}}`;
    case "store":
      return sym === "D" ? `${x} ⊕ {M[${show(c.addr)}] ↦ ⟦${show(c.rhs)}⟧♯}` : x;
    case "pos":
      return `(${show(c.e)} is surely 0 ? ⊥ : ${x} where ${show(c.e)})`;
    case "neg":
      return `(${show(c.e)} is surely not 0 ? ⊥ : ${x} where not ${show(c.e)})`;
  }
}

// ---- intervals ----

export type Interval = readonly [number, number];
const TOP: Interval = [-Infinity, Infinity];
const isTop = (i: Interval) => i[0] === -Infinity && i[1] === Infinity;
/** Missing variables are ⊤; `null` is ⊥. */
export type Intervals = ReadonlyMap<string, Interval> | null;

const bounds = (...xs: number[]): Interval => [Math.min(...xs) + 0, Math.max(...xs) + 0];
const times = (a: number, b: number) => (a === 0 || b === 0 ? 0 : a * b);
const mayBeZero = (i: Interval) => i[0] <= 0 && i[1] >= 0;
const isZero = (i: Interval) => i[0] === 0 && i[1] === 0;
const truth = (yes: boolean, no: boolean): Interval => (yes ? [1, 1] : no ? [0, 0] : [0, 1]);

export function intervalOf(e: Expr, s: NonNullable<Intervals>): Interval {
  switch (e.k) {
    case "const":
      return [e.v, e.v];
    case "id":
      return s.get(e.name) ?? TOP;
    case "mem":
      return TOP;
    case "un": {
      const x = intervalOf(e.e, s);
      return e.op === "-" ? [0 - x[1], 0 - x[0]] : truth(isZero(x), !mayBeZero(x));
    }
    case "bin": {
      const a = intervalOf(e.l, s);
      const b = intervalOf(e.r, s);
      const [l1, u1] = a;
      const [l2, u2] = b;
      switch (e.op) {
        case "+": return [l1 + l2, u1 + u2];
        case "-": return [l1 - u2, u1 - l2];
        case "*": return bounds(times(l1, l2), times(l1, u2), times(u1, l2), times(u1, u2));
        case "/": {
          if (mayBeZero(b)) return TOP;
          const q = (x: number, y: number) => (Number.isFinite(y) ? Math.trunc(x / y) : Number.isFinite(x) ? 0 : Math.sign(x) * Math.sign(y) * Infinity);
          return bounds(q(l1, l2), q(l1, u2), q(u1, l2), q(u1, u2), ...(Number.isFinite(l2) && Number.isFinite(u2) ? [] : [0]));
        }
        case "%": {
          if (l1 === u1 && l2 === u2 && l2 !== 0) return [(l1 % l2) + 0, (l1 % l2) + 0];
          const m = Math.max(Math.abs(l2), Math.abs(u2)) - 1; // the result takes the sign of the dividend
          if (m < 0) return TOP;
          return [l1 >= 0 ? 0 : Math.max(l1, -m), u1 <= 0 ? 0 : Math.min(u1, m)];
        }
        case "<": return truth(u1 < l2, l1 >= u2);
        case "<=": return truth(u1 <= l2, l1 > u2);
        case ">": return truth(l1 > u2, u1 <= l2);
        case ">=": return truth(l1 >= u2, u1 < l2);
        case "==": return truth(l1 === u1 && l2 === u2 && l1 === l2, u1 < l2 || u2 < l1);
        case "!=": return truth(u1 < l2 || u2 < l1, l1 === u1 && l2 === u2 && l1 === l2);
        case "&&": return truth(!mayBeZero(a) && !mayBeZero(b), isZero(a) || isZero(b));
        case "||": return truth(!mayBeZero(a) || !mayBeZero(b), isZero(a) && isZero(b));
      }
      throw new Error(`Unknown operator ${e.op}`);
    }
  }
}

const NEGATED: Record<string, string> = { "<": ">=", "<=": ">", ">": "<=", ">=": "<", "==": "!=", "!=": "==" };
const FLIPPED: Record<string, string> = { "<": ">", "<=": ">=", ">": "<", ">=": "<=", "==": "==", "!=": "!=" };

/** The part of `s` in which `e` is non-zero (`holds`) or zero. */
export function assume(e: Expr, holds: boolean, s: Intervals): Intervals {
  if (!s) return null;
  const v = intervalOf(e, s);
  if (holds ? isZero(v) : !mayBeZero(v)) return null;
  if (e.k === "un" && e.op === "!") return assume(e.e, !holds, s);
  if (e.k === "id") return assume({ k: "bin", op: "!=", l: e, r: { k: "const", v: 0 } }, holds, s);
  if (e.k !== "bin") return s;
  if ((e.op === "&&" && holds) || (e.op === "||" && !holds)) return assume(e.r, holds, assume(e.l, holds, s));
  if (!NEGATED[e.op]) return s;
  const op = holds ? e.op : NEGATED[e.op]!;
  const right = refine(e.l, op, e.r, s);
  return right && refine(e.r, FLIPPED[op]!, e.l, right);
}

function refine(x: Expr, op: string, other: Expr, s: NonNullable<Intervals>): Intervals {
  if (x.k !== "id") return s;
  const [lo, hi] = intervalOf(other, s);
  let [l, u] = s.get(x.name) ?? TOP;
  if (op === "<") u = Math.min(u, hi - 1);
  if (op === "<=") u = Math.min(u, hi);
  if (op === ">") l = Math.max(l, lo + 1);
  if (op === ">=") l = Math.max(l, lo);
  if (op === "==") [l, u] = [Math.max(l, lo), Math.min(u, hi)];
  if (op === "!=" && lo === hi) {
    if (l === lo) l++;
    if (u === lo) u--;
  }
  return l > u ? null : withInterval(s, [[x.name, [l, u]]]);
}

function withInterval(s: NonNullable<Intervals>, pairs: [string, Interval][]): Intervals {
  const next = new Map(s);
  for (const [k, v] of pairs) isTop(v) ? next.delete(k) : next.set(k, v);
  return next;
}

export const showInterval = (i: Interval): string => {
  if (isTop(i)) return "⊤";
  const b = (n: number) => (n === Infinity ? "∞" : n === -Infinity ? "-∞" : String(n));
  return `[${b(i[0])}, ${b(i[1])}]`;
};

export const intervalAnalysis: Analysis<Intervals> = {
  id: "intervals", title: "Interval analysis", symbol: "I", direction: "forward", join: "⊔", order: "⊒",
  prepare(cfg) {
    const all = [...cfg.variables()].sort();
    const pointwise = (f: (a: Interval, b: Interval) => Interval) => (a: Intervals, b: Intervals): Intervals => {
      if (!a) return b;
      if (!b) return a;
      return withInterval(new Map(), all.map((v) => [v, f(a.get(v) ?? TOP, b.get(v) ?? TOP)]));
    };
    return {
      bot: null,
      start: () => new Map(),
      join: pointwise((a, b) => [Math.min(a[0], b[0]), Math.max(a[1], b[1])]),
      widen: pointwise((a, b) => [b[0] < a[0] ? -Infinity : a[0], b[1] > a[1] ? Infinity : a[1]]),
      narrow: (a, b) => (b ? pointwise((x, y) => [x[0] === -Infinity ? y[0] : x[0], x[1] === Infinity ? y[1] : x[1]])(a, b) : null),
      eq: (a, b) => {
        if (!a || !b) return a === b;
        return a.size === b.size && [...a].every(([k, v]) => b.get(k)?.[0] === v[0] && b.get(k)?.[1] === v[1]);
      },
      transfer: (s, { cmd: c }) => {
        if (!s) return null;
        switch (c.k) {
          case "skip":
          case "store":
            return s;
          case "call":
            return new Map();
          case "assign":
            return withInterval(s, [[c.lhs.name, intervalOf(c.rhs, s)]]);
          case "par":
            return withInterval(s, c.assigns.map((a) => [a.lhs.name, intervalOf(a.rhs, s)]));
          case "load":
            return withInterval(s, [[c.lhs.name, TOP]]);
          case "pos":
          case "neg":
            return assume(c.e, c.k === "pos", s);
        }
      },
      show: (s) =>
        s ? all.map((v) => ({ key: v, value: showInterval(s.get(v) ?? TOP), trivial: !s.has(v) })) : [{ value: "⊥ (unreachable)" }],
      constraint: ({ cmd: c }, x) => valueConstraint(c, x, "I"),
    };
  },
};
