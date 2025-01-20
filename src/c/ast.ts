/** Syntax tree of the C subset shared by the optimizer and the MiniC machine. */

export type CType =
  | { k: "int" }
  | { k: "void" }
  | { k: "ptr"; to: CType }
  | { k: "arr"; of: CType; n: number | null }
  | { k: "struct"; name: string };

export type CExpr = { line: number } & (
  | { k: "num"; v: number }
  | { k: "id"; name: string }
  | { k: "un"; op: "-" | "!" | "*" | "&"; e: CExpr }
  | { k: "bin"; op: string; l: CExpr; r: CExpr }
  | { k: "assign"; l: CExpr; r: CExpr }
  | { k: "index"; a: CExpr; i: CExpr }
  | { k: "member"; e: CExpr; name: string; arrow: boolean }
  | { k: "call"; fn: string; args: CExpr[] }
  | { k: "sizeof"; type: CType }
  | { k: "cast"; type: CType; e: CExpr }
);

export type CDecl = { k: "decl"; line: number; name: string; type: CType; init?: CExpr };

export type CStmt = { line: number } & (
  | CDecl
  | { k: "expr"; e: CExpr }
  | { k: "empty" }
  | { k: "block"; body: CStmt[] }
  | { k: "if"; c: CExpr; then: CStmt; else?: CStmt }
  | { k: "while"; c: CExpr; body: CStmt }
  | { k: "dowhile"; c: CExpr; body: CStmt }
  | { k: "for"; init?: CStmt; c?: CExpr; step?: CExpr; body: CStmt }
  | { k: "return"; e?: CExpr }
  | { k: "break" }
  | { k: "continue" }
);

export type CFunction = {
  k: "fn";
  line: number;
  name: string;
  ret: CType;
  params: { name: string; type: CType }[];
  body: Extract<CStmt, { k: "block" }>;
};

export type CProgram = {
  structs: Map<string, { name: string; type: CType }[]>;
  globals: CDecl[];
  functions: CFunction[];
};

export function showType(t: CType): string {
  switch (t.k) {
    case "int":
    case "void":
      return t.k;
    case "ptr":
      return `${showType(t.to)}*`;
    case "arr":
      return `${showType(t.of)}[${t.n ?? ""}]`;
    case "struct":
      return `struct ${t.name}`;
  }
}

const PREC: Record<string, number> = {
  "||": 1, "&&": 2, "==": 3, "!=": 3, "<": 4, "<=": 4, ">": 4, ">=": 4, "+": 5, "-": 5, "*": 6, "/": 6, "%": 6,
};
export const binaryPrecedence = (op: string): number => PREC[op] ?? 0;

export function showCExpr(e: CExpr, outer = 0): string {
  switch (e.k) {
    case "num":
      return String(e.v);
    case "id":
      return e.name;
    case "un":
      // `--x` would read as a decrement
      return e.op === "-" && e.e.k === "un" && e.e.op === "-" ? `-(${showCExpr(e.e)})` : `${e.op}${showCExpr(e.e, 7)}`;
    case "bin": {
      const p = binaryPrecedence(e.op);
      const s = `${showCExpr(e.l, p)} ${e.op} ${showCExpr(e.r, p + 1)}`;
      return p < outer ? `(${s})` : s;
    }
    case "assign": {
      const s = `${showCExpr(e.l)} = ${showCExpr(e.r)}`;
      return outer > 0 ? `(${s})` : s;
    }
    case "index":
      return `${showCExpr(e.a, 8)}[${showCExpr(e.i)}]`;
    case "member":
      return `${showCExpr(e.e, 8)}${e.arrow ? "->" : "."}${e.name}`;
    case "call":
      return `${e.fn}(${e.args.map((a) => showCExpr(a)).join(", ")})`;
    case "sizeof":
      return `sizeof(${showType(e.type)})`;
    case "cast":
      return `(${showType(e.type)}) ${showCExpr(e.e, 7)}`;
  }
}
