import type { MachineId } from ".";

export type MachinePreset = { id: string; title: string; about: string; source: string; lazy?: boolean };

export const MACHINE_INFO: Record<MachineId, { title: string; language: string; summary: string; points: [string, string][]; /** Chapter of Wilhelm and Seidl that describes the machine. */ chapter: string }> = {
  minic: {
    title: "CMa", language: "MiniC",
    summary: "A stack machine for C. Every call puts a frame on the stack, malloc takes cells from the other end of memory.",
    points: [
      ["Frame", "Arguments first, then saved EP, saved FP and the return address, where FP points. Local variables follow above, then intermediate results."],
      ["Call", "The caller pushes the arguments, MARK saves the registers and CALL jumps. RETURN drops the frame and leaves the result in the place of the first argument."],
      ["Memory", "Stack and heap share cells 0 to 9999 and grow towards each other. ENTER checks that they cannot meet."],
    ],
    chapter: "https://doi.org/10.1007/978-3-642-14909-2_2",
  },
  mama: {
    title: "MaMa", language: "MiniOCaml",
    summary: "A machine for functional programs. The stack mostly holds references, the values live in the heap.",
    points: [
      ["Heap", "B is a number, V a vector or tuple, Nil and Cons build lists, F is a function with the variables it captured, C a closure: a computation that has not happened yet."],
      ["Application", "MARK opens a frame, the arguments go on it, APPLY enters the function. TARG notices missing arguments and returns a function waiting for the rest."],
      ["Call-by-name", "Arguments are passed as closures. EVAL computes one when its value is needed, and UPDATE overwrites it with the result. true and false are the numbers 1 and 0."],
    ],
    chapter: "https://doi.org/10.1007/978-3-642-14909-2_3",
  },
  wim: {
    title: "WiM", language: "MiniProlog",
    summary: "A machine for logic programs. Calls can fail, and failing goes back to the last choice that is still open.",
    points: [
      ["Heap", "A is an atom, S a structure, R a reference. A reference to itself is an unbound variable, and unification points it somewhere else."],
      ["Choice points", "A predicate with several clauses remembers how the heap and the trail looked. BP points at the newest such frame, and it stays on the stack after success."],
      ["Failure", "The machine returns to BP, resets the variables listed in the trail and tries the next clause. After each solution it fails on purpose to find the next."],
    ],
    chapter: "https://doi.org/10.1007/978-3-642-14909-2_4",
  },
};

