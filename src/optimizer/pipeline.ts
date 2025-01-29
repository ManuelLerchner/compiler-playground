import { cTree, parseC, type TreeNode } from "../c/parser";
import { decompile } from "./decompile";
import { buildCFG } from "./frontend";
import { showCommand, type CFG, type Edge } from "./ir";
import { solve, type Solution } from "./solver";
import { transformById, type Allocation, type AnyAnalysis, type Transform } from "./transforms";

export type Stage =
  | { kind: "cfg"; cfg: CFG }
  | { kind: "analysis"; cfg: CFG; analysis: AnyAnalysis; solution: Solution; for: Transform; round: number }
  | {
      kind: "transform"; cfg: CFG; transform: Transform; round: number;
      /** Edges that did not exist in this form before. */
      fresh: Set<Edge>;
      removed: string[];
      allocation?: Allocation;
    };

export type PipelineRun = {
  tree: TreeNode;
  stages: Stage[];
  code: string;
  /** Set when a stage failed; the stages before it are still valid. */
  error?: Error;
};

export const edgeLabel = (e: Edge) => showCommand(e.cmd);
const edgeKey = (e: Edge) => `${e.src.name}\u0000${edgeLabel(e)}\u0000${e.dst.name}`;
const MAX_ROUNDS = 20;

export function runPipeline(source: string, transforms: readonly string[]): PipelineRun {
  const program = parseC(source);
  let cfg = buildCFG(program);
  const stages: Stage[] = [{ kind: "cfg", cfg }];
  let error: Error | undefined;

  try {
    for (const tid of transforms) {
      const transform = transformById.get(tid);
      if (!transform) throw new Error(`Unknown transformation ${tid}`);
      for (let round = 1; round <= MAX_ROUNDS; round++) {
        const input = cfg;
        const next = input.clone();
        const solutions = new Map<string, Solution<any>>();
        for (const analysis of transform.analyses) {
          stages.push({ kind: "analysis", cfg: input, analysis, solution: solve(input, analysis, edgeLabel), for: transform, round });
          // the transformation rewrites `next`, so it needs the solution keyed by that graph's nodes
          solutions.set(analysis.id, solve(next, analysis, edgeLabel));
        }
        const before = new Set(input.edges.map(edgeKey));
        const outcome = transform.run(next, (a) => solutions.get(a.id)!);
        const after = new Set(next.edges.map(edgeKey));
        cfg = next;
        stages.push({
          kind: "transform", cfg, transform, round,
          fresh: new Set(next.edges.filter((e) => !before.has(edgeKey(e)))),
          removed: input.edges.filter((e) => !after.has(edgeKey(e))).map((e) => `${e.src.name} → ${e.dst.name}: ${edgeLabel(e) || "skip"}`),
          allocation: outcome?.allocation,
        });
        if (!outcome?.repeat) break;
      }
    }
  } catch (e) {
    error = e as Error;
  }
  return { tree: cTree(program), stages, code: decompile(cfg), error };
}
