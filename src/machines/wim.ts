import type { TreeNode } from "../c/parser";
import { SourceError, TokenStream, tokenize } from "../lexer";
import {
  Assembler, Label, MachineError, number, target,
  type Call, type Cell, type CellKind, type CellView, type Compiled, type HeapView, type Instr, type Machine, type OpInfo,
  type Output, type Segment, type View,
} from "./machine";

// ---- syntax ----

type Term =
  | { k: "atom"; name: string }
  | { k: "var"; name: string }
  | { k: "anon" }
  | { k: "struct"; name: string; args: Term[] };
type Goal = { line: number } & (
  | { k: "call"; name: string; args: Term[] }
  | { k: "unify"; l: Term; r: Term }
  | { k: "cut" }
);
type Clause = { line: number; head: { name: string; args: Term[] }; goals: Goal[] };

const NIL = "[]";
const CONS = "[|]";

export function parseProlog(src: string): { clauses: Clause[]; query: Goal[]; queryLine: number } {
  const ts = new TokenStream(tokenize(src, {
    symbols: [":-", "?-", "(", ")", "[", "]", "|", ",", ".", "=", "!"], lineComment: "%", blockComment: ["/*", "*/"],
  }));
  const isVariable = (s: string) => /^[A-Z_]/.test(s);

  function terms(end: string): Term[] {
    const out: Term[] = [];
    do out.push(term());
    while (ts.accept(","));
    ts.expect(end);
    return out;
  }
  function term(): Term {
    const t = ts.next();
    if (t.v === "[") {
      if (ts.accept("]")) return { k: "atom", name: NIL };
      const items = [term()];
      while (ts.accept(",")) items.push(term());
      const tail: Term = ts.accept("|") ? term() : { k: "atom", name: NIL };
      ts.expect("]");
      return items.reduceRight((rest, h) => ({ k: "struct", name: CONS, args: [h, rest] }), tail);
    }
    if (t.v === "_") return { k: "anon" };
    if (t.t === "id" && isVariable(t.v)) return { k: "var", name: t.v };
    if (t.t !== "id" && t.t !== "num") throw new SourceError(`Expected a term but found '${t.v}'`, t.line);
    return ts.accept("(") ? { k: "struct", name: t.v, args: terms(")") } : { k: "atom", name: t.v };
  }
  function goal(): Goal {
    const { line } = ts.peek();
    if (ts.accept("!")) return { k: "cut", line };
    const l = term();
    if (ts.accept("=")) return { k: "unify", l, r: term(), line };
    if (l.k === "atom" && l.name !== NIL && !/^\d/.test(l.name)) return { k: "call", name: l.name, args: [], line };
    if (l.k === "struct" && l.name !== CONS) return { k: "call", name: l.name, args: l.args, line };
    throw new SourceError(`${showTerm(l)} is not a goal`, line);
  }
  function goals(): Goal[] {
    const out = [goal()];
    while (ts.accept(",")) out.push(goal());
    ts.expect(".");
    return out;
  }

  const clauses: Clause[] = [];
  let query: Goal[] | null = null;
  let queryLine = 0;
  while (!ts.done) {
    const { line } = ts.peek();
    if (ts.accept("?-")) {
      if (query) throw new SourceError("Only one query is possible", line);
      query = goals();
      queryLine = line;
      continue;
    }
    const h = goal();
    if (h.k !== "call") throw new SourceError("A clause has to start with a predicate", line);
    clauses.push({ line, head: h, goals: ts.accept(":-") ? goals() : (ts.expect("."), []) });
  }
  if (!query) throw new SourceError("The program needs a query, for example  ?- app(X, Y, [1, 2]).", ts.line);
  return { clauses, query, queryLine };
}

