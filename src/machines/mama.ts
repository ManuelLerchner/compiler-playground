import type { TreeNode } from "../c/parser";
import { SourceError, TokenStream, tokenize } from "../lexer";
import {
  ARITHMETIC_INFO, Assembler, BINARY, Label, MachineError, arithmetic, number, target,
  type Call, type Cell, type CellKind, type CellView, type Compiled, type HeapField, type HeapView, type Instr, type Machine, type OpInfo,
  type Output, type Segment, type View,
} from "./machine";

// ---- syntax ----

type Expr = { line: number } & (
  | { k: "num"; v: number }
  | { k: "var"; name: string }
  | { k: "un"; op: "-" | "not"; e: Expr }
  | { k: "bin"; op: string; l: Expr; r: Expr }
  | { k: "if"; c: Expr; a: Expr; b: Expr }
  | { k: "let"; name: string; e: Expr; body: Expr }
  | { k: "lettuple"; names: string[]; e: Expr; body: Expr }
  | { k: "letrec"; defs: { name: string; e: Expr }[]; body: Expr }
  | { k: "fun"; params: string[]; body: Expr; name?: string }
  | { k: "app"; f: Expr; args: Expr[] }
  | { k: "tuple"; es: Expr[] }
  | { k: "get"; i: number; e: Expr }
  | { k: "nil" }
  | { k: "cons"; h: Expr; t: Expr }
  | { k: "match"; e: Expr; nil: Expr; head: string; tail: string; cons: Expr }
  | { k: "print"; e: Expr }
);

const SYMBOLS = ["->", "::", ";;", "<=", ">=", "<>", "==", "!=", "&&", "||", "(", ")", "[", "]", ",", ";", "=", "<", ">", "+", "-", "*", "/", "#", "|"];
const RESERVED = new Set(["let", "rec", "and", "in", "fun", "function", "if", "then", "else", "match", "with", "not", "true", "false", "mod", "print"]);
const LEVELS: string[][] = [["||"], ["&&"], ["=", "==", "<>", "!=", "<=", ">=", "<", ">"], ["::"], ["+", "-"], ["*", "/", "mod"]];
const OPERATOR: Record<string, string> = { "=": "==", "<>": "!=", mod: "%" };

