import { describe, expect, test } from "vitest";
import { MACHINES, type MachineId } from "../src/machines";
import { Session } from "../src/machines/session";
import { SourceError } from "../src/lexer";

const run = (id: MachineId, src: string, lazy = false, limit?: number) => new Session(MACHINES[id].compile(src, { lazy }), limit);
const value = (id: MachineId, src: string, lazy = false) => {
  const s = run(id, src, lazy);
  return s.error ?? (s.truncated ? "still running" : s.result!.value);
};
const c = (body: string, before = "") => value("minic", `${before}\nint main() {\n${body}\n}`);

describe("MiniC", () => {
  test.each([
    ["return 7 / 2 * 2 + 7 % 4;", "9"],
    ["return -7 / 2;", "-3"],
    ["return 2147483647 + 1;", "-2147483648"],
    ["int x = 3; int y = x = 5; return x * 10 + y;", "55"],
    ["int a[5]; int i; for (i = 0; i < 5; i++) a[i] = i * i; return a[0] + a[1] + a[2] + a[3] + a[4];", "30"],
    ["int m[2][3]; m[1][2] = 7; int* p = m[1]; return *(p + 2);", "7"],
    ["int* p = malloc(3); p[0] = 4; *(p + 1) = 5; p[2] = 6; return p[0] * 100 + p[1] * 10 + p[2];", "456"],
    ["int x = 1; { int x = 2; x = 3; } return x;", "1"],
    ["int i = 0; int s = 0; while (1) { i++; if (i == 3) continue; if (i > 5) break; s += i; } return s;", "12"],
    ["int i = 0; do { i++; if (i == 2) continue; } while (i < 4); return i;", "4"],
    ["int s = 0; for (int i = 0; i < 6; i++) { if (i % 2) continue; s += i; } return s;", "6"],
    ["int a[4]; int* p = &a[3]; int* q = &a[1]; return p - q;", "2"],
    ["return 0 && 1 / 0;", "0"],
    ["return 1 || 1 / 0;", "1"],
    ["return 5 && 3;", "1"],
    ["return !(3 > 2) + (2 != 3);", "1"],
    ["int x; x = 0;", "0"],
  ])("%s", (body, result) => expect(c(body)).toBe(result));

  test("calls without arguments keep the operand below them", () => {
    expect(c("return 10 + one();", "int one() { return 1; }")).toBe("11");
    expect(c("return 10 - f(1, 2, 3) * one();", "int one() { return 1; }\nint f(int a, int b, int c) { return a * 100 + b * 10 + c; }")).toBe("-113");
  });
  test("structs and linked lists", () => {
    expect(c(
      "struct node* l = 0; for (int i = 1; i <= 4; i++) { struct node* n = malloc(sizeof(struct node)); n->v = i; n->next = l; l = n; } int s = 0; while (l != 0) { s = s * 10 + l->v; l = l->next; } return s;",
      "struct node { int v; struct node* next; };",
    )).toBe("4321");
    expect(c("struct p q; q.x = 3; q.y[1] = 4; struct p* r = &q; return r->x * 10 + r->y[1];", "struct p { int x; int y[2]; };")).toBe("34");
  });
  test("globals start at zero and can have initialisers", () => expect(c("return g * 10 + h;", "int g = 4; int h;")).toBe("40"));
  test("void functions, swap through pointers", () =>
    expect(c("int a = 1; int b = 2; swap(&a, &b); return a * 10 + b;", "void swap(int* x, int* y) { int t = *x; *x = *y; *y = t; }")).toBe("21"));
  test.each([
    ["return 1 / 0;", /Division by zero/],
    ["int x; return x;", /x is read before it has a value/],
    ["int* p = 77; *p = 1; return 0;", /neither the stack nor/],
  ])("run-time error: %s", (body, message) => expect(c(body)).toMatch(message));
  test("endless recursion overflows the stack", () => expect(c("return f(1);", "int f(int n) { return f(n + 1); }")).toMatch(/Stack overflow/));
  test("endless loops hit the step limit", () => expect(run("minic", "int main() { while (1) ; }", false, 5000).truncated).toBe(true));
  test.each([
    ["int main() { return y; }", 1], ["int main() {\n return f(); }", 2], ["int main() {\n\n int x\n return 1; }", 4],
    ["int f(int a) { return a; }\nint main() { return f(); }", 2],
  ])("reports the line of %j", (src, line) => {
    let error: unknown;
    try { run("minic", src); } catch (e) { error = e; }
    expect(error).toBeInstanceOf(SourceError);
    expect((error as SourceError).line).toBe(line);
  });
});

const LISTS = `let rec map f l = match l with [] -> [] | h :: t -> f h :: map f t
let rec app a b = match a with [] -> b | h :: t -> h :: app t b\n`;