export function showTerm(t: Term): string {
  switch (t.k) {
    case "atom":
    case "var":
      return t.name;
    case "anon":
      return "_";
    case "struct": {
      if (t.name !== CONS) return `${t.name}(${t.args.map(showTerm).join(", ")})`;
      const items: string[] = [];
      let rest: Term = t;
      while (rest.k === "struct" && rest.name === CONS) {
        items.push(showTerm(rest.args[0]!));
        rest = rest.args[1]!;
      }
      return `[${items.join(", ")}${rest.k === "atom" && rest.name === NIL ? "" : ` | ${showTerm(rest)}`}]`;
    }
  }
}
const showGoal = (g: Goal): string =>
  g.k === "cut" ? "!" : g.k === "unify" ? `${showTerm(g.l)} = ${showTerm(g.r)}` : `${g.name}${g.args.length ? `(${g.args.map(showTerm).join(", ")})` : ""}`;

function variables(t: Term, out: Set<string> = new Set()): Set<string> {
  if (t.k === "var") out.add(t.name);
  if (t.k === "struct") for (const a of t.args) variables(a, out);
  return out;
}

// ---- compiler ----

export const WIM_OPS: Record<string, OpInfo> = {
  PUTATOM: { kind: "memory", args: ["atom"], text: ([a]) => `Creates the atom ${a} on the heap` },
  PUTVAR: { kind: "memory", args: ["n"], text: ([n]) => `Creates an unbound variable on the heap and remembers it at FP + ${n}` },
  PUTREF: { kind: "stack", args: ["n"], text: ([n]) => `Follows the variable at FP + ${n} to its current binding and pushes that` },
  PUTANON: { kind: "memory", text: () => "Creates an unbound variable nobody refers to again" },
  PUTSTRUCT: { kind: "memory", args: ["f/n"], text: ([f]) => `Combines the topmost cells into the structure ${f}` },
  BIND: { kind: "unify", text: () => "Binds the variable in the second cell to the term on top and records it in the trail" },
  UNIFY: { kind: "unify", text: () => "Unifies the two topmost terms" },
  UATOM: { kind: "unify", args: ["atom"], text: ([a]) => `Unifies the top with the atom ${a}: matches it, binds an unbound variable to it, or fails` },
  UVAR: { kind: "unify", args: ["n"], text: ([n]) => `First occurrence of a variable: just remembers the top at FP + ${n}` },
  UREF: { kind: "unify", args: ["n"], text: ([n]) => `Unifies the top with the term the variable at FP + ${n} stands for` },
  USTRUCT: { kind: "unify", args: ["f/n", "label"], text: ([f, l]) => `Expects the structure ${f}. If the top is an unbound variable, continues at ${l} to build it. Anything else fails` },
  SON: { kind: "unify", args: ["n"], text: ([n]) => `Pushes argument ${n} of the structure on top` },
  UP: { kind: "unify", args: ["label"], text: ([l]) => `Done with this structure: pops it and continues at ${l}` },
  CHECK: { kind: "unify", args: ["n"], text: ([n]) => `Occurs check: fails if the variable on top appears inside the term at FP + ${n}` },
  POP: { kind: "stack", text: () => "Drops the topmost cell" },
  MARK: { kind: "control", args: ["label"], text: ([l]) => `Reserves the six organisational cells of a frame; success continues at ${l}`, elsewhere: "CMa saves only EP and FP, MaMa saves GP, FP and the return address." },
  CALL: { kind: "control", args: ["p/n"], text: ([p]) => `Calls ${p} with the topmost cells as arguments`, elsewhere: "CMa takes the address from the stack." },
  PUSHENV: { kind: "control", args: ["n"], text: ([n]) => `Sets SP to FP + ${n}: room for all variables of the clause` },
  POPENV: { kind: "control", text: () => "The clause succeeded: continues after the call. The frame is only dropped if no choice point needs it" },
  SETBTP: { kind: "control", text: () => "Creates a choice point: saves HP, TP and BP, then points BP at this frame" },
  DELBTP: { kind: "control", text: () => "Last alternative: removes the choice point" },
  TRY: { kind: "control", args: ["label"], text: ([l]) => `Tries the clause at ${l}. If it fails, execution resumes right after this instruction` },
  SETCUT: { kind: "control", text: () => "Remembers the current choice point, so that a cut knows what to go back to" },
  PRUNE: { kind: "control", text: () => "Cut: forgets every choice point created since this predicate was called" },
  JUMP: { kind: "control", args: ["label"], text: ([l]) => `Continues at ${l}` },
  INIT: { kind: "control", args: ["label"], text: ([l]) => `Sets up the bottom frame; once everything has failed, execution ends at ${l}` },
  HALT: { kind: "control", args: ["n"], text: ([n]) => `The query succeeded: reports the bindings of its ${n} variable${n === "1" ? "" : "s"}, then fails on purpose to look for more solutions`, elsewhere: "CMa and MaMa stop here." },
  NO: { kind: "control", text: () => "No alternatives left: the search is over" },
};

