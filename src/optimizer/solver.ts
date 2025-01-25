import type { Analysis, Problem } from "./analyses";
import type { CFG, Node } from "./ir";

export type Operation = "join" | "widen" | "narrow" | "refine";

export type SolverStep<S = unknown> = {
  node: Node;
  phase: "ascending" | "narrowing";
  op: Operation;
  before: S;
  after: S;
  changed: boolean;
  /** What each neighbouring edge contributed. */
  inputs: { from: Node; cmd: string; value: S }[];
  worklist: Node[];
};

export type Solution<S = unknown> = {
  problem: Problem<S>;
  initial: Map<Node, S>;
  states: Map<Node, S>;
  steps: SolverStep<S>[];
};

const MAX_STEPS = 20_000;

/** Worklist solver. Nodes are queued at most once, in reverse postorder of the analysis direction. */
export function solve<S>(cfg: CFG, analysis: Analysis<S>, label: (e: CFG["edges"][number]) => string): Solution<S> {
  const problem = analysis.prepare(cfg);
  const forward = analysis.direction === "forward";
  const preds = (n: Node) => (forward ? cfg.in(n) : cfg.out(n));
  const succs = (n: Node) => (forward ? cfg.out(n).map((e) => e.dst) : cfg.in(n).map((e) => e.src));
  const isSource = (n: Node) => (forward ? !!n.start : !!n.end);

  const order = reversePostorder(cfg, forward);
  const rank = new Map(order.map((n, i) => [n, i]));
  const heads = problem.widen ? cfg.loopHeads() : new Set<Node>();
  const initial = new Map(order.map((n) => [n, isSource(n) ? problem.start(n) : problem.bot]));
  const states = new Map(initial);
  const steps: SolverStep<S>[] = [];

  const run = (phase: SolverStep["phase"], limit: number) => {
    let worklist = [...order];
    while (worklist.length) {
      if (steps.length >= limit) {
        if (phase === "narrowing") return; // every intermediate result is already sound
        throw new Error(`${analysis.title} did not stabilise after ${limit} steps`);
      }
      const node = worklist.shift()!;
      const before = states.get(node)!;
      const edges = preds(node);
      const inputs = edges.map((e) => {
        const from = forward ? e.src : e.dst;
        return { from, cmd: label(e), value: problem.transfer(states.get(from)!, e) };
      });
      const incoming = inputs.reduce((acc, x) => problem.join(acc, x.value), isSource(node) ? problem.start(node) : problem.bot);
      const head = heads.has(node);
      const op: Operation = phase === "ascending" ? (head ? "widen" : "join") : head ? "narrow" : "refine";
      const after =
        op === "widen" ? problem.widen!(before, problem.join(before, incoming))
        : op === "narrow" ? problem.narrow!(before, incoming)
        : op === "refine" ? incoming
        : problem.join(before, incoming);
      const changed = !problem.eq(before, after);
      if (changed) {
        states.set(node, after);
        worklist = [...new Set([...worklist, ...succs(node)])].sort((a, b) => rank.get(a)! - rank.get(b)!);
      }
      steps.push({ node, phase, op, before, after: changed ? after : before, changed, inputs, worklist });
    }
  };

  run("ascending", MAX_STEPS);
  if (problem.narrow && heads.size) run("narrowing", steps.length + 10 * order.length);
  return { problem, initial, states, steps };
}

export function reversePostorder(cfg: CFG, forward = true): Node[] {
  const next = (n: Node) => (forward ? cfg.out(n).map((e) => e.dst) : cfg.in(n).map((e) => e.src));
  const nodes = cfg.nodes();
  const roots = nodes.filter((n) => (forward ? n.start : n.end));
  const seen = new Set<Node>();
  const post: Node[] = [];
  const visit = (root: Node) => {
    if (seen.has(root)) return;
    seen.add(root);
    const stack = [{ n: root, succ: next(root) }];
    while (stack.length) {
      const top = stack.at(-1)!;
      const m = top.succ.shift();
      if (!m) post.push(stack.pop()!.n);
      else if (!seen.has(m)) {
        seen.add(m);
        stack.push({ n: m, succ: next(m) });
      }
    }
  };
  // nodes the roots cannot reach still need a state, but should not run first
  for (const n of nodes) if (!roots.includes(n) && !reachable(roots, next).has(n)) visit(n);
  roots.toReversed().forEach(visit);
  return post.reverse();
}

function reachable(roots: Node[], next: (n: Node) => Node[]): Set<Node> {
  const seen = new Set(roots);
  for (const n of seen) for (const m of next(n)) seen.add(m);
  return seen;
}