export const MACHINE_PRESETS: Record<MachineId, MachinePreset[]> = {
  minic: [
    { id: "fac", title: "Factorial", about: "Every call adds a frame until n reaches 0, then the results multiply on the way back.", source: `int out;

int fac(int n) {
  if (n <= 0) return 1;
  return n * fac(n - 1);
}

int main() {
  out = fac(4);
  print(out);
  return out;
}` },
    { id: "fib", title: "Fibonacci", about: "Two recursive calls per activation. The call diagram shows how often the same number is computed.", source: `int fib(int n) {
  if (n <= 1)
    return n;
  return fib(n - 1) + fib(n - 2);
}

int main() {
  int x = fib(5);
  print(x);
  return x;
}` },
    { id: "array", title: "Array through a pointer", about: "malloc returns the address of a block. A pointer then walks through it cell by cell.", source: `int main() {
  int n = 5;
  int* a = malloc(n);

  for (int i = 0; i < n; i++)
    a[i] = i * i;

  int sum = 0;
  int* p = a;
  while (p < a + n) {
    sum = sum + *p;
    p = p + 1;
  }
  return sum;
}` },
    { id: "dot", title: "Dot product", about: "Two arrays in the frame of main(). The function only receives their addresses.", source: `int dot(int* a, int* b, int n) {
  int sum = 0;
  for (int i = 0; i < n; i++)
    sum += a[i] * b[i];
  return sum;
}

int main() {
  int x[3];
  int y[3];
  for (int i = 0; i < 3; i++) {
    x[i] = i + 1;
    y[i] = 2 * i;
  }
  return dot(x, y, 3);
}` },
    { id: "list", title: "Linked list", about: "Each struct on the heap points to the one before it. Look at the heap as a graph.", source: `struct node {
  int value;
  struct node* next;
};

struct node* push(int value, struct node* next) {
  struct node* n = malloc(sizeof(struct node));
  n->value = value;
  n->next = next;
  return n;
}

int sum(struct node* l) {
  if (l == 0) return 0;
  return l->value + sum(l->next);
}

int main() {
  struct node* list = 0;
  for (int i = 1; i <= 3; i++)
    list = push(i * 10, list);
  return sum(list);
}` },
    { id: "swap", title: "Swap through pointers", about: "& passes the address of a local variable, so the callee can change the frame of its caller.", source: `void swap(int* a, int* b) {
  int t = *a;
  *a = *b;
  *b = t;
}

int main() {
  int x = 3;
  int y = 8;
  swap(&x, &y);
  return x * 10 + y;
}` },
  ],
  mama: [
    { id: "closure", title: "Captured variable", about: "f needs a after its definition is over. The function object keeps it in its globals vector.", source: `let a = 17 in
let f = fun b -> a + b in
f 42` },
    { id: "square", title: "Nested let", about: "The smallest example: two local variables on the stack, their values on the heap.", source: `let a = 19 in
let b = a * a in
a + b` },
    { id: "fac", title: "Partial application", about: "f gets only one of its two arguments. TARG packs it into a new function, and fac supplies the other one later.", source: `let fac =
  let rec f x y =
    if y < 1 then x
    else f (x * y) (y - 1)
  in f 1
in fac 6` },
    { id: "fib", title: "Fibonacci", about: "A recursive function refers to itself through a closure that REWRITE fills in afterwards.", source: `let rec fib n =
  if n <= 1 then n
  else fib (n - 1) + fib (n - 2)
in fib 6` },
    { id: "map", title: "map and append", about: "Builds lists on the heap, squares every element and prints them one by one.", source: `let rec app l y =
  match l with
    [] -> y
  | h :: t -> h :: app t y
in
let rec map f l =
  match l with
    [] -> []
  | h :: t -> f h :: map f t
in
map (fun x -> print x)
  (map (fun x -> x * x) (app [1; 2; 3] [4; 5; 6]))` },
    { id: "infinite", title: "Infinite list", lazy: true, about: "Only possible with call-by-name: from never finishes the list, take asks for four elements of it.", source: `let rec from n = n :: from (n + 1)
and take k l =
  if k = 0 then []
  else match l with
    [] -> []
  | h :: t -> h :: take (k - 1) t
and sum l =
  match l with
    [] -> 0
  | h :: t -> h + sum t
in sum (take 4 (from 1))` },
    { id: "pairs", title: "Tuples", about: "swap takes a pair apart and builds a new one.", source: `let swap p =
  let (a, b) = p in (b, a)
in
let t = swap (1, (2, 3)) in
(#1 t, #0 t)` },
  ],
  wim: [
    { id: "app", title: "Split a list", about: "app joins two lists. Asked backwards, it finds every way to split [a, b, d].", source: `app([], Y, Y).
app([H | T], Y, [H | Z]) :- app(T, Y, Z).

?- app(X, Y, [a, b, d]).` },
    { id: "backtrack", title: "Wrong turn", about: "The first clause of s fits b, the second would give a. Only one of them survives the later goal t(X).", source: `t(b).
p :- q(X), t(X).
q(X) :- s(X).
s(X) :- t(X).
s(a).

?- p.` },
    { id: "cut", title: "Cut", about: "branch commits to the first clause once its condition holds. Remove the ! and a second answer appears.", source: `holds(rain).

branch(X, wet) :- holds(X), !.
branch(_, dry).

?- branch(rain, R).` },
    { id: "relatives", title: "Family tree", about: "Two people are probably married if they have a child together. Many alternatives fail along the way.", source: `is_child(manuel, irmgard).
is_child(manuel, elmar).
is_child(evi, elisabeth).
is_child(evi, oswald).
is_child(irmgard, maria).
is_child(irmgard, peter).

different(X, Y) :- same(X, Y), !, fail.
different(_, _).
same(X, X).
fail :- a = b.

probably_married(X, Y) :-
  is_child(C, X),
  is_child(C, Y),
  different(X, Y).

?- probably_married(X, Y).` },
    { id: "peano", title: "Adding with s(s(0))", about: "Numbers as structures. The query asks which number plus 2 gives 3.", source: `add(0, Y, Y).
add(s(X), Y, s(Z)) :- add(X, Y, Z).

?- add(X, s(s(0)), s(s(s(0)))).` },
    { id: "occurs", title: "Occurs check", about: "X would have to contain itself. The check notices this, so the query fails instead of building an endless term.", source: `same(X, X).

?- same(Y, f(Y)).` },
  ],
};