type Predicate = { key: string; name: string; arity: number; label: Label; clauses: Clause[] };

export function compileWiM(src: string): Compiled {
  const { clauses, query, queryLine } = parseProlog(src);
  const asm = new Assembler();
  const emit = (op: string, args: Instr["args"] = [], what?: string) => asm.emit(op, args, what);

  const predicates = new Map<string, Predicate>();
  for (const c of clauses) {
    const key = `${c.head.name}/${c.head.args.length}`;
    let p = predicates.get(key);
    if (!p) predicates.set(key, (p = { key, name: c.head.name, arity: c.head.args.length, label: new Label(key), clauses: [] }));
    p.clauses.push(c);
  }

  /** Compiles the goals of one clause. `known` holds the variables that already refer to a term. */
  const body = (goals: Goal[], address: ReadonlyMap<string, number>, known: Set<string>) => {
    const build = (t: Term): void => {
      const what = showTerm(t);
      switch (t.k) {
        case "atom": emit("PUTATOM", [t.name], what); break;
        case "anon": emit("PUTANON", [], "_"); break;
        case "var":
          emit(known.has(t.name) ? "PUTREF" : "PUTVAR", [address.get(t.name)!], what);
          known.add(t.name);
          break;
        case "struct":
          t.args.forEach(build);
          emit("PUTSTRUCT", [`${t.name}/${t.args.length}`], what);
          break;
      }
    };
    const unify = (t: Term): void => {
      switch (t.k) {
        case "atom": emit("UATOM", [t.name]); break;
        case "anon": emit("POP"); break;
        case "var":
          emit(known.has(t.name) ? "UREF" : "UVAR", [address.get(t.name)!]);
          known.add(t.name);
          break;
        case "struct": {
          const make = new Label("_build");
          const end = new Label("_done");
          const before = new Set(known);
          emit("USTRUCT", [`${t.name}/${t.args.length}`, make]);
          t.args.forEach((a, i) => {
            emit("SON", [i + 1], `argument ${i + 1}: ${showTerm(a)}`);
            unify(a);
          });
          emit("UP", [end]);
          asm.place(make);
          // the other branch has not seen the variables bound above
          for (const x of [...known]) if (!before.has(x)) known.delete(x);
          for (const x of variables(t)) if (known.has(x)) emit("CHECK", [address.get(x)!]);
          build(t);
          emit("BIND");
          asm.place(end);
        }
      }
    };

    for (const g of goals) {
      asm.at(g.line, () => {
        if (g.k === "cut") {
          emit("PRUNE");
          emit("PUSHENV", [address.size]);
        } else if (g.k === "call") {
          const p = predicates.get(`${g.name}/${g.args.length}`);
          if (!p) throw new SourceError(`Unknown predicate ${g.name}/${g.args.length}`, g.line);
          const back = new Label("_ret");
          emit("MARK", [back]);
          g.args.forEach(build);
          emit("CALL", [p.label], showGoal(g));
          asm.place(back);
        } else {
          const [l, r] = g.l.k !== "var" && g.r.k === "var" ? [g.r, g.l] : [g.l, g.r];
          if (l.k === "var" && !known.has(l.name) && !variables(r).has(l.name)) {
            build(l);
            build(r);
            emit("BIND");
          } else if (l.k === "var") {
            if (!known.has(l.name)) {
              build(l);
              emit("POP");
            }
            build(l);
            unify(r);
          } else {
            build(l);
            build(r);
            emit("UNIFY");
          }
        }
      });
    }
  };
  const addresses = (goals: Goal[], first: string[]): Map<string, number> => {
    const names = new Set(first);
    for (const g of goals) {
      if (g.k === "call") g.args.forEach((a) => variables(a, names));
      if (g.k === "unify") variables(g.r, variables(g.l, names));
    }
    return new Map([...names].map((n, i) => [n, i + 1]));
  };

  const clause = (c: Clause) => asm.at(c.line, () => {
    // p(t) :- …  becomes  p(X) :- X = t, …
    const params: string[] = [];
    const extra: Goal[] = [];
    c.head.args.forEach((t, i) => {
      if (t.k === "var" && !params.includes(t.name)) params.push(t.name);
      else {
        const name = `arg ${i + 1}`;
        params.push(name);
        if (t.k !== "anon") extra.push({ k: "unify", l: { k: "var", name }, r: t, line: c.line });
      }
    });
    const goals = [...extra, ...c.goals];
    const env = addresses(goals, params);
    asm.scope = env;
    emit("PUSHENV", [env.size]);
    body(goals, env, new Set(params));
    emit("POPENV");
    asm.scope = undefined;
  });

  const no = new Label("no");
  asm.line = queryLine;
  if (query.some((g) => g.k === "cut")) throw new SourceError("A cut only makes sense inside a clause", queryLine);
  const env = addresses(query, []);
  const shown = [...env.keys()].filter((n) => !n.startsWith("_"));
  asm.scope = env;
  emit("INIT", [no]);
  emit("PUSHENV", [env.size]);
  body(query, env, new Set());
  emit("HALT", [env.size]);
  asm.scope = undefined;
  asm.place(no);
  emit("NO");

  for (const p of predicates.values()) {
    asm.line = p.clauses[0]!.line;
    asm.place(p.label);
    if (p.clauses.length === 1) {
      if (p.clauses[0]!.goals.some((g) => g.k === "cut")) emit("SETCUT");
      clause(p.clauses[0]!);
      continue;
    }
    const labels = p.clauses.map((_, i) => new Label(`${p.name}.${i + 1}`));
    emit("SETBTP");
    p.clauses.slice(0, -1).forEach((c, i) => asm.at(c.line, () => emit("TRY", [labels[i]!])));
    asm.at(p.clauses.at(-1)!.line, () => {
      emit("DELBTP");
      emit("JUMP", [labels.at(-1)!]);
    });
    p.clauses.forEach((c, i) => {
      asm.place(labels[i]!);
      clause(c);
    });
  }

  const node = (label: string, line: number, ...children: TreeNode[]): TreeNode => ({ label, line, children });
  const term = (t: Term, line: number): TreeNode =>
    t.k === "struct" ? node(`Structure ${t.name}/${t.args.length}`, line, ...t.args.map((a) => term(a, line)))
    : node(`${t.k === "atom" ? "Atom" : "Variable"} ${showTerm(t)}`, line);
  const goal = (g: Goal): TreeNode =>
    g.k === "cut" ? node("Cut", g.line)
    : g.k === "unify" ? node("Unify", g.line, term(g.l, g.line), term(g.r, g.line))
    : node(`Goal ${g.name}/${g.args.length}`, g.line, ...g.args.map((a) => term(a, g.line)));

  return {
    tree: node("Program", 1,
      ...[...predicates.values()].map((p) => node(`Predicate ${p.key}`, p.clauses[0]!.line, ...p.clauses.map((c) =>
        node(`Clause ${c.head.name}`, c.line, ...c.head.args.map((a) => term(a, c.line)), ...c.goals.map(goal))))),
      node("Query", queryLine, ...query.map(goal))),
    code: asm.code,
    labels: asm.labels,
    start: () => new WiM(asm.code, [...env].filter(([n]) => shown.includes(n))),
    result: (m) => {
      const solutions = m.output.filter((o) => o.kind === "solution");
      const n = solutions.length;
      return { title: n ? `${n} solution${n === 1 ? "" : "s"}` : "No solution", value: n ? solutions.map((s) => s.text).join("\n") : "No" };
    },
  };
}

