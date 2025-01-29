import { show, type CFG, type Command, type Edge, type Expr, type Node } from "./ir";

type Out =
  | { k: "line"; text: string }
  | { k: "goto"; to: Node }
  | { k: "label"; at: Node }
  | { k: "if"; c: Expr; then: Out[]; else: Out[] }
  | { k: "loop"; body: Out[] }
  | { k: "while"; c: Expr; body: Out[] }
  | { k: "dowhile"; c: Expr; body: Out[] }
  | { k: "break" }
  | { k: "continue" };

const NEGATED: Record<string, string> = { "<": ">=", "<=": ">", ">": "<=", ">=": "<", "==": "!=", "!=": "==" };
const negate = (e: Expr): Expr =>
  e.k === "bin" && NEGATED[e.op] ? { ...e, op: NEGATED[e.op]! } : e.k === "un" && e.op === "!" ? e.e : { k: "un", op: "!", e };

/**
 * Rebuilds structured C from the graph. Every node is emitted once, at the first place that reaches it; any other jump
 * becomes fallthrough, `break`, `continue` or, as a last resort, `goto`. The result is therefore correct for every
 * graph and merely less pretty for irregular ones.
 */
export function decompile(cfg: CFG): string {
  const out: string[] = [];
  const locals = new Set(cfg.variables());
  if (cfg.edges.some((e) => e.cmd.k === "store" || e.cmd.k === "load")) out.push("int M[];");
  const globals = [...cfg.globals].filter((g) => locals.has(g));
  if (globals.length) out.push(`int ${globals.join(", ")};`);
  for (const g of globals) locals.delete(g);

  // main last, so that every function is defined before its use
  const starts = cfg.starts().sort((a, b) => Number(a.start === "main") - Number(b.start === "main"));
  for (const start of starts) {
    const { body, names } = decompileFunction(cfg, start);
    const own = [...names].filter((v) => locals.has(v) || v === "tmp").sort();
    if (out.length) out.push("");
    out.push(`void ${start.start}() {`);
    if (own.length) out.push(`  int ${own.join(", ")};`);
    out.push(...body, "}");
  }
  return out.join("\n");
}

function decompileFunction(cfg: CFG, start: Node): { body: string[]; names: Set<string> } {
  const nodes = new Set([start]);
  for (const n of nodes) for (const e of cfg.out(n)) nodes.add(e.dst);
  const names = new Set<string>();
  const postdom = immediatePostdominators(cfg, [...nodes]);
  const loops = naturalLoops(cfg, [...nodes]);
  const emitted = new Set<Node>();
  const labelled = new Set<Node>();
  type Loop = { head: Node; exit: Node | null };

  /** Transfers control to `n`, given that falling off the end of the current block reaches `next`. */
  const go = (n: Node, next: Node | null, loop: Loop | null): Out[] => {
    if (n === next) return [];
    if (loop?.exit === n) return [{ k: "break" }];
    if (loop?.head === n) return [{ k: "continue" }];
    if (n.end) return [{ k: "line", text: "return;" }];
    if (emitted.has(n)) {
      labelled.add(n);
      return [{ k: "goto", to: n }];
    }
    return emit(n, next, loop);
  };

  const emit = (n: Node, next: Node | null, loop: Loop | null): Out[] => {
    emitted.add(n);
    const body = loops.get(n);
    if (!body) return [{ k: "label", at: n }, ...step(n, next, loop)];
    const exits = [...body].flatMap((m) => cfg.out(m).map((e) => e.dst)).filter((m) => !body.has(m));
    const after = postdom.get(n);
    // code between leaving the loop and `after` is emitted in place, followed by a break
    const exit = (after && exits.length && !body.has(after) ? after : exits[0]) ?? null;
    const inner = step(n, n, { head: n, exit });
    return [{ k: "label", at: n }, tidyLoop(inner), ...(exit ? go(exit, next, loop) : [])];
  };

  const step = (n: Node, next: Node | null, loop: Loop | null): Out[] => {
    const edges = cfg.out(n);
    if (!edges.length) return n.end ? [] : [{ k: "line", text: "for (;;) ;" }];
    if (edges.length === 1) return [...command(edges[0]!.cmd), ...go(edges[0]!.dst, next, loop)];
    const yes = edges.find((e) => e.cmd.k === "pos") as Edge & { cmd: { k: "pos" } };
    const no = edges.find((e) => e.cmd.k === "neg")!;
    const join = postdom.get(n) ?? null;
    const usable = join && !emitted.has(join) && !join.end && join !== loop?.exit && join !== loop?.head && join !== next
      && (!loop || loops.get(loop.head)!.has(join));
    const merge = usable ? join : next;
    const thenBranch = go(yes.dst, merge, loop);
    const elseBranch = go(no.dst, merge, loop);
    const c = yes.cmd.e;
    const s: Out[] =
      leaves(elseBranch) && thenBranch.length ? [{ k: "if", c: negate(c), then: elseBranch, else: [] }, ...thenBranch]
      : leaves(thenBranch) ? [{ k: "if", c, then: thenBranch, else: [] }, ...elseBranch]
      : thenBranch.length || !elseBranch.length ? [{ k: "if", c, then: thenBranch, else: elseBranch }]
      : [{ k: "if", c: negate(c), then: elseBranch, else: [] }];
    return [...s, ...(usable ? go(join, next, loop) : [])];
  };

  const end = [...nodes].find((n) => n.end) ?? null;
  const code = go(start, end, null);
  for (const n of nodes) {
    for (const e of cfg.out(n)) {
      for (const v of commandVars(e.cmd)) names.add(v);
    }
  }
  return { body: print(code, 1, labelled), names };
}

