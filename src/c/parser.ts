import { SourceError, TokenStream, tokenize } from "../lexer";
import { binaryPrecedence, showCExpr, showType, type CDecl, type CExpr, type CFunction, type CProgram, type CStmt, type CType } from "./ast";

const SYMBOLS = [
  "->", "<=", ">=", "==", "!=", "&&", "||", "++", "--", "+=", "-=", "*=", "/=", "%=",
  "(", ")", "{", "}", "[", "]", ";", ",", ".", "=", "<", ">", "+", "-", "*", "/", "%", "!", "&",
];
const RESERVED = new Set(["int", "void", "struct", "if", "else", "while", "do", "for", "return", "break", "continue", "goto", "sizeof"]);

export function parseC(src: string): CProgram {
  const ts = new TokenStream(tokenize(src, { symbols: SYMBOLS, lineComment: "//", blockComment: ["/*", "*/"] }));
  const program: CProgram = { structs: new Map(), globals: [], functions: [] };

  const isType = () => ts.is("int") || ts.is("void") || ts.is("struct");

  function baseType(): CType {
    if (ts.accept("int")) return { k: "int" };
    if (ts.accept("void")) return { k: "void" };
    ts.expect("struct");
    const name = ts.ident("a struct name", RESERVED).v;
    if (ts.accept("{")) {
      const fields: { name: string; type: CType }[] = [];
      while (!ts.accept("}")) {
        const base = baseType();
        do fields.push(declarator(base));
        while (ts.accept(","));
        ts.expect(";");
      }
      program.structs.set(name, fields);
    }
    return { k: "struct", name };
  }

  function declarator(base: CType): { name: string; type: CType; line: number } {
    let type = base;
    while (ts.accept("*")) type = { k: "ptr", to: type };
    const id = ts.ident("a variable name", RESERVED);
    const dims: (number | null)[] = [];
    while (ts.accept("[")) {
      dims.push(ts.is("]") ? null : Number(numberToken()));
      ts.expect("]");
    }
    for (const n of dims.reverse()) type = { k: "arr", of: type, n };
    return { name: id.v, type, line: id.line };
  }

  function typeName(): CType {
    let type = baseType();
    while (ts.accept("*")) type = { k: "ptr", to: type };
    return type;
  }

  function numberToken(): string {
    const t = ts.next();
    if (t.t !== "num") throw new SourceError(`Expected a number but found '${t.v}'`, t.line);
    return t.v;
  }

  function declarations(base: CType): CDecl[] {
    const out: CDecl[] = [];
    do {
      const d = declarator(base);
      if (d.type.k === "void") throw new SourceError(`'${d.name}' cannot have type void`, d.line);
      out.push({ k: "decl", ...d, init: ts.accept("=") ? assignment() : undefined });
    } while (ts.accept(","));
    ts.expect(";");
    return out;
  }

  // ---- expressions ----

  function assignment(): CExpr {
    const l = binary(1);
    const { line } = ts.peek();
    if (ts.accept("=")) return { k: "assign", l, r: assignment(), line };
    for (const op of ["+", "-", "*", "/", "%"]) {
      if (ts.accept(`${op}=`)) return { k: "assign", l, r: { k: "bin", op, l, r: assignment(), line }, line };
    }
    return l;
  }

  function binary(min: number): CExpr {
    let l = unary();
    for (;;) {
      const { v: op, line, t } = ts.peek();
      const p = t === "sym" ? binaryPrecedence(op) : 0;
      if (p < min || p === 0) return l;
      ts.next();
      l = { k: "bin", op, l, r: binary(p + 1), line };
    }
  }

  function unary(): CExpr {
    const { line } = ts.peek();
    for (const op of ["-", "!", "*", "&"] as const) if (ts.accept(op)) return { k: "un", op, e: unary(), line };
    return postfix();
  }

  function postfix(): CExpr {
    let e = primary();
    for (;;) {
      const { line } = ts.peek();
      if (ts.accept("[")) {
        e = { k: "index", a: e, i: assignment(), line };
        ts.expect("]");
      } else if (ts.is(".") || ts.is("->")) {
        const arrow = ts.next().v === "->";
        e = { k: "member", e, arrow, name: ts.ident("a field name", RESERVED).v, line };
      } else return e;
    }
  }

  function primary(): CExpr {
    const t = ts.next();
    if (t.t === "num") return { k: "num", v: Number(t.v), line: t.line };
    if (t.v === "sizeof") {
      ts.expect("(");
      const type = typeName();
      ts.expect(")");
      return { k: "sizeof", type, line: t.line };
    }
    if (t.v === "(" && t.t === "sym" && isType()) {
      const type = typeName();
      ts.expect(")");
      return { k: "cast", type, e: unary(), line: t.line };
    }
    if (t.v === "(" && t.t === "sym") {
      const e = assignment();
      ts.expect(")");
      return e;
    }
    if (t.t !== "id" || RESERVED.has(t.v)) throw new SourceError(`Expected an expression but found '${t.v}'`, t.line);
    if (!ts.accept("(")) return { k: "id", name: t.v, line: t.line };
    const args: CExpr[] = [];
    if (!ts.is(")")) {
      do args.push(assignment());
      while (ts.accept(","));
    }
    ts.expect(")");
    return { k: "call", fn: t.v, args, line: t.line };
  }

  /** `x++` only has a value-independent meaning here, so it is limited to statements and loop steps. */
  function effect(): CExpr {
    const e = assignment();
    const { line } = ts.peek();
    for (const op of ["+", "-"]) {
      if (ts.accept(op + op)) return { k: "assign", l: e, r: { k: "bin", op, l: e, r: { k: "num", v: 1, line }, line }, line };
    }
    return e;
  }

  // ---- statements ----

  function block(): Extract<CStmt, { k: "block" }> {
    const { line } = ts.expect("{");
    const body: CStmt[] = [];
    while (!ts.accept("}")) {
      if (ts.done) throw new SourceError("Missing '}'", line);
      if (isType()) body.push(...declarations(baseType()));
      else body.push(statement());
    }
    return { k: "block", body, line };
  }

  function condition(): CExpr {
    ts.expect("(");
    const c = assignment();
    ts.expect(")");
    return c;
  }

  function statement(): CStmt {
    const { line } = ts.peek();
    if (ts.is("{")) return block();
    if (ts.accept(";")) return { k: "empty", line };
    if (ts.accept("if")) {
      const c = condition();
      const then = statement();
      return { k: "if", c, then, else: ts.accept("else") ? statement() : undefined, line };
    }
    if (ts.accept("while")) return { k: "while", c: condition(), body: statement(), line };
    if (ts.accept("do")) {
      const body = statement();
      ts.expect("while");
      const c = condition();
      ts.expect(";");
      return { k: "dowhile", c, body, line };
    }
    if (ts.accept("for")) {
      ts.expect("(");
      let init: CStmt | undefined;
      if (isType()) {
        const decls = declarations(baseType());
        init = { k: "block", body: decls, line };
      } else {
        if (!ts.is(";")) init = { k: "expr", e: effect(), line };
        ts.expect(";");
      }
      const c = ts.is(";") ? undefined : assignment();
      ts.expect(";");
      const step = ts.is(")") ? undefined : effect();
      ts.expect(")");
      return { k: "for", init, c, step, body: statement(), line };
    }
    if (ts.accept("return")) {
      const e = ts.is(";") ? undefined : assignment();
      ts.expect(";");
      return { k: "return", e, line };
    }
    if (ts.accept("break")) return ts.expect(";"), { k: "break", line };
    if (ts.accept("continue")) return ts.expect(";"), { k: "continue", line };
    if (isType()) throw new SourceError("A declaration needs its own block here", line);
    const e = effect();
    ts.expect(";");
    return { k: "expr", e, line };
  }

  // ---- top level ----

  while (!ts.done) {
    const { line } = ts.peek();
    if (!isType()) throw new SourceError(`Expected a declaration but found '${ts.peek().v}'`, line);
    const base = baseType();
    if (ts.accept(";")) continue; // plain struct definition
    let stars = 0;
    while (ts.is("*", stars)) stars++;
    if (ts.is("(", stars + 1)) {
      const { name, type } = declarator(base);
      program.functions.push(functionRest(name, type, line));
    } else program.globals.push(...declarations(base));
  }

  function functionRest(name: string, ret: CType, line: number): CFunction {
    ts.expect("(");
    const params: { name: string; type: CType }[] = [];
    if (ts.is("void") && ts.is(")", 1)) ts.next();
    if (!ts.is(")")) {
      do {
        const p = declarator(baseType());
        // C passes arrays as pointers to their first element
        params.push({ name: p.name, type: p.type.k === "arr" ? { k: "ptr", to: p.type.of } : p.type });
      } while (ts.accept(","));
    }
    ts.expect(")");
    return { k: "fn", name, ret, params, body: block(), line };
  }

  for (const [i, f] of program.functions.entries()) {
    if (program.functions.findIndex((g) => g.name === f.name) !== i) {
      throw new SourceError(`Function '${f.name}' is defined twice`, f.line);
    }
  }
  if (!program.functions.some((f) => f.name === "main")) throw new SourceError("The program needs a main() function", 1);
  return program;
}