// ---- machine ----

type Obj = { tag: "A"; name: string } | { tag: "R"; ref: number } | { tag: "S"; name: string; n: number };
type Frame = { call: Call | null; title: string; arity: number; /** Variables of the clause being tried. */ scope?: ReadonlyMap<string, number> };

/** Bottom frame: six organisational cells, FP on the last. */
const BASE = 5;
const ORG = ["success continues at", "saved FP", "saved HP", "saved TP", "saved BP", "failure continues at"];

class WiM implements Machine {
  pc = 0;
  now = 0;
  halted = false;
  active: Call | null = null;
  returned: Machine["returned"] = null;
  output: Output[] = [];
  events: string[] = [];
  /** Cells above SP are stale. Undefined ones were reserved but never written. */
  stack: (Cell | undefined)[] = [];
  heap: { o: Obj; at: number }[] = [];
  trail: number[] = [];
  sp = -1;
  fp = -1;
  bp = -1;
  frames = new Map<number, Frame>();

  constructor(readonly code: Instr[], readonly query: [string, number][]) {}

  clone(): WiM {
    const c = new WiM(this.code, this.query);
    Object.assign(c, this, {
      stack: [...this.stack], heap: [...this.heap], trail: [...this.trail], frames: new Map(this.frames), output: [...this.output],
    });
    return c;
  }