describe.each([["call-by-value", false], ["call-by-name", true]] as const)("MaMa, %s", (_, lazy) => {
  test.each([
    ["let a = 17 in let f = fun b -> a + b in f 42", "59"],
    ["let rec fac = fun x a -> if x <= 1 then a else fac (x - 1) (a * x) in fac 10 1", "3628800"],
    ["let rec fib n = if n < 2 then n else fib (n - 1) + fib (n - 2) in fib 9", "34"],
    ["let add x y z = x * 100 + y * 10 + z in let a = add 1 in let b = a 2 in b 3", "123"],
    ["let id x = x in id id id 5", "5"],
    ["let k x = fun y -> x in k 1 2", "1"],
    ["let twice f x = f (f x) in twice (twice (fun x -> x * 2)) 1", "16"],
    ["let rec even n = if n = 0 then true else odd (n - 1) and odd n = if n = 0 then false else even (n - 1) in even 7", "0"],
    ["let (a, b) = (3, 4) in a * 10 + b", "34"],
    ["let t = (1, (2, 3)) in #0 (#1 t)", "2"],
    ["let x = 1 in let y = x + 1 in let x = 5 in x * 10 + y", "52"],
    ["not (1 = 2) && (3 > 2 || 1 / 0 = 1)", "1"],
    ["let f x = let g y = x + y in g in f 3 4", "7"],
    ["-3 * 2 + 10 mod 4", "-4"],
    [`${LISTS}let rec sum l = match l with [] -> 0 | h :: t -> h + sum t in sum (app (map (fun x -> x * x) [1; 2; 3]) [10])`, "24"],
    ["fun x -> x", "<fun>"],
    ["[]", "[]"],
  ])("%s", (src, result) => expect(value("mama", src, lazy)).toBe(result));
  test.each([
    ["1 2", /not one/], ["let f x = x in f + 1", /where a number is needed/], ["1 / 0", /Division by zero/], ["#3 (1, 2)", /no component/],
  ])("run-time error: %s", (src, message) => expect(value("mama", src, lazy)).toMatch(message));
});

describe("MaMa, evaluation order", () => {
  test("call-by-value builds the whole list, call-by-name only what is asked for", () => {
    const src = `${LISTS}in app (map (fun x -> x * x) [1; 2]) [3]`;
    expect(value("mama", src)).toBe("[1; 4; 3]");
    expect(value("mama", src, true)).toBe("[…; …]");
  });
  test("only call-by-name ignores an unused failing argument", () => {
    expect(value("mama", "let k x y = x in k 1 (1 / 0)", true)).toBe("1");
    expect(value("mama", "let k x y = x in k 1 (1 / 0)")).toMatch(/Division/);
  });
  test("a closure is computed once", () => {
    const s = run("mama", "let x = print 5 in x + x + x", true);
    expect(s.output.map((o) => o.text)).toEqual(["5"]);
  });
  test("infinite lists under call-by-name", () => {
    const src = "let rec from n = n :: from (n + 1) and take k l = if k = 0 then [] else match l with [] -> [] | h :: t -> h :: take (k - 1) t in let rec sum l = match l with [] -> 0 | h :: t -> h + sum t in sum (take 5 (from 1))";
    expect(value("mama", src, true)).toBe("15");
  });
  test("self-dependent values are reported", () => {
    expect(value("mama", "let rec x = x + 1 in x", true)).toMatch(/itself|still running/);
    expect(() => run("mama", "let rec x = 1 in x")).toThrow(/Only functions|only functions/);
  });
});

const solutions = (src: string) => run("wim", src).output.map((o) => o.text);
const APP = "app([], Y, Y).\napp([H|T], Y, [H|Z]) :- app(T, Y, Z).\n";

describe("WiM", () => {
  test("append in both directions", () => {
    expect(solutions(`${APP}?- app([a, b], [c], Z).`)).toEqual(["Z = [a, b, c]", "No more solutions"]);
    expect(solutions(`${APP}?- app(X, Y, [1, 2]).`)).toEqual([
      "X = [], Y = [1, 2]", "X = [1], Y = [2]", "X = [1, 2], Y = []", "No more solutions",
    ]);
  });
  test("ground queries answer yes or no", () => {
    expect(solutions("p(a).\n?- p(a).")).toEqual(["Yes", "No more solutions"]);
    expect(solutions("p(a).\n?- p(b).")).toEqual(["No"]);
  });
  test("backtracking undoes bindings through the trail", () => {
    expect(solutions("p(1). p(2). p(3).\nq(2). q(3).\n?- p(X), q(X), p(Y), X = Y.")).toEqual(["X = 2, Y = 2", "X = 3, Y = 3", "No more solutions"]);
  });
  test("bindings below structures", () => {
    expect(solutions("p(f(X, g(Y)), X, Y).\n?- p(Z, a, b).")).toEqual(["Z = f(a, g(b))", "No more solutions"]);
    expect(solutions("?- f(X, b) = f(a, Y), X = Z.")).toEqual(["X = a, Y = b, Z = a", "No more solutions"]);
    expect(solutions("same(X, X).\n?- same(f(A, 2), f(1, B)).")).toEqual(["A = 1, B = 2", "No more solutions"]);
  });
  test("cut commits to the clause, also for a single clause", () => {
    expect(solutions("p(1). p(2).\nfirst(X) :- p(X), !.\n?- first(X).")).toEqual(["X = 1", "No more solutions"]);
    expect(solutions("max(big, _, big) :- !.\nmax(_, Y, Y).\n?- max(big, small, Z).")).toEqual(["Z = big", "No more solutions"]);
    expect(solutions("p(1). p(2).\nfirst(X) :- p(X), !.\n?- p(Y), first(X).")).toEqual(["Y = 1, X = 1", "Y = 2, X = 1", "No more solutions"]);
    expect(solutions("p(1). p(2). r(5). r(6).\nq(X, Y) :- p(X), !, r(Y).\n?- q(X, Y).")).toEqual(["X = 1, Y = 5", "X = 1, Y = 6", "No more solutions"]);
  });
  test("occurs check", () => {
    expect(solutions("?- X = f(X).")).toEqual(["No"]);
    expect(solutions("?- X = Y, Y = f(X).")).toEqual(["No"]);
    expect(solutions("p(X, f(X)).\n?- p(Y, Y).")).toEqual(["No"]);
    expect(solutions("?- X = X.")).toHaveLength(2);
  });
  test("deterministic recursion, Peano addition", () => {
    expect(solutions("add(0, Y, Y).\nadd(s(X), Y, s(Z)) :- add(X, Y, Z).\n?- add(X, s(0), s(s(s(0)))).")).toEqual(["X = s(s(0))", "No more solutions"]);
  });
  test("endless search is cut off", () => expect(run("wim", "p(X) :- p(X).\n?- p(1).", false, 5000).truncated).toBe(true));
  test("unknown predicates are reported", () => expect(() => run("wim", "?- nope(X).")).toThrow(/Unknown predicate nope\/1/));
});

