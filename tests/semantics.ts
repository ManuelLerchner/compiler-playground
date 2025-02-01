import { expect } from "vitest";
import { parseC } from "../src/c/parser";
import { intervalOf, type Constants, type Intervals } from "../src/optimizer/analyses";
import { decompile } from "../src/optimizer/decompile";
import { buildCFG } from "../src/optimizer/frontend";
import { execute, type Outcome } from "../src/optimizer/interp";
import type { CFG, Node } from "../src/optimizer/ir";
import { runPipeline, type Stage } from "../src/optimizer/pipeline";
import { inputs } from "./helpers";

const observable = (o: Outcome) => ({ status: o.status, result: o.result, memory: o.memory });

/** Throws if a state reached at run time is missing from the abstract state. Plain checks: this is the hot path. */
function checkSound(s: Extract<Stage, { kind: "analysis" }>, at: Node, env: ReadonlyMap<string, number>, context: string) {
  const state = s.solution.states.get(at);
  const fail = (why: string): never => {
    throw new Error(`${s.analysis.id} is unsound at ${at.name}: ${why}\n${context}`);
  };
  if (state === null) fail("the point is reachable");
  for (const [v, x] of env) {
    if (s.analysis.id === "constants") {
      const c = (state as NonNullable<Constants>).vars.get(v);
      if (c !== undefined && c !== x) fail(`${v} is ${x}, not ${c}`);
    } else {
      const [l, u] = intervalOf({ k: "id", name: v }, state as NonNullable<Intervals>);
      if (x < l || x > u) fail(`${v} = ${x} is outside [${l}, ${u}]`);
    }
  }
}

/** Runs every stage of a pipeline and the regenerated code against the original program. */
export function checkPipeline(source: string, transforms: string[], seeds: number[]): { compared: number; gotos: boolean } {
  const run = runPipeline(source, transforms);
  if (run.error) throw new Error(`${run.error.message}\n${transforms}\n${source}`, { cause: run.error });
  const original = run.stages[0]!.cfg;
  const sourceNames = original.variables().union(new Set(["result"]));
  const mayBeUnset = (n: string) => sourceNames.has(n);
  let compared = 0;
  const gotos = run.code.includes("goto");

  for (const seed of seeds) {
    const input = inputs(seed);
    const base = execute(original, { input, mayBeUnset, fuel: 2000 });
    if (base.status !== "done") continue;
    compared++;
    const context = (what: string) => `${what}, ${transforms}, seed ${seed}\n${source}`;
    const same = (cfg: CFG, what: string, allowUnset = mayBeUnset) => {
      let o: Outcome;
      try {
        o = execute(cfg, { input, mayBeUnset: allowUnset, fuel: 50_000 });
      } catch (e) {
        throw new Error(`${(e as Error).message}: ${context(what)}`, { cause: e });
      }
      expect(observable(o), context(what)).toEqual(observable(base));
    };
    for (const s of run.stages) {
      if (s.kind === "transform") same(s.cfg, `after ${s.transform.id}`);
      if (s.kind === "analysis" && (s.analysis.id === "intervals" || s.analysis.id === "constants")) {
        execute(s.cfg, { input, mayBeUnset, fuel: 50_000, visit: (n, env) => checkSound(s, n, env, context("")) });
      }
    }
    if (!gotos) {
      const last = run.stages.at(-1)!.cfg;
      const again = buildCFG(parseC(decompile(last)));
      again.liveOut = new Map(last.liveOut);
      again.liveIn = new Map(last.liveIn);
      same(again, `regenerated code\n${run.code}\n--- from`, () => true);
    }
  }
  return { compared, gotos };
}

export const FULL = ["T4", "T5", "T6", "T1.1", "T1.2", "T3", "T2", "T5.1", "T5.2", "T3", "T2", "T0"];
export const SSA = ["SSA.1", "SSA.2", "SSA.3", "RA", "T0"];