  private set(a: number, v: number, k: CellKind, what?: string): void {
    this.stack[a] = { v, k, what, at: this.now };
  }
  private push(v: number, k: CellKind, what?: string): void {
    this.set(++this.sp, v, k, what);
    if (this.sp > 100_000) throw new MachineError("Stack overflow");
  }
  private s(a: number): number {
    return this.stack[a]!.v!;
  }
  private create(o: Obj): number {
    this.heap.push({ o, at: this.now });
    return this.heap.length - 1;
  }
  private fresh(): number {
    return this.create({ tag: "R", ref: this.heap.length });
  }
  private deref(a: number, log = true): number {
    for (;;) {
      const o = this.heap[a]!.o;
      if (o.tag !== "R" || o.ref === a) return a;
      if (log) this.events.push(`Follow reference ${a} → ${o.ref}`);
      a = o.ref;
    }
  }
  private bind(variable: number, to: number): void {
    this.events.push(`Bind variable ${variable} to ${this.describe(to)}`);
    this.heap[variable] = { o: { tag: "R", ref: to }, at: this.now };
    // younger variables vanish on backtracking anyway
    if (variable < this.s(this.bp - 2)) {
      this.trail.push(variable);
      this.events.push(`Variable ${variable} is older than the choice point: record it in the trail`);
    }
  }
  /** Address and shape of a heap object. Does not follow references, so it is safe while they are being changed. */
  private describe(a: number): string {
    const o = this.heap[a]!.o;
    return `${a} (${o.tag === "A" ? o.name : o.tag === "S" ? `${o.name}/${o.n}` : "variable"})`;
  }
  private occurs(variable: number, term: number): boolean {
    const work = [term];
    while (work.length) {
      const a = this.deref(work.pop()!, false);
      if (a === variable) {
        this.events.push(`Variable ${variable} occurs inside the term it should be bound to`);
        return true;
      }
      const o = this.heap[a]!.o;
      if (o.tag === "S") for (let i = 1; i <= o.n; i++) work.push(a + i);
    }
    return false;
  }

  private unify(first: number, second: number): boolean {
    const work: [number, number][] = [[first, second]];
    while (work.length) {
      const [u, v] = work.pop()!.map((x) => this.deref(x)) as [number, number];
      if (u === v) {
        this.events.push(`Both sides are ${this.describe(u)} already`);
        continue;
      }
      this.events.push(`Unify ${this.describe(u)} with ${this.describe(v)}`);
      const a = this.heap[u]!.o;
      const b = this.heap[v]!.o;
      if (a.tag === "R" && b.tag === "R") this.bind(Math.max(u, v), Math.min(u, v));
      else if (a.tag === "R" || b.tag === "R") {
        const [x, t] = a.tag === "R" ? [u, v] : [v, u];
        if (this.occurs(x, t)) return false;
        this.bind(x, t);
      } else if (a.tag === "S" && b.tag === "S" && a.name === b.name && a.n === b.n) {
        for (let i = a.n; i > 0; i--) work.push([u + i, v + i]);
      } else if (!(a.tag === "A" && b.tag === "A" && a.name === b.name)) return false;
    }
    return true;
  }

