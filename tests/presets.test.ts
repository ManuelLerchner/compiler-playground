import { describe, expect, test } from "vitest";
import { MACHINES, type MachineId } from "../src/machines";
import { MACHINE_PRESETS } from "../src/machines/presets";
import { Session } from "../src/machines/session";
import { ANALYSES, TRANSFORMS as TEXTS } from "../src/optimizer/explain";
import { runPipeline } from "../src/optimizer/pipeline";
import { OPTIMIZER_PRESETS } from "../src/optimizer/presets";
import { TRANSFORMS } from "../src/optimizer/transforms";
import { pageAt, WORKBENCHES } from "../src/ui/pages";
import { checkPipeline } from "./semantics";

const RESULTS: Record<string, string> = {
  "minic/fac": "24", "minic/fib": "5", "minic/array": "30", "minic/dot": "16", "minic/list": "60", "minic/swap": "83",
  "mama/closure": "59", "mama/square": "380", "mama/fac": "720", "mama/fib": "8", "mama/map": "[1; 4; 9; 16; 25; 36]",
  "mama/infinite": "10", "mama/pairs": "(1, (2, 3))",
  "wim/app": "X = [], Y = [a, b, d]\nX = [a], Y = [b, d]\nX = [a, b], Y = [d]\nX = [a, b, d], Y = []",
  "wim/backtrack": "Yes", "wim/cut": "R = wet", "wim/peano": "X = s(0)", "wim/occurs": "No",
  "wim/relatives": [
    ["irmgard", "elmar"], ["elmar", "irmgard"], ["elisabeth", "oswald"], ["oswald", "elisabeth"], ["maria", "peter"], ["peter", "maria"],
  ].map(([x, y]) => `X = ${x}, Y = ${y}`).join("\n"),
};

describe("machine presets", () => {
  const all = (Object.keys(MACHINE_PRESETS) as MachineId[]).flatMap((m) => MACHINE_PRESETS[m].map((p) => [`${m}/${p.id}`, m, p] as const));
  test.each(all)("%s", (key, machine, p) => {
    const s = new Session(MACHINES[machine].compile(p.source, { lazy: !!p.lazy }));
    expect(s.error).toBeUndefined();
    expect(s.result?.value).toBe(RESULTS[key]);
    for (const i of s.program.code) {
      const info = MACHINES[machine].ops[i.op];
      expect(info, i.op).toBeDefined();
      expect(info!.args?.length ?? 0, i.op).toBe(i.args.length);
    }
    for (let k = 0; k <= s.length; k++) {
      const { segments } = s.at(k).view();
      for (const c of segments.flatMap((x) => x.cells)) {
        if (c.label === "" && c.v !== undefined) throw new Error(`State ${k}: cell ${c.addr} has no label`);
      }
    }
  });
});

test.each(Object.entries(MACHINES))("%s describes its instructions without concrete arguments", (_, { ops }) => {
  for (const [op, o] of Object.entries(ops)) expect(o.text(o.args ?? []), op).not.toMatch(/undefined|NaN/);
});

test("paths lead to their page", () => {
  for (const p of WORKBENCHES) expect(pageAt(`${p.path}/`)).toBe(p);
  expect(pageAt("/machines")?.machine).toBe("minic");
  expect(pageAt("/")).toBeUndefined();
});

describe("optimizer presets", () => {
  test.each(OPTIMIZER_PRESETS.map((p) => [p.id, p] as const))("%s", (_, p) => {
    const run = runPipeline(p.source, p.pipeline);
    expect(run.error).toBeUndefined();
    expect(checkPipeline(p.source, p.pipeline, [1, 2, 3, 4, 5, 6]).compared).toBeGreaterThan(0);
    expect(run.code).not.toContain("goto");
  });
  test("every phase has an explanation", () => {
    for (const t of TRANSFORMS) {
      expect(TEXTS[t.id], t.id).toBeDefined();
      for (const a of t.analyses) expect(ANALYSES[a.id], a.id).toBeDefined();
    }
  });
  test.each(["interval_analysis", "very_busy_loop_invariant", "big_program", "inline", "tail_recursive"])("prints %s", (id) => {
    const p = OPTIMIZER_PRESETS.find((x) => x.id === id)!;
    expect(runPipeline(p.source, p.pipeline).code).toMatchSnapshot();
  });
});