describe("Session", () => {
  const fib = "int fib(int n) {\n  if (n <= 1) return n;\n  return fib(n - 1) + fib(n - 2);\n}\nint main() {\n  return fib(9);\n}";
  test("any state can be rebuilt, in any order", () => {
    const s = run("minic", fib);
    const forward = [1, 250, 401, s.length].map((k) => JSON.stringify(s.at(k).view()));
    const backward = [s.length, 401, 250, 1].map((k) => JSON.stringify(s.at(k).view()));
    expect(backward.reverse()).toEqual(forward);
    expect(s.at(250).now).toBe(250);
  });
  test("records the call tree with results", () => {
    const s = run("minic", fib);
    const calls = [...s.calls.values()];
    expect(calls).toHaveLength(110);
    expect(calls[1]).toMatchObject({ title: "fib(9)", result: "34", depth: 2 });
    expect(calls.every((c) => c.spans.length === 1 && c.spans[0]!.end === "return")).toBe(true);
  });
  test("step over and out follow the call depth", () => {
    const s = run("minic", fib);
    const inFib = [...s.calls.values()][1]!.spans[0]!.from;
    expect(s.depths[s.out(inFib)]).toBe(1);
    const call = s.pcs.findIndex((pc) => s.program.code[pc]?.op === "CALL");
    expect(s.program.code[s.pcs[s.over(call)]!]!.op).toBe("HALT");
  });
  test("Prolog calls fail, and choice points reopen them", () => {
    const s = run("wim", "p(1). p(2).\nq(2).\n?- p(X), q(X).");
    const p = [...s.calls.values()].find((c) => c.title.startsWith("p("))!;
    expect(p.spans.map((x) => x.end)).toEqual(["return", "return"]);
    expect([...s.calls.values()].filter((c) => c.title === "q(1)")[0]!.spans[0]!.end).toBe("fail");
  });
  test.each([
    ["minic", fib, false], ["mama", "let rec f n = if n = 0 then [] else let m = n - 1 in n :: f m in f 4", false],
    ["mama", "let rec f n = if n = 0 then 0 else let m = n - 1 in n + f m in f 4", true],
    ["wim", `${APP}?- app(X, Y, [1, 2]).`, false],
  ] as const)("every cell of every state has a label: %s", (id, src, lazy) => {
    const s = run(id, src, lazy);
    expect(s.error).toBeUndefined();
    for (let k = 0; k <= Math.min(s.length, 800); k++) {
      const v = s.at(k).view();
      const cells = v.segments.flatMap((x) => x.cells);
      expect(cells.map((x) => x.addr)).toEqual(cells.map((_, i) => i));
      const nameless = cells.filter((x) => x.label === "" && x.v !== undefined);
      expect(nameless, `state ${k}, ${JSON.stringify(s.program.code[s.pcs[k - 1]!])}`).toEqual([]);
    }
  });
});

test("WiM reports what unification and backtracking do internally", () => {
  const s = run("wim", "p(X) :- X = a.\np(X) :- X = b.\n?- p(Z), Z = b.");
  const events = Array.from({ length: s.length }, (_, k) => s.at(k + 1).events).flat();
  expect(events).toContain("Bind variable 0 to 1 (a)");
  expect(events).toContain("Variable 0 is older than the choice point: record it in the trail");
  expect(events).toContain("1 (a) is not the atom b: fail");
  expect(events).toContain("Trail: variable 0 becomes unbound again");
});