  private fail(why: string): void {
    this.events.push(`${why}: fail`);
    this.backtrack();
  }
  private backtrack(): void {
    this.events.push(`Go back to the choice point at FP = ${this.bp}`);
    this.fp = this.bp;
    const tp = this.s(this.fp - 3);
    while (this.trail.length > tp + 1) {
      const u = this.trail.pop()!;
      this.events.push(`Trail: variable ${u} becomes unbound again`);
      this.heap[u] = { o: { tag: "R", ref: u }, at: this.now };
    }
    // only now: after a cut the trail may still list variables above the restored heap top
    const hp = this.s(this.fp - 2);
    if (hp < this.heap.length) this.events.push(`Discard heap cells ${hp} to ${this.heap.length - 1}`);
    this.heap.length = hp;
    this.pc = this.s(this.fp - 5);
    this.sp = this.fp;
    this.active = this.frames.get(this.fp)?.call ?? null;
  }

  show(a: number, depth = 0): string {
    if (depth > 60) return "…";
    const at = this.deref(a, false);
    const o = this.heap[at]!.o;
    if (o.tag === "A") return o.name;
    if (o.tag === "R") return `_${at}`;
    if (o.name !== CONS) return `${o.name}(${Array.from({ length: o.n }, (_, i) => this.show(at + 1 + i, depth + 1)).join(", ")})`;
    const items: string[] = [];
    let rest = at;
    for (;;) {
      const c = this.heap[rest]!.o;
      if (c.tag !== "S" || c.name !== CONS || items.length > 60) break;
      items.push(this.show(rest + 1, depth + 1));
      rest = this.deref(rest + 2, false);
    }
    const end = this.heap[rest]!.o;
    return `[${items.join(", ")}${end.tag === "A" && end.name === NIL ? "" : ` | ${this.show(rest, depth + 1)}`}]`;
  }

