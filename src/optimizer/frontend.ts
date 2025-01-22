import type { CExpr, CProgram, CStmt } from "../c/ast";
import { SourceError } from "../lexer";
import { CFG, SKIP, id, num, type Command, type Expr, type Node } from "./ir";

/**
 * Lowers the C program to one graph per function. Variables live in a single flat namespace, as in the lecture, so
 * redeclaring a global inside a function assigns the global. Memory is the array `M`; reads nested inside an
 * expression are pulled out into their own load.
 */
export function buildCFG(program: CProgram): CFG {
  const cfg = new CFG();
  for (const g of program.globals) {
    if (g.type.k === "ptr" || g.type.k === "struct") throw new SourceError("The optimizer only knows int variables and the memory array M", g.line);
    if (g.name !== "M") cfg.globals.add(g.name);
  }

  for (const fn of program.functions) {
    const locals = new Set<string>(fn.params.map((p) => p.name));
    cfg.locals.set(fn.name, locals);
    const start: Node = { ...cfg.fresh(`${fn.name}_entry`), start: fn.name };
    const exit: Node = { ...cfg.fresh(`${fn.name}_exit`), end: fn.name };
    type Jumps = { brk: Node; cont: Node } | null;

    const emit = (from: Node, kind: string, cmd: Command, line: number): Node => {
      const to = cfg.fresh(kind);
      cfg.add(from, to, cmd, line);
      return to;
    };

    /** Emits the loads an expression needs, starting at `at`, and returns the memory-free rest. */
    const lower = (e: CExpr, at: Node): [Expr, Node] => {
      switch (e.k) {
        case "num":
          return [num(e.v), at];
        case "id":
          if (e.name === "M") throw new SourceError("M can only be used as M[address]", e.line);
          return [id(e.name), at];
        case "un": {
          if (e.op === "*" || e.op === "&") throw new SourceError("Pointers are not supported here; use M[address]", e.line);
          const [x, n] = lower(e.e, at);
          return [x.k === "const" && e.op === "-" ? num(0 - x.v) : { k: "un", op: e.op, e: x }, n];
        }
        case "bin": {
          const [l, n1] = lower(e.l, at);
          const [r, n2] = lower(e.r, n1);
          return [{ k: "bin", op: e.op, l, r }, n2];
        }
        case "index": {
          const [addr, n] = memoryAddress(e, at);
          const tmp = id(cfg.fresh("m").name);
          locals.add(tmp.name);
          return [tmp, emit(n, "load", { k: "load", lhs: tmp, addr }, e.line)];
        }
        case "assign":
          throw new SourceError("Assignments must be statements of their own", e.line);
        case "sizeof":
        case "cast":
          throw new SourceError("Only int values are supported here", e.line);
        case "member":
          throw new SourceError("Structs are not supported here", e.line);
        case "call":
          throw new SourceError(`Call '${e.fn}()' must be a statement; return values travel through global variables`, e.line);
      }
    };

    const memoryAddress = (e: Extract<CExpr, { k: "index" }>, at: Node): [Expr, Node] => {
      if (e.a.k !== "id" || e.a.name !== "M") throw new SourceError("The only array is the memory M; write M[A + i] for A[i]", e.line);
      return lower(e.i, at);
    };

    const assign = (name: string, e: CExpr, at: Node, line: number): Node => {
      if (e.k === "index") {
        const [addr, n] = memoryAddress(e, at);
        return emit(n, "load", { k: "load", lhs: id(name), addr }, line);
      }
      const [rhs, n] = lower(e, at);
      return emit(n, "stmt", { k: "assign", lhs: id(name), rhs }, line);
    };

    const branch = (c: CExpr, at: Node, yes: Node, no: Node): void => {
      const [e, n] = lower(c, at);
      cfg.add(n, yes, { k: "pos", e }, c.line);
      cfg.add(n, no, { k: "neg", e }, c.line);
    };

    const jump = (from: Node | null, to: Node, line: number): void => {
      if (from) cfg.add(from, to, SKIP, line);
    };

    /** Returns the node reached after the statement, or null if control never gets there. */
    const stmt = (s: CStmt, at: Node, jumps: Jumps): Node | null => {
      switch (s.k) {
        case "block": {
          let cur: Node | null = at;
          for (const x of s.body) {
            if (!cur) break;
            cur = stmt(x, cur, jumps);
          }
          return cur;
        }
        case "decl":
          if (s.type.k !== "int") throw new SourceError("Local variables must be ints here", s.line);
          if (!cfg.globals.has(s.name)) locals.add(s.name);
          return s.init ? assign(s.name, s.init, at, s.line) : at;
        case "empty":
          return emit(at, "skip", { k: "skip", keep: true }, s.line);
        case "expr": {
          const e = s.e;
          if (e.k === "call") {
            if (!program.functions.some((f) => f.name === e.fn)) throw new SourceError(`Unknown function '${e.fn}'`, e.line);
            if (e.fn === "main") throw new SourceError("main() cannot be called", e.line);
            if (e.args.length) throw new SourceError("Functions take no arguments here; pass values through globals", e.line);
            return emit(at, "stmt", { k: "call", fn: e.fn }, s.line);
          }
          if (e.k !== "assign") throw new SourceError("This statement has no effect", s.line);
          if (e.l.k === "id") {
            if (e.l.name === "M") throw new SourceError("M can only be used as M[address]", s.line);
            return assign(e.l.name, e.r, at, s.line);
          }
          if (e.l.k !== "index") throw new SourceError("Can only assign to a variable or to M[address]", s.line);
          const [addr, n1] = memoryAddress(e.l, at);
          const [rhs, n2] = lower(e.r, n1);
          return emit(n2, "store", { k: "store", addr, rhs }, s.line);
        }
        case "if": {
          const yes = cfg.fresh("if_true");
          const no = cfg.fresh("if_false");
          const join = cfg.fresh("skip");
          branch(s.c, at, yes, no);
          const a = stmt(s.then, yes, jumps);
          const b = s.else ? stmt(s.else, no, jumps) : no;
          jump(a, join, s.line);
          jump(b, join, s.line);
          return a || b ? join : null;
        }
        case "while":
        case "for": {
          let head = at;
          if (s.k === "for" && s.init) head = stmt(s.init, at, null)!;
          // a separate head keeps the loop from swallowing whatever else ends in `head`
          const top = emit(head, "loop", SKIP, s.line);
          const body = cfg.fresh("body");
          const after = cfg.fresh("after");
          const cont = s.k === "for" && s.step ? cfg.fresh("step") : top;
          if (s.c) branch(s.c, top, body, after);
          else jump(top, body, s.line);
          jump(stmt(s.body, body, { brk: after, cont }), cont, s.line);
          if (s.k === "for" && s.step && cfg.in(cont).length) {
            jump(stmt({ k: "expr", e: s.step, line: s.step.line }, cont, null), top, s.line);
          }
          return cfg.in(after).length ? after : null;
        }
        case "dowhile": {
          const top = emit(at, "loop", SKIP, s.line);
          const test = cfg.fresh("test");
          const after = cfg.fresh("after");
          jump(stmt(s.body, top, { brk: after, cont: test }), test, s.line);
          if (cfg.in(test).length) branch(s.c, test, top, after);
          return cfg.in(after).length ? after : null;
        }
        case "return": {
          let cur = at;
          if (s.e) {
            if (fn.name !== "main") throw new SourceError("Only main can return a value; assign a global variable instead", s.line);
            cur = assign("result", s.e, at, s.line);
          }
          jump(cur, exit, s.line);
          return null;
        }
        case "break":
        case "continue":
          if (!jumps) throw new SourceError(`'${s.k}' outside of a loop`, s.line);
          jump(at, s.k === "break" ? jumps.brk : jumps.cont, s.line);
          return null;
      }
    };

    jump(stmt(fn.body, start, null), exit, fn.line);
  }
  removeSkips(cfg, false);
  return cfg;
}

/** Contracts every edge without a command. `;` written in the source survives unless `force` is set. */
export function removeSkips(cfg: CFG, force: boolean): void {
  const removable = (n: Node) => {
    const out = cfg.out(n);
    const e = out[0];
    if (out.length !== 1 || !e || e.cmd.k !== "skip" || (e.cmd.keep && !force)) return undefined;
    // an empty loop has to stay, and so does the only edge of an empty function
    return e.dst === n || (n.start && e.dst.end) ? undefined : e;
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (const n of cfg.nodes()) {
      const e = removable(n);
      if (!e) continue;
      cfg.remove(e);
      for (const x of cfg.edges) if (x.dst === n) x.dst = e.dst;
      if (n.start) {
        e.dst.start = n.start;
        e.dst.name = n.name;
      }
      changed = true;
    }
  }
}