function commandVars(c: Command): string[] {
  const text = command(c).map((l) => (l.k === "line" ? l.text : "")).join(" ");
  const cond = c.k === "pos" || c.k === "neg" ? show(c.e) : "";
  return `${text} ${cond}`.match(/[A-Za-z_]\w*(?!\w|\(|\[)/g) ?? [];
}

function command(c: Command): Out[] {
  const line = (text: string): Out[] => [{ k: "line", text }];
  switch (c.k) {
    case "assign":
      return line(`${c.lhs.name} = ${show(c.rhs)};`);
    case "load":
      return line(`${c.lhs.name} = M[${show(c.addr)}];`);
    case "store":
      return line(`M[${show(c.addr)}] = ${show(c.rhs)};`);
    case "call":
      return line(`${c.fn}();`);
    case "par":
      return sequentialise(c.assigns).flatMap(line);
    case "skip":
    case "pos":
    case "neg":
      return [];
  }
}

/** Orders simultaneous copies so that no value is overwritten before it is read; cycles go through `tmp`. */
export function sequentialise(assigns: { lhs: { name: string }; rhs: Expr }[]): string[] {
  let pending = assigns.map((a) => ({ to: a.lhs.name, from: show(a.rhs) })).filter((a) => a.to !== a.from);
  const out: string[] = [];
  while (pending.length) {
    const free = pending.find((a) => !pending.some((b) => b !== a && b.from === a.to));
    if (free) {
      out.push(`${free.to} = ${free.from};`);
      pending = pending.filter((a) => a !== free);
    } else {
      const { to } = pending[0]!;
      out.push(`tmp = ${to};`);
      pending = pending.map((a) => (a.from === to ? { ...a, from: "tmp" } : a));
    }
  }
  return out;
}

/** A lone jump: what follows the branch needs no `else` then. */
const leaves = (b: Out[]) => b.length === 1 && (b[0]!.k === "break" || b[0]!.k === "continue");
const isBreak = (b: Out[]) => b.length === 1 && b[0]!.k === "break";

/** Recognises `while` and `do … while` in `for (;;)` loops. */
function tidyLoop(body: Out[]): Out {
  const first = body.findIndex((s) => s.k !== "label");
  const head = body[first];
  if (head?.k === "if") {
    const rest = body.slice(first + 1);
    if (isBreak(head.else)) return { k: "while", c: head.c, body: [...head.then, ...rest] };
    if (isBreak(head.then)) return { k: "while", c: negate(head.c), body: [...head.else, ...rest] };
  }
  const last = body.at(-1);
  // `continue` would jump to the condition of a do-while instead of the loop head
  if (last?.k === "if" && !hasContinue(body)) {
    if (!last.then.length && isBreak(last.else)) return { k: "dowhile", c: last.c, body: body.slice(0, -1) };
    if (isBreak(last.then) && !last.else.length) return { k: "dowhile", c: negate(last.c), body: body.slice(0, -1) };
  }
  return { k: "loop", body };
}
const hasContinue = (body: Out[]): boolean =>
  body.some((s) => s.k === "continue" || (s.k === "if" && (hasContinue(s.then) || hasContinue(s.else))));

function print(body: Out[], depth: number, labelled: Set<Node>): string[] {
  const pad = "  ".repeat(depth);
  return body.flatMap((s): string[] => {
    const inner = (b: Out[]) => print(b, depth + 1, labelled);
    switch (s.k) {
      case "line":
        return [pad + s.text];
      case "break":
      case "continue":
        return [`${pad}${s.k};`];
      case "goto":
        return [`${pad}goto ${s.to.name};`];
      case "label":
        return labelled.has(s.at) ? [`${pad}${s.at.name}: ;`] : [];
      case "loop":
        return [`${pad}while (1) {`, ...inner(s.body), `${pad}}`];
      case "while":
        return [`${pad}while (${show(s.c)}) {`, ...inner(s.body), `${pad}}`];
      case "dowhile":
        return [`${pad}do {`, ...inner(s.body), `${pad}} while (${show(s.c)});`];
      case "if": {
        const then = [`${pad}if (${show(s.c)}) {`, ...inner(s.then)];
        const only = s.else.filter((x) => x.k !== "label" || labelled.has(x.at));
        if (!only.length) return [...then, `${pad}}`];
        if (only.length === 1 && only[0]!.k === "if") {
          const chained = print(only, depth, labelled);
          return [...then, `${pad}} else ${chained[0]!.trimStart()}`, ...chained.slice(1)];
        }
        return [...then, `${pad}} else {`, ...inner(s.else), `${pad}}`];
      }
    }
  });
}

function immediatePostdominators(cfg: CFG, nodes: Node[]): Map<Node, Node> {
  const all = new Set(nodes);
  const post = new Map(nodes.map((n) => [n, n.end ? new Set([n]) : all]));
  for (let changed = true; changed; ) {
    changed = false;
    for (const n of nodes.toReversed()) {
      if (n.end) continue;
      const succ = cfg.out(n).map((e) => post.get(e.dst)!);
      const next = succ.length ? succ.reduce((a, b) => a.intersection(b)).union(new Set([n])) : new Set([n]);
      if (next.size !== post.get(n)!.size) {
        post.set(n, next);
        changed = true;
      }
    }
  }
  const result = new Map<Node, Node>();
  for (const n of nodes) {
    // the closest postdominator is the one with the most postdominators of its own
    const strict = [...post.get(n)!].filter((m) => m !== n);
    const best = strict.sort((a, b) => post.get(b)!.size - post.get(a)!.size)[0];
    if (best) result.set(n, best);
  }
  return result;
}

/** Loop bodies by head, for the back edges whose target dominates their source. */
function naturalLoops(cfg: CFG, nodes: Node[]): Map<Node, Set<Node>> {
  const heads = cfg.loopHeads();
  const loops = new Map<Node, Set<Node>>();
  for (const h of nodes.filter((n) => heads.has(n))) {
    const avoiding = new Set<Node>(nodes.filter((n) => n.start && n !== h));
    for (const n of avoiding) for (const e of cfg.out(n)) if (e.dst !== h) avoiding.add(e.dst);
    const body = new Set([h]);
    const work = cfg.in(h).map((e) => e.src).filter((n) => !avoiding.has(n) && nodes.includes(n));
    if (!work.length) continue; // irreducible entry
    while (work.length) {
      const n = work.pop()!;
      if (body.has(n)) continue;
      body.add(n);
      work.push(...cfg.in(n).map((e) => e.src));
    }
    loops.set(h, body);
  }
  return loops;
}