  step(): void {
    const i = this.code[this.pc++]!;
    this.events = [];
    const w = i.what;
    const top = () => this.s(this.sp);
    switch (i.op) {
      case "PUTATOM": this.push(this.create({ tag: "A", name: i.args[0] as string }), "heap", w); break;
      case "PUTVAR": {
        const a = this.fresh();
        this.push(a, "heap", w);
        this.set(this.fp + number(i), a, "heap");
        break;
      }
      case "PUTREF": this.push(this.deref(this.s(this.fp + number(i))), "heap", w); break;
      case "PUTANON": this.push(this.fresh(), "heap", w); break;
      case "PUTSTRUCT": {
        const f = i.args[0] as string;
        const slash = f.lastIndexOf("/");
        const n = Number(f.slice(slash + 1));
        const a = this.create({ tag: "S", name: f.slice(0, slash), n });
        for (let k = 0; k < n; k++) this.create({ tag: "R", ref: this.s(this.sp - n + 1 + k) });
        this.sp -= n;
        this.push(a, "heap", w);
        break;
      }
      case "BIND": {
        const t = top();
        this.sp -= 2;
        this.bind(this.s(this.sp + 1), t);
        break;
      }
      case "UNIFY": {
        this.sp -= 2;
        if (!this.unify(this.s(this.sp + 1), this.s(this.sp + 2))) this.fail("The terms do not match");
        break;
      }
      case "UATOM": {
        const a = this.deref(this.s(this.sp--));
        const o = this.heap[a]!.o;
        if (o.tag === "R") this.bind(a, this.create({ tag: "A", name: i.args[0] as string }));
        else if (o.tag !== "A" || o.name !== i.args[0]) this.fail(`${this.describe(a)} is not the atom ${i.args[0]}`);
        else this.events.push(`${this.describe(a)} matches`);
        break;
      }
      case "UVAR": this.set(this.fp + number(i), this.s(this.sp--), "heap"); break;
      case "UREF":
        if (!this.unify(this.s(this.sp--), this.s(this.fp + number(i)))) this.fail("The terms do not match");
        break;
      case "USTRUCT": {
        const o = this.heap[this.deref(top())]!.o;
        if (o.tag === "R") this.pc = target(i, 1);
        else if (o.tag !== "S" || `${o.name}/${o.n}` !== i.args[0]) this.fail(`Expected ${i.args[0]}, found ${o.tag === "A" ? o.name : `${(o as { name: string }).name}`}`);
        break;
      }
      case "SON": this.push(this.deref(this.deref(top()) + number(i)), "heap", w); break;
      case "UP":
        this.sp--;
        this.pc = target(i);
        break;
      case "CHECK":
        if (this.occurs(this.deref(top()), this.s(this.fp + number(i)))) this.backtrack();
        break;
      case "POP": this.sp--; break;
      case "JUMP": this.pc = target(i); break;
      case "MARK": {
        // the first four cells are only filled if the predicate needs a choice point
        for (let k = 1; k <= 4; k++) this.stack[this.sp + k] = undefined;
        this.sp += 6;
        this.set(this.sp - 1, this.fp, "stack");
        this.set(this.sp, target(i), "code");
        this.frames.set(this.sp, { call: null, title: "preparing a call", arity: 0 });
        break;
      }
      case "CALL": {
        const l = i.args[0] as Label;
        const n = Number(l.name.slice(l.name.lastIndexOf("/") + 1));
        const args = Array.from({ length: n }, (_, k) => this.show(this.s(this.sp - n + 1 + k)));
        this.fp = this.sp - n;
        const name = l.name.slice(0, l.name.lastIndexOf("/"));
        const title = args.length ? `${name}(${args.join(", ")})` : name;
        this.active = { id: this.now, parent: this.active, depth: (this.active?.depth ?? 0) + 1, title, line: i.line };
        this.frames.set(this.fp, { call: this.active, title, arity: n });
        this.pc = l.at;
        break;
      }
      case "PUSHENV":
        this.sp = this.fp + number(i);
        this.frames.set(this.fp, { ...this.frames.get(this.fp)!, scope: i.scope });
        break;
      case "POPENV": {
        const call = this.frames.get(this.fp)!.call!;
        if (this.fp > this.bp) this.sp = this.fp - 6;
        this.pc = this.s(this.fp);
        this.fp = this.s(this.fp - 1);
        this.returned = { call: call.id, text: "yes" };
        this.active = call.parent;
        break;
      }
      case "SETBTP":
      case "SETCUT":
        if (i.op === "SETBTP") {
          this.set(this.fp - 2, this.heap.length, "heap");
          this.set(this.fp - 3, this.trail.length - 1, "int");
        }
        this.set(this.fp - 4, this.bp, "stack");
        if (i.op === "SETBTP") this.bp = this.fp;
        break;
      case "DELBTP":
      case "PRUNE": this.bp = this.s(this.fp - 4); break;
      case "TRY":
        this.set(this.fp - 5, this.pc, "code");
        this.pc = target(i);
        break;
      case "INIT":
        this.fp = this.bp = this.sp = BASE;
        this.set(BASE - 5, target(i), "code");
        this.set(BASE - 4, -1, "stack");
        this.set(BASE - 3, -1, "int");
        this.set(BASE - 2, 0, "heap");
        this.stack[BASE - 1] = this.stack[BASE] = undefined;
        this.frames.set(BASE, { call: null, title: "Query", arity: 0 });
        break;
      case "HALT": {
        const text = this.query.map(([n, a]) => `${n} = ${this.stack[this.fp + a] ? this.show(this.s(this.fp + a)) : "_"}`).join(", ") || "Yes";
        this.output.push({ step: this.now, text, kind: "solution" });
        this.backtrack();
        break;
      }
      case "NO":
        this.output.push({ step: this.now, text: this.output.length ? "No more solutions" : "No", kind: "end" });
        this.halted = true;
        break;
      default:
        throw new Error(`Unknown instruction ${i.op}`);
    }
    this.now++;
  }