/** Outline of the syntax tree for display. */
export type TreeNode = { label: string; line: number; children: TreeNode[] };

export function cTree(p: CProgram): TreeNode {
  const node = (label: string, line: number, ...children: (TreeNode | undefined)[]): TreeNode => ({
    label, line, children: children.filter((c): c is TreeNode => !!c),
  });
  const expr = (e: CExpr): TreeNode => {
    switch (e.k) {
      case "num": return node(`Constant ${e.v}`, e.line);
      case "id": return node(`Variable ${e.name}`, e.line);
      case "un": return node(`Unary ${e.op}`, e.line, expr(e.e));
      case "bin": return node(`Binary ${e.op}`, e.line, expr(e.l), expr(e.r));
      case "assign": return node("Assign", e.line, expr(e.l), expr(e.r));
      case "index": return node("Index", e.line, expr(e.a), expr(e.i));
      case "member": return node(`Member ${e.arrow ? "->" : "."}${e.name}`, e.line, expr(e.e));
      case "call": return node(`Call ${e.fn}`, e.line, ...e.args.map(expr));
      case "sizeof": return node(showCExpr(e), e.line);
      case "cast": return node(`Cast to ${showType(e.type)}`, e.line, expr(e.e));
    }
  };
  const stmt = (s: CStmt): TreeNode => {
    switch (s.k) {
      case "decl": return node(`Declare ${s.name}`, s.line, s.init && expr(s.init));
      case "expr": return expr(s.e);
      case "empty": return node("Empty", s.line);
      case "block": return node("Block", s.line, ...s.body.map(stmt));
      case "if": return node("If", s.line, expr(s.c), stmt(s.then), s.else && stmt(s.else));
      case "while": return node("While", s.line, expr(s.c), stmt(s.body));
      case "dowhile": return node("DoWhile", s.line, stmt(s.body), expr(s.c));
      case "for": return node("For", s.line, s.init && stmt(s.init), s.c && expr(s.c), s.step && expr(s.step), stmt(s.body));
      case "return": return node("Return", s.line, s.e && expr(s.e));
      case "break": return node("Break", s.line);
      case "continue": return node("Continue", s.line);
    }
  };
  return node(
    "Program", 1,
    ...p.globals.map((g) => stmt(g)),
    ...p.functions.map((f) =>
      node(`Function ${f.name}(${f.params.map((q) => q.name).join(", ")})`, f.line, ...f.body.body.map(stmt))),
  );
}