export function parseML(src: string): Expr {
  const ts = new TokenStream(tokenize(src, { symbols: SYMBOLS, lineComment: "//", blockComment: ["(*", "*)"], identifier: /[A-Za-z_][A-Za-z0-9_']*/ }));
  let wildcards = 0;
  const name = () => {
    const v = ts.ident("a name", RESERVED).v;
    return v === "_" ? `_${++wildcards}` : v;
  };

  function expr(): Expr {
    const { line } = ts.peek();
    if (ts.accept("let")) return letBinding(line);
    if (ts.accept("if")) {
      const c = expr();
      ts.expect("then");
      const a = expr();
      ts.expect("else");
      return { k: "if", c, a, b: expr(), line };
    }
    if (ts.accept("fun")) {
      const params = [name()];
      while (!ts.is("->")) params.push(name());
      ts.expect("->");
      return { k: "fun", params, body: expr(), line };
    }
    if (ts.accept("match")) return match(line);
    return operators(0);
  }

  function letBinding(line: number): Expr {
    if (ts.accept("rec")) {
      const defs: { name: string; e: Expr }[] = [];
      do defs.push(definition());
      while (ts.accept("and"));
      return { k: "letrec", defs, body: rest(), line };
    }
    if (ts.accept("(")) {
      const names = [name()];
      while (ts.accept(",")) names.push(name());
      ts.expect(")");
      ts.expect("=");
      return { k: "lettuple", names, e: expr(), body: rest(), line };
    }
    const d = definition();
    return { k: "let", ...d, body: rest(), line };
  }
  /** `in e`, or the following top-level definition. */
  function rest(): Expr {
    if (!ts.accept("in") && !ts.accept(";;") && !ts.is("let")) ts.expect("in");
    return expr();
  }
  function definition(): { name: string; e: Expr } {
    const { line } = ts.peek();
    const n = name();
    const params: string[] = [];
    while (!ts.is("=")) params.push(name());
    ts.expect("=");
    const e = expr();
    if (params.length) return { name: n, e: { k: "fun", params, body: e, name: n, line } };
    return { name: n, e: e.k === "fun" ? { ...e, name: n } : e };
  }

  function match(line: number): Expr {
    const e = expr();
    ts.expect("with");
    ts.accept("|");
    let nil: Expr | undefined;
    let cons: { head: string; tail: string; cons: Expr } | undefined;
    do {
      if (ts.accept("[")) {
        ts.expect("]");
        ts.expect("->");
        nil = expr();
      } else {
        const head = name();
        ts.expect("::");
        const tail = name();
        ts.expect("->");
        cons = { head, tail, cons: expr() };
      }
    } while (ts.accept("|"));
    if (!nil || !cons) throw new SourceError("match needs a case for [] and one for head :: tail", line);
    return { k: "match", e, nil, ...cons, line };
  }

  function operators(level: number): Expr {
    if (level === LEVELS.length) return unary();
    let l = operators(level + 1);
    for (;;) {
      const { v, line } = ts.peek();
      if (!LEVELS[level]!.includes(v)) return l;
      ts.next();
      if (v === "::") return { k: "cons", h: l, t: operators(level), line };
      l = { k: "bin", op: OPERATOR[v] ?? v, l, r: operators(level + 1), line };
    }
  }
  function unary(): Expr {
    const { line } = ts.peek();
    if (ts.accept("-")) return { k: "un", op: "-", e: unary(), line };
    if (ts.accept("not")) return { k: "un", op: "not", e: unary(), line };
    if (ts.accept("print")) return { k: "print", e: atom(), line };
    return application();
  }
  const startsAtom = () => {
    const t = ts.peek();
    if (t.t === "id") return !RESERVED.has(t.v) || t.v === "true" || t.v === "false";
    return t.t === "num" || t.v === "(" || t.v === "[" || t.v === "#";
  };
  function application(): Expr {
    const { line } = ts.peek();
    const f = atom();
    const args: Expr[] = [];
    while (startsAtom()) args.push(atom());
    return args.length ? { k: "app", f, args, line } : f;
  }
  function atom(): Expr {
    const t = ts.next();
    const { line } = t;
    if (t.t === "num") return { k: "num", v: Number(t.v), line };
    if (t.v === "true" || t.v === "false") return { k: "num", v: Number(t.v === "true"), line };
    if (t.t === "id" && !RESERVED.has(t.v)) return { k: "var", name: t.v, line };
    if (t.v === "#") {
      const i = ts.next();
      if (i.t !== "num") throw new SourceError("Expected the position of a tuple component after #", line);
      return { k: "get", i: Number(i.v), e: atom(), line };
    }
    if (t.v === "(") {
      const es = [expr()];
      while (ts.accept(",")) es.push(expr());
      ts.expect(")");
      return es.length > 1 ? { k: "tuple", es, line } : es[0]!;
    }
    if (t.v === "[") {
      const es: Expr[] = [];
      if (!ts.is("]")) {
        do es.push(expr());
        while (ts.accept(";"));
      }
      ts.expect("]");
      return es.reduceRight<Expr>((tail, h) => ({ k: "cons", h, t: tail, line }), { k: "nil", line });
    }
    throw new SourceError(`Expected an expression but found '${t.v}'`, line);
  }

  const e = expr();
  ts.accept(";;");
  if (!ts.done) throw new SourceError(`Unexpected '${ts.peek().v}'`, ts.line);
  return e;
}

export function showML(e: Expr, outer = 0): string {
  const wrap = (p: number, s: string) => (p < outer ? `(${s})` : s);
  switch (e.k) {
    case "num": return e.v < 0 && outer > 0 ? `(${e.v})` : String(e.v);
    case "var": return e.name;
    case "un": return wrap(7, `${e.op === "not" ? "not " : "-"}${showML(e.e, 8)}`);
    case "bin": {
      const op = e.op === "==" ? "=" : e.op === "!=" ? "<>" : e.op === "%" ? "mod" : e.op;
      const p = LEVELS.findIndex((l) => l.includes(op)) + 1;
      return wrap(p, `${showML(e.l, p)} ${op} ${showML(e.r, p + 1)}`);
    }
    case "if": return wrap(0.5, `if ${showML(e.c)} then ${showML(e.a)} else ${showML(e.b)}`);
    case "let": return wrap(0.5, `let ${e.name} = … in …`);
    case "lettuple": return wrap(0.5, `let (${e.names.join(", ")}) = … in …`);
    case "letrec": return wrap(0.5, `let rec ${e.defs.map((d) => d.name).join(" and ")} = … in …`);
    case "fun": return wrap(0.5, `fun ${e.params.join(" ")} -> …`);
    case "app": return wrap(8, [e.f, ...e.args].map((x) => showML(x, 9)).join(" "));
    case "tuple": return `(${e.es.map((x) => showML(x)).join(", ")})`;
    case "get": return wrap(8, `#${e.i} ${showML(e.e, 9)}`);
    case "nil": return "[]";
    case "cons": return wrap(4, `${showML(e.h, 5)} :: ${showML(e.t, 4)}`);
    case "match": return wrap(0.5, `match ${showML(e.e)} with …`);
    case "print": return wrap(7, `print ${showML(e.e, 9)}`);
  }
}

function tree(e: Expr): TreeNode {
  const node = (label: string, ...children: TreeNode[]): TreeNode => ({ label, line: e.line, children });
  switch (e.k) {
    case "num": return node(`Constant ${e.v}`);
    case "var": return node(`Variable ${e.name}`);
    case "un": return node(`Unary ${e.op}`, tree(e.e));
    case "bin": return node(`Binary ${e.op}`, tree(e.l), tree(e.r));
    case "if": return node("If", tree(e.c), tree(e.a), tree(e.b));
    case "let": return node(`Let ${e.name}`, tree(e.e), tree(e.body));
    case "lettuple": return node(`Let (${e.names.join(", ")})`, tree(e.e), tree(e.body));
    case "letrec": return node(`LetRec ${e.defs.map((d) => d.name).join(", ")}`, ...e.defs.map((d) => tree(d.e)), tree(e.body));
    case "fun": return node(`Fun ${e.params.join(" ")}`, tree(e.body));
    case "app": return node("Apply", tree(e.f), ...e.args.map(tree));
    case "tuple": return node("Tuple", ...e.es.map(tree));
    case "get": return node(`Component #${e.i}`, tree(e.e));
    case "nil": return node("Nil");
    case "cons": return node("Cons", tree(e.h), tree(e.t));
    case "match": return node(`Match [] | ${e.head} :: ${e.tail}`, tree(e.e), tree(e.nil), tree(e.cons));
    case "print": return node("Print", tree(e.e));
  }
}

/** Free variables in order of first occurrence. */
function free(e: Expr, bound: ReadonlySet<string> = new Set(), out = new Set<string>()): Set<string> {
  const under = (x: Expr, ...names: string[]) => free(x, bound.union(new Set(names)), out);
  switch (e.k) {
    case "num": case "nil": break;
    case "var": if (!bound.has(e.name)) out.add(e.name); break;
    case "un": case "get": case "print": under(e.e); break;
    case "bin": under(e.l); under(e.r); break;
    case "if": under(e.c); under(e.a); under(e.b); break;
    case "let": under(e.e); under(e.body, e.name); break;
    case "lettuple": under(e.e); under(e.body, ...e.names); break;
    case "letrec": {
      const names = e.defs.map((d) => d.name);
      for (const d of e.defs) under(d.e, ...names);
      under(e.body, ...names);
      break;
    }
    case "fun": under(e.body, ...e.params); break;
    case "app": under(e.f); e.args.forEach((a) => under(a)); break;
    case "tuple": e.es.forEach((x) => under(x)); break;
    case "cons": under(e.h); under(e.t); break;
    case "match": under(e.e); under(e.nil); under(e.cons, e.head, e.tail); break;
  }
  return out;
}

// ---- compiler ----

export type Strategy = "cbv" | "cbn";

export const MAMA_OPS: Record<string, OpInfo> = {
  ...ARITHMETIC_INFO,
  LOADC: { kind: "stack", args: ["c"], text: ([c]) => `Pushes the constant ${c}` },
  PUSHLOC: { kind: "stack", args: ["n"], text: ([n]) => `Copies the cell ${n} below the top: a local variable or parameter` },
  PUSHGLOB: { kind: "stack", args: ["n"], text: ([n]) => `Pushes entry ${n} of the global vector: a variable captured from outside` },
  COPYGLOB: { kind: "stack", text: () => "Pushes the current global vector" },
  SLIDE: { kind: "stack", args: ["n"], text: ([n]) => `Keeps the topmost cell and removes the ${n} below it` },
  GETBASIC: { kind: "memory", text: () => "Replaces the reference to a B object by the number inside" },
  MKBASIC: { kind: "memory", text: () => "Wraps the number on top in a new B object" },
  MKVEC: { kind: "memory", args: ["n"], text: ([n]) => `Packs the ${n} topmost references into a vector` },
  MKFUNVAL: { kind: "memory", args: ["label"], text: ([l]) => `Builds an F object with code at ${l}, no arguments yet, and the vector on top as its globals` },
  MKCLOS: { kind: "memory", args: ["label"], text: ([l]) => `Builds a C object: the postponed computation at ${l} together with the vector on top` },
  ALLOC: { kind: "memory", args: ["n"], text: ([n]) => `Creates ${n} empty closure${n === "1" ? "" : "s"}, so recursive definitions can already refer to each other`, elsewhere: "CMa reserves cells on the stack." },
  REWRITE: { kind: "memory", args: ["n"], text: ([n]) => `Overwrites the heap object ${n} below the top with the one on top, then pops` },
  MARK: { kind: "control", args: ["label"], text: ([l]) => `Starts a frame: saves GP, FP and the return address ${l}`, elsewhere: "CMa saves EP and FP and leaves the return address to CALL. WiM reserves six cells." },
  APPLY: { kind: "control", text: () => "Enters the function on top: loads its globals and code, and unpacks arguments it already has" },
  TARG: { kind: "control", args: ["n"], text: ([n]) => `Checks for ${n} arguments. With fewer, returns a new function that remembers the ones present` },
  RETURN: { kind: "control", args: ["n"], text: ([n]) => `Returns if the ${n} parameters were all there was. Otherwise applies the result to the remaining arguments`, elsewhere: "On CMa it always drops the frame." },
  EVAL: { kind: "control", text: () => "If the top refers to a closure, opens a frame and computes it. Otherwise does nothing" },
  UPDATE: { kind: "control", text: () => "Returns and overwrites the closure with its value, so it is never computed twice" },
  JUMP: { kind: "control", args: ["label"], text: ([l]) => `Continues at ${l}` },
  JUMPZ: { kind: "control", args: ["label"], text: ([l]) => `Pops the topmost cell and continues at ${l} if it was 0` },
  GET: { kind: "memory", args: ["n"], text: ([n]) => `Replaces the tuple by its component ${n}` },
  GETVEC: { kind: "memory", args: ["n"], text: ([n]) => `Replaces the tuple by its ${n} components` },
  NIL: { kind: "memory", text: () => "Pushes a new empty list" },
  CONS: { kind: "memory", text: () => "Combines head and tail into a list cell" },
  TLIST: { kind: "control", args: ["label"], text: ([l]) => `Pops an empty list and goes on. Splits any other list into head and tail and continues at ${l}` },
  PRINT: { kind: "control", text: () => "Prints the value on top and leaves it there" },
  HALT: { kind: "control", text: () => "Stops the machine", elsewhere: "WiM reports a solution and searches on." },
};

type Env = ReadonlyMap<string, { at: "L" | "G"; i: number }>;
type Code = { name: string; params: string[]; closure: boolean };

export function compileMaMa(src: string, strategy: Strategy): Compiled {
  const program = parseML(src);
  const lazy = strategy === "cbn";
  const asm = new Assembler();
  const entries: { label: Label; info: Code }[] = [];

  const emit = (op: string, args: Instr["args"] = [], what?: string) => asm.emit(op, args, what);
  const extend = (env: Env, at: "L" | "G", names: string[], index: (n: number) => number): Env =>
    new Map([...env, ...names.map((n, i) => [n, { at, i: index(i) }] as const)]);
  const withEnv = <T,>(env: Env, f: () => T): T => {
    const saved = asm.scope;
    asm.scope = new Map([...env].filter(([, a]) => a.at === "L").map(([n, a]) => [n, a.i]));
    const r = f();
    asm.scope = saved;
    return r;
  };

  const variable = (name: string, env: Env, sd: number, line: number, what = name) => {
    const a = env.get(name);
    if (!a) throw new SourceError(`'${name}' is not defined`, line);
    emit(a.at === "L" ? "PUSHLOC" : "PUSHGLOB", [a.at === "L" ? sd - a.i : a.i], what);
  };

  /** Pushes a vector with everything `e` captures and returns the environment its code sees. */
  const capture = (e: Expr, env: Env, sd: number): Env => {
    const names = [...free(e)];
    names.forEach((z, i) => variable(z, env, sd + i, e.line, `captured ${z}`));
    emit("MKVEC", [names.length], names.length ? `captured ${names.join(", ")}` : "nothing captured");
    return extend(new Map(), "G", names, (i) => i);
  };

  const basic = (e: Expr, env: Env, sd: number): void => asm.at(e.line, () => {
    const what = showML(e);
    switch (e.k) {
      case "num":
        emit("LOADC", [e.v], what);
        break;
      case "un":
        basic(e.e, env, sd);
        emit(e.op === "-" ? "NEG" : "NOT", [], what);
        break;
      case "bin": {
        if (e.op === "&&" || e.op === "||") {
          const zero: Expr = { k: "num", v: 0, line: e.line };
          const one: Expr = { k: "num", v: 1, line: e.line };
          const truth: Expr = { k: "bin", op: "!=", l: e.r, r: zero, line: e.line };
          branch(e.l, env, sd, () => basic(e.op === "&&" ? truth : one, env, sd), () => basic(e.op === "&&" ? zero : truth, env, sd));
          break;
        }
        basic(e.l, env, sd);
        basic(e.r, env, sd + 1);
        emit(BINARY[e.op]!, [], what);
        break;
      }
      case "if":
        branch(e.c, env, sd, () => basic(e.a, env, sd), () => basic(e.b, env, sd));
        break;
      default:
        value(e, env, sd);
        emit("GETBASIC", [], what);
    }
  });

  const branch = (c: Expr, env: Env, sd: number, yes: () => void, no: () => void) => {
    const other = new Label("_else");
    const end = new Label("_endif");
    basic(c, env, sd);
    emit("JUMPZ", [other]);
    yes();
    emit("JUMP", [end]);
    asm.place(other);
    no();
    asm.place(end);
  };

  /** Leaves a reference to the evaluated value. */
  const value = (e: Expr, env: Env, sd: number, what = showML(e)): void => asm.at(e.line, () => {
    switch (e.k) {
      case "num":
      case "un":
      case "bin":
        basic(e, env, sd);
        emit("MKBASIC", [], what);
        break;
      case "var":
        variable(e.name, env, sd, e.line, what);
        if (lazy) emit("EVAL", [], what);
        break;
      case "if":
        branch(e.c, env, sd, () => value(e.a, env, sd, what), () => value(e.b, env, sd, what));
        break;
      case "let": {
        delayed(e.e, env, sd, e.name);
        const inner = extend(env, "L", [e.name], () => sd + 1);
        withEnv(inner, () => value(e.body, inner, sd + 1));
        emit("SLIDE", [1], what);
        break;
      }
      case "lettuple": {
        value(e.e, env, sd);
        emit("GETVEC", [e.names.length], e.names.join(", "));
        const inner = extend(env, "L", e.names, (i) => sd + 1 + i);
        withEnv(inner, () => value(e.body, inner, sd + e.names.length));
        emit("SLIDE", [e.names.length], what);
        break;
      }
      case "letrec": {
        const n = e.defs.length;
        const inner = extend(env, "L", e.defs.map((d) => d.name), (i) => sd + 1 + i);
        emit("ALLOC", [n], e.defs.map((d) => d.name).join(", "));
        withEnv(inner, () => {
          e.defs.forEach((d, i) => {
            if (!lazy && d.e.k !== "fun") throw new SourceError(`Under call-by-value only functions can be recursive, and '${d.name}' is not one`, d.e.line);
            delayed(d.e, inner, sd + n, d.name);
            emit("REWRITE", [n - i], d.name);
          });
          value(e.body, inner, sd + n);
        });
        emit("SLIDE", [n], what);
        break;
      }
      case "fun": {
        const entry = new Label(e.name ?? "_fun");
        const end = new Label("_endfun");
        const globals = capture(e, env, sd);
        emit("MKFUNVAL", [entry], e.name ? `function ${e.name}` : what);
        emit("JUMP", [end]);
        asm.place(entry);
        entries.push({ label: entry, info: { name: e.name ?? "fun", params: e.params, closure: false } });
        const inner = extend(globals, "L", e.params, (i) => -i);
        withEnv(inner, () => {
          emit("TARG", [e.params.length]);
          value(e.body, inner, 0);
          emit("RETURN", [e.params.length]);
        });
        asm.place(end);
        break;
      }
      case "app": {
        const back = new Label("_ret");
        emit("MARK", [back]);
        e.args.toReversed().forEach((a, i) => delayed(a, env, sd + 3 + i));
        value(e.f, env, sd + 3 + e.args.length);
        emit("APPLY", [], what);
        asm.place(back);
        break;
      }
      case "tuple":
        e.es.forEach((x, i) => delayed(x, env, sd + i));
        emit("MKVEC", [e.es.length], what);
        break;
      case "get":
        value(e.e, env, sd);
        emit("GET", [e.i], what);
        if (lazy) emit("EVAL", [], what);
        break;
      case "nil":
        emit("NIL", [], what);
        break;
      case "cons":
        delayed(e.h, env, sd);
        delayed(e.t, env, sd + 1);
        emit("CONS", [], what);
        break;
      case "match": {
        const cons = new Label("_cons");
        const end = new Label("_endmatch");
        value(e.e, env, sd);
        emit("TLIST", [cons], `${e.head} and ${e.tail}`);
        value(e.nil, env, sd);
        emit("JUMP", [end]);
        asm.place(cons);
        const inner = extend(env, "L", [e.head, e.tail], (i) => sd + 1 + i);
        withEnv(inner, () => value(e.cons, inner, sd + 2));
        emit("SLIDE", [2], what);
        asm.place(end);
        break;
      }
      case "print":
        value(e.e, env, sd);
        emit("PRINT", [], showML(e.e));
        break;
    }
  });

  /** Leaves a reference that may still be a closure: used wherever the value might not be needed. */
  const delayed = (e: Expr, env: Env, sd: number, what = showML(e)): void => asm.at(e.line, () => {
    if (!lazy || e.k === "num" || e.k === "fun" || e.k === "nil") return value(e, env, sd, what);
    if (e.k === "var") return variable(e.name, env, sd, e.line, what);
    const entry = new Label("_clos");
    const end = new Label("_endclos");
    const globals = capture(e, env, sd);
    emit("MKCLOS", [entry], `${what}, not computed yet`);
    emit("JUMP", [end]);
    asm.place(entry);
    entries.push({ label: entry, info: { name: showML(e), params: [], closure: true } });
    withEnv(globals, () => {
      value(e, globals, 0, what);
      emit("UPDATE", [], what);
    });
    asm.place(end);
  });

  withEnv(new Map(), () => value(program, new Map(), 0));
  emit("HALT");

  const code = new Map(entries.map((e) => [e.label.at, e.info]));
  return {
    tree: tree(program),
    code: asm.code,
    labels: asm.labels,
    start: () => new MaMa(asm.code, code),
    result: (m) => {
      const value = (m as MaMa).show((m as MaMa).stack[0]!.v!);
      return {
        title: "The program evaluates to", value,
        detail: value.includes("…") ? "… marks parts nobody asked for. Call-by-name never computed them." : undefined,
      };
    },
  };
}

// ---- machine ----

type Obj =
  | { tag: "B"; v: number }
  | { tag: "C"; code: number; gp: number }
  | { tag: "F"; code: number; ap: number; gp: number }
  | { tag: "V"; items: number[] }
  | { tag: "Nil" }
  | { tag: "Cons"; h: number; t: number };
type Entry = { o: Obj; at: number };
type Frame = { fp: number; below: Frame | null; /** Set once code runs in this frame. */ call: Call | null; info: Code | null; base: number; note: string };

const FIRST_HEAP_ADDRESS = 100;

class MaMa implements Machine {
  pc = 0;
  now = 0;
  halted = false;
  active: Call | null = null;
  returned: Machine["returned"] = null;
  output: Output[] = [];
  events: string[] = [];
  stack: Cell[] = [];
  heap = new Map<number, Entry>();
  next = FIRST_HEAP_ADDRESS;
  fp = -1;
  gp = -1;
  frame: Frame | null = null;

  constructor(readonly code: Instr[], readonly entries: ReadonlyMap<number, Code>) {}

  clone(): MaMa {
    const c = new MaMa(this.code, this.entries);
    Object.assign(c, this, { stack: [...this.stack], heap: new Map(this.heap), output: [...this.output] });
    return c;
  }

  private push(v: number, k: CellKind, what?: string): void {
    this.stack.push({ v, k, what, at: this.now });
    if (this.stack.length > 100_000) throw new MachineError("Stack overflow");
  }
  private pop(): number {
    return this.stack.pop()!.v!;
  }
  private get top(): number {
    return this.stack.at(-1)!.v!;
  }
  private alloc(o: Obj): number {
    this.heap.set(this.next, { o, at: this.now });
    return this.next++;
  }
  private get<T extends Obj["tag"]>(a: number, tag: T, why: string): Extract<Obj, { tag: T }> {
    const o = this.heap.get(a)?.o;
    if (o?.tag !== tag) throw new MachineError(why);
    return o as Extract<Obj, { tag: T }>;
  }

  /** Source-level text of a value. Unevaluated parts print as `…`. */
  show(a: number, depth = 0): string {
    const o = this.heap.get(a)?.o;
    if (!o || depth > 40) return "…";
    switch (o.tag) {
      case "B": return String(o.v);
      case "C": return "…";
      case "F": return "<fun>";
      case "V": return `(${o.items.map((x) => this.show(x, depth + 1)).join(", ")})`;
      case "Nil":
      case "Cons": {
        const items: string[] = [];
        let rest: Obj | undefined = o;
        while (rest?.tag === "Cons" && items.length < 100) {
          items.push(this.show(rest.h, depth + 1));
          rest = this.heap.get(rest.t)?.o;
        }
        return `[${items.join("; ")}${rest?.tag === "Nil" ? "" : "; …"}]`;
      }
    }
  }

  private enter(entry: number, i: Instr, args: string[]): void {
    const info = this.entries.get(entry)!;
    const f = this.frame!;
    // a function applied to left-over arguments of the previous one takes over its frame
    const parent = f.call ? f.call.parent : this.active;
    this.active = {
      id: this.now, parent, depth: (parent?.depth ?? 0) + 1, line: i.line,
      title: info.closure ? `eval ${info.name}` : `${info.name} ${args.join(" ")}`.trim(),
    };
    this.frame = { ...f, call: this.active, info, base: f.fp };
    this.pc = entry;
  }

  private popenv(what?: string): void {
    const f = this.frame!;
    const result = this.stack.at(-1)!;
    this.gp = this.stack[f.fp - 2]!.v!;
    this.pc = this.stack[f.fp]!.v!;
    this.fp = this.stack[f.fp - 1]!.v!;
    this.stack.length = f.fp - 2;
    this.push(result.v!, "heap", what ?? (f.call ? `result of ${f.call.title}` : undefined));
    if (f.call) {
      this.returned = { call: f.call.id, text: this.show(result.v!) };
      this.active = f.call.parent;
    }
    this.frame = f.below;
  }

  private apply(i: Instr): void {
    const h = this.pop();
    const f = this.get(h, "F", `${this.show(h)} is applied like a function, but it is not one`);
    const early = this.get(f.ap, "V", "Broken function object").items;
    this.events.push(`Code #${f.code}, globals ${f.gp}`);
    if (early.length) this.events.push(`${early.length} argument${early.length === 1 ? "" : "s"} from an earlier application go back on the stack`);
    for (const a of early) this.push(a, "heap", "argument from an earlier partial application");
    this.gp = f.gp;
    const args = this.stack.slice(this.fp + 1).reverse().map((c) => this.show(c.v!));
    this.enter(f.code, i, args);
  }

  step(): void {
    const i = this.code[this.pc++]!;
    this.events = [];
    const s = this.stack;
    const w = i.what;
    switch (i.op) {
      case "LOADC": this.push(number(i), "int", w); break;
      case "PUSHLOC": {
        const c = s[s.length - 1 - number(i)]!;
        this.push(c.v!, c.k, w);
        break;
      }
      case "PUSHGLOB": this.push(this.get(this.gp, "V", "No global vector").items[number(i)]!, "heap", w); break;
      case "COPYGLOB": this.push(this.gp, "heap", w); break;
      case "SLIDE": {
        const c = s.pop()!;
        s.length -= number(i);
        this.push(c.v!, c.k, w);
        break;
      }
      case "NEG": this.push((0 - this.pop()) | 0, "int", w); break;
      case "NOT": this.push(this.pop() === 0 ? 1 : 0, "int", w); break;
      case "GETBASIC": {
        const a = this.pop();
        this.push(this.get(a, "B", `${this.show(a)} is used where a number is needed`).v, "int", w);
        break;
      }
      case "MKBASIC": this.push(this.alloc({ tag: "B", v: this.pop() }), "heap", w); break;
      case "MKVEC": {
        const items = s.splice(s.length - number(i), number(i)).map((c) => c.v!);
        this.push(this.alloc({ tag: "V", items }), "heap", w);
        break;
      }
      case "MKFUNVAL": {
        const ap = this.alloc({ tag: "V", items: [] });
        this.push(this.alloc({ tag: "F", code: target(i), ap, gp: this.pop() }), "heap", w);
        break;
      }
      case "MKCLOS": this.push(this.alloc({ tag: "C", code: target(i), gp: this.pop() }), "heap", w); break;
      case "ALLOC":
        for (let n = 0; n < number(i); n++) this.push(this.alloc({ tag: "C", code: -1, gp: -1 }), "heap", w);
        break;
      case "REWRITE": {
        const from = this.pop();
        this.events.push(`Object ${s.at(-number(i))!.v!} is overwritten by object ${from}`);
        this.heap.set(s.at(-number(i))!.v!, { o: this.heap.get(from)!.o, at: this.now });
        break;
      }
      case "MARK":
        this.mark(target(i), "application");
        break;
      case "APPLY":
        this.apply(i);
        break;
      case "TARG": {
        const present = s.length - 1 - this.fp;
        const f = this.frame!;
        this.events.push(`${present} of ${number(i)} arguments present`);
        if (present >= number(i)) {
          this.frame = { ...f, base: this.fp + number(i) + (present - number(i)) };
          break;
        }
        this.events.push("Too few: pack them into a function object and return that");
        const ap = this.alloc({ tag: "V", items: s.splice(this.fp + 1).map((c) => c.v!) });
        this.push(this.alloc({ tag: "F", code: this.pc - 1, ap, gp: this.gp }), "heap", "function waiting for more arguments");
        this.popenv();
        break;
      }
      case "RETURN": {
        if (s.length - 1 - this.fp === number(i) + 1) {
          this.popenv();
          break;
        }
        this.events.push("Arguments left over: the result has to be a function, apply it to them");
        const c = s.pop()!;
        s.length -= number(i);
        this.push(c.v!, "heap", "function returned early, applied to the remaining arguments");
        this.returned = { call: this.active!.id, text: this.show(c.v!) };
        this.apply(i);
        break;
      }
      case "EVAL": {
        const h = this.top;
        const o = this.heap.get(h)!.o;
        if (o.tag !== "C") {
          this.events.push(`${h} is already a value (${o.tag}), nothing to do`);
          break;
        }
        this.events.push(`${h} is a closure: compute it in a new frame`);
        if (o.code < 0) throw new MachineError(`${w ?? "A recursive value"} depends on itself before it is defined`);
        this.mark(this.pc, "evaluation");
        this.gp = o.gp;
        this.enter(o.code, i, []);
        break;
      }
      case "UPDATE": {
        this.popenv(w);
        const from = this.pop();
        this.events.push(`Closure ${this.top} is overwritten by its value ${this.show(from)}`);
        this.heap.set(this.top, { o: this.heap.get(from)!.o, at: this.now });
        break;
      }
      case "JUMP": this.pc = target(i); break;
      case "JUMPZ": if (this.pop() === 0) this.pc = target(i); break;
      case "GET": {
        const { items } = this.get(this.top, "V", `${this.show(this.top)} is not a tuple`);
        const x = items[number(i)];
        if (x === undefined) throw new MachineError(`The tuple has no component #${number(i)}; counting starts at 0`);
        s.pop();
        this.push(x, "heap", w);
        break;
      }
      case "GETVEC": {
        const { items } = this.get(this.top, "V", `${this.show(this.top)} is not a tuple`);
        if (items.length !== number(i)) throw new MachineError(`The tuple has ${items.length} components, not ${number(i)}`);
        s.pop();
        for (const x of items) this.push(x, "heap", "tuple component");
        break;
      }
      case "NIL": this.push(this.alloc({ tag: "Nil" }), "heap", w); break;
      case "CONS": {
        const t = this.pop();
        this.push(this.alloc({ tag: "Cons", h: this.pop(), t }), "heap", w);
        break;
      }
      case "TLIST": {
        const h = this.pop();
        const o = this.heap.get(h)!.o;
        if (o.tag === "Nil") break;
        if (o.tag !== "Cons") throw new MachineError(`${this.show(h)} is not a list`);
        this.push(o.h, "heap", "head");
        this.push(o.t, "heap", "tail");
        this.pc = target(i);
        break;
      }
      case "PRINT":
        this.output.push({ step: this.now, text: this.show(this.top), kind: "print" });
        break;
      case "HALT": this.halted = true; break;
      default: {
        const b = this.pop();
        this.push(arithmetic(i.op, this.pop(), b), "int", w);
      }
    }
    this.now++;
  }

  private mark(back: number, note: string): void {
    this.push(this.gp, "heap", "saved GP");
    this.push(this.fp, "stack", "saved FP");
    this.push(back, "code", "return address");
    this.fp = this.stack.length - 1;
    this.frame = { fp: this.fp, below: this.frame, call: null, info: null, base: this.fp, note };
  }

  view(): View {
    const frames: Frame[] = [];
    for (let f = this.frame; f; f = f.below) frames.unshift(f);
    // variables of a suspended activation are those visible at the instruction it will continue with
    const names = new Map<number, string>();
    let resume = this.pc;
    const scopeAt = (pc: number) => this.code[Math.min(pc, this.code.length - 1)]?.scope;
    for (const f of frames.toReversed()) {
      if (f.call) {
        for (const [n, i] of scopeAt(resume) ?? []) names.set(f.base + i, n);
        resume = this.stack[f.fp]!.v! - 1;
      }
    }
    for (const [n, i] of scopeAt(resume) ?? []) names.set(i - 1, n);

    const text = (c: Cell) => (c.v === -1 && c.k !== "int" ? "none" : c.k === "code" ? `#${c.v}` : String(c.v));
    const view = (addr: number, f: Frame | null): CellView => {
      const c = this.stack[addr]!;
      const d = f ? addr - f.fp : 1;
      if (d <= 0) return { ...c, addr, text: text(c), label: c.what!, role: "org" };
      const name = names.get(addr);
      const param = !!f?.info?.params.includes(name ?? "") && addr <= f.base;
      return { ...c, addr, text: text(c), label: name ?? c.what ?? "", role: param ? "arg" : name ? "local" : "temp" };
    };
    const slice = (from: number, to: number, f: Frame | null) => Array.from({ length: Math.max(0, to - from) }, (_, n) => view(from + n, f));
    const start = (n: number) => (frames[n] ? frames[n]!.fp - 2 : this.stack.length);
    const segments: Segment[] = [{ key: "base", title: "Main expression", state: "base", cells: slice(0, start(0), null) }];
    frames.forEach((f, n) => {
      const running = f.call !== null && f.call === this.active;
      segments.push({
        key: `f${f.fp}-${f.call?.id ?? "new"}`, title: f.call?.title ?? `preparing an ${f.note}`, call: f.call?.id,
        state: running ? "active" : f.call ? "waiting" : "building", cells: slice(start(n), start(n + 1), f),
      });
    });

    const pointers = new Map<number, string[]>();
    const live = new Set<number>();
    const reach = (a: number) => {
      const work = [a];
      while (work.length) {
        const x = work.pop()!;
        const e = this.heap.get(x);
        if (!e || live.has(x)) continue;
        live.add(x);
        const o = e.o;
        if (o.tag === "C") work.push(o.gp);
        if (o.tag === "F") work.push(o.ap, o.gp);
        if (o.tag === "V") work.push(...o.items);
        if (o.tag === "Cons") work.push(o.h, o.t);
      }
    };
    reach(this.gp);
    for (const c of segments.flatMap((x) => x.cells)) {
      if (c.k !== "heap") continue;
      reach(c.v!);
      if (c.role === "arg" || c.role === "local") pointers.set(c.v!, [...new Set([...(pointers.get(c.v!) ?? []), c.label])]);
    }
    const ref = (name: string, a: number, at: number): HeapField => ({ name, text: a < 0 ? "none" : String(a), kind: "heap", target: a < 0 ? undefined : a, at });
    const codeRef = (a: number, at: number): HeapField => ({ name: "code", text: a < 0 ? "none" : `#${a}`, kind: "code", at });
    const heap = [...this.heap].map(([addr, { o, at }]): HeapView => {
      const fields: HeapField[] =
        o.tag === "B" ? [{ name: "value", text: String(o.v), kind: "int", at }]
        : o.tag === "C" ? [codeRef(o.code, at), ref("globals", o.gp, at)]
        : o.tag === "F" ? [codeRef(o.code, at), ref("args", o.ap, at), ref("globals", o.gp, at)]
        : o.tag === "V" ? o.items.map((x, n) => ref(String(n), x, at))
        : o.tag === "Cons" ? [ref("head", o.h, at), ref("tail", o.t, at)]
        : [];
      const entry = o.tag === "F" ? this.entries.get(o.code)?.name : o.tag === "C" ? this.entries.get(o.code)?.name : undefined;
      return { addr, tag: o.tag, fields, text: entry ?? (o.tag === "V" && !o.items.length ? "empty" : this.show(addr)), names: pointers.get(addr) ?? [], garbage: !live.has(addr), at };
    });
    return {
      segments, heap,
      registers: [
        { name: "PC", value: String(this.pc), hint: "next instruction" },
        { name: "SP", value: String(this.stack.length - 1), hint: "topmost stack cell" },
        { name: "FP", value: String(this.fp), hint: "current frame: saved registers up to here, arguments above" },
        { name: "GP", value: this.gp < 0 ? "none" : String(this.gp), hint: "vector with the variables the running code captured" },
      ],
    };
  }
}