  view(): View {
    const live = new Map([...this.frames].filter(([fp]) => fp <= this.sp && fp > BASE).sort(([a], [b]) => a - b));
    const chain = new Set<number>();
    for (let f = this.fp; f > BASE; f = this.s(f - 1)) chain.add(f);

    const names = new Map<number, string>();
    for (const [fp, f] of [...live, [BASE, this.frames.get(BASE)] as const]) for (const [n, i] of f?.scope ?? []) names.set(fp + i, n);
    const cell = (addr: number, fp: number): CellView => {
      const c = this.stack[addr];
      const org = addr <= fp ? ORG[fp - addr]! : undefined;
      if (!c) return { v: undefined, k: "none", at: -1, addr, text: org ? "unused" : "?", label: org ?? names.get(addr) ?? "", role: org ? "org" : names.has(addr) ? "local" : "temp" };
      const text = c.k === "code" ? `#${c.v}` : c.v === -1 && c.k !== "int" ? "none" : String(c.v);
      if (org) return { ...c, addr, text, label: org, role: "org" };
      const name = names.get(addr);
      return { ...c, addr, text, label: name ?? c.what ?? "", role: !name ? "temp" : addr <= fp + (this.frames.get(fp)?.arity ?? 0) ? "arg" : "local" };
    };

    const bounds: { fp: number; frame: Frame | null }[] = [{ fp: BASE, frame: null }, ...[...live].map(([fp, frame]) => ({ fp, frame }))];
    const segments: Segment[] = this.sp < BASE ? [] : bounds.map(({ fp, frame }, n) => {
      const end = bounds[n + 1] ? bounds[n + 1]!.fp - 5 : this.sp + 1;
      const cells = Array.from({ length: Math.max(0, end - fp + 5) }, (_, k) => cell(fp - 5 + k, fp));
      const state = !frame ? "base" : fp === this.fp ? "active" : chain.has(fp) ? "waiting" : frame.call ? "kept" : "building";
      return { key: `f${fp}-${frame?.call?.id ?? "x"}`, title: frame?.title ?? "Query", call: frame?.call?.id, state, cells };
    });

    const pointers = new Map<number, string[]>();
    const reachable = new Set<number>();
    const reach = (from: number) => {
      const work = [from];
      while (work.length) {
        const a = work.pop()!;
        if (reachable.has(a) || !this.heap[a]) continue;
        reachable.add(a);
        const o = this.heap[a].o;
        if (o.tag === "R") work.push(o.ref);
        if (o.tag === "S") for (let i = 1; i <= o.n; i++) work.push(a + i);
      }
    };
    for (const c of segments.flatMap((s) => s.cells)) {
      if (c.k !== "heap" || c.v === undefined || c.role === "org") continue;
      reach(c.v);
      if (c.role === "local" || c.role === "arg") pointers.set(c.v, [...new Set([...(pointers.get(c.v) ?? []), c.label])]);
    }
    const heap: HeapView[] = [];
    for (let a = 0; a < this.heap.length; a++) {
      const { o, at } = this.heap[a]!;
      const base = { addr: a, tag: o.tag, text: this.show(a), names: pointers.get(a) ?? [], garbage: !reachable.has(a), at };
      if (o.tag === "S") {
        const fields = Array.from({ length: o.n }, (_, i) => {
          const c = this.heap[a + 1 + i]!;
          const ref = (c.o as Extract<Obj, { tag: "R" }>).ref;
          return { name: String(i + 1), text: this.show(ref), kind: "heap" as const, target: ref, at: c.at };
        });
        heap.push({ ...base, fields });
        a += o.n;
      } else if (o.tag === "R") {
        heap.push({ ...base, fields: [{ name: "", text: o.ref === a ? "unbound" : `→ ${this.show(o.ref)}`, kind: "heap", target: o.ref === a ? undefined : o.ref, at }] });
      } else heap.push({ ...base, fields: [] });
    }
    return {
      segments, heap,
      trail: this.trail.map((addr) => ({ addr, text: this.show(addr) })),
      registers: [
        { name: "PC", value: String(this.pc), hint: "next instruction" },
        { name: "SP", value: String(this.sp), hint: "topmost stack cell" },
        { name: "FP", value: String(this.fp), hint: "current frame: saved registers up to here, variables above" },
        { name: "BP", value: String(this.bp), hint: "frame of the newest choice point, where failure continues" },
        { name: "HP", value: String(this.heap.length), hint: "next free heap cell" },
        { name: "TP", value: String(this.trail.length - 1), hint: "topmost trail entry" },
      ],
    };
  }
}
