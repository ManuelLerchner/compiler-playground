import { describe, expect, test } from "vitest";
import { parseC } from "../src/c/parser";
import {
  availableExpressions, constantPropagation, intervalAnalysis, liveVariables, predominators, reachingDefinitions,
  trueLiveVariables, veryBusyExpressions, type Constants, type Intervals,
} from "../src/optimizer/analyses";
import { buildCFG } from "../src/optimizer/frontend";
import { showCommand, type CFG, type Node } from "../src/optimizer/ir";
import { solve } from "../src/optimizer/solver";
import type { AnyAnalysis } from "../src/optimizer/transforms";
import oracle from "./fixtures/python-oracle.json";
import { EXAMPLES } from "./helpers";

type Entry = { edges: string[][]; start: string[] } & Record<string, Record<string, any>>;
const squash = (s: string) => s.replace(/\s+/g, "");
const label = (n: string) => (n === ";" ? "" : n);
const byLabel = (a: readonly [string, unknown], b: readonly [string, unknown]) => (a[0] < b[0] ? -1 : 1);

/** Matches both graphs from their entries along equal commands; returns Python name -> node. */
function align(cfg: CFG, py: Entry): Map<string, Node> {
  const map = new Map<string, Node>();
  const work = py.start.map((s) => [s, cfg.entry(s.replace(/_entry_\d+$/, ""))!] as [string, Node]);
  while (work.length) {
    const [p, n] = work.pop()!;
    if (map.has(p)) {
      expect(map.get(p)).toBe(n);
      continue;
    }
    map.set(p, n);
    const theirs = py.edges.filter((e) => e[0] === p).map((e) => [label(e[1]!), e[2]!] as const).sort(byLabel);
    const ours = cfg.out(n).map((e) => [label(squash(showCommand(e.cmd))), e.dst] as const).sort(byLabel);
    expect(ours.map((o) => o[0])).toEqual(theirs.map((t) => t[0]));
    theirs.forEach((t, i) => work.push([t[1], ours[i]![1]]));
  }
  expect(map.size).toBe(cfg.nodes().length);
  return map;
}

/**
 * Points where the Python result is unsound, so agreeing with it would be wrong: its constant propagation keeps the old
 * value of x across `x = M[a]`, and its interval solver forgets that a loop head can also be the function entry.
 */
const PYTHON_UNSOUND = {
  constants: (cfg: CFG, v: string) => cfg.edges.some((e) => e.cmd.k === "load" && e.cmd.lhs.name === v),
  intervals: (cfg: CFG, n: Node) => !!n.start && cfg.in(n).length > 0,
};

// nested memory reads become separate loads here, so this graph differs on purpose
const names = Object.keys(EXAMPLES).filter((n) => n !== "constant_propagation.c");

describe.each(names)("%s agrees with the Python implementation", (name) => {
  const py = (oracle as unknown as Record<string, Entry>)[name]!;
  const cfg = buildCFG(parseC(EXAMPLES[name]!));
  const states = <S,>(a: AnyAnalysis) => solve<S>(cfg, a, (e) => showCommand(e.cmd)).states;

  test("control-flow graph", () => expect(align(cfg, py).size).toBeGreaterThan(1));

  // the Python analyses reject graphs with calls and loop forever on one interval example
  test.skipIf("error" in py.available!).each([
    ["available", availableExpressions], ["verybusy", veryBusyExpressions], ["live", liveVariables],
    ["truelive", trueLiveVariables], ["predominators", predominators], ["reaching", reachingDefinitions],
  ] as [string, AnyAnalysis][])("%s", (key, analysis) => {
    const map = align(cfg, py);
    const result = states<ReadonlySet<string>>(analysis);
    const known = new Set(Object.values(py[key]!).flat().map((d: string) => d.split("@")[0]));
    for (const [p, n] of map) {
      let theirs: string[] = py[key]![p];
      let ours = [...result.get(n)!].map(squash);
      if (key === "predominators") theirs = theirs.map((x) => map.get(x)!.name);
      if (key === "reaching") {
        theirs = theirs.map((d) => `${d.split("@")[0]}@${map.get(d.split("@")[1]!)!.name}`);
        ours = ours.filter((d) => known.has(d.split("@")[0]!));
      }
      expect(ours.sort(), p).toEqual([...theirs].sort());
    }
  });

  test.skipIf("error" in py.intervals!)("intervals are at least as precise", () => {
    const result = states<Intervals>(intervalAnalysis);
    for (const [p, n] of align(cfg, py)) {
      const ours = result.get(n)!;
      const theirs = py.intervals![p];
      if (theirs === "bot") expect(ours, p).toBeNull();
      if (theirs === "bot" || !ours || PYTHON_UNSOUND.intervals(cfg, n)) continue;
      for (const [v, i] of Object.entries(theirs as Record<string, [number | null, number | null] | null>)) {
        if (!i) continue;
        const [l, u] = ours.get(v) ?? [-Infinity, Infinity];
        expect(l, `${p}.${v}`).toBeGreaterThanOrEqual(i[0] ?? -Infinity);
        expect(u, `${p}.${v}`).toBeLessThanOrEqual(i[1] ?? Infinity);
      }
    }
  });

  test.skipIf("error" in py.constants!)("constants found by Python are found here", () => {
    const result = states<Constants>(constantPropagation);
    for (const [p, n] of align(cfg, py)) {
      const theirs = py.constants![p];
      if (theirs === "bot" || !result.get(n)) continue;
      for (const [v, c] of Object.entries(theirs)) {
        if (typeof c === "number" && !PYTHON_UNSOUND.constants(cfg, v)) expect(result.get(n)!.vars.get(v), `${p}.${v}`).toBe(c);
      }
    }
  });
});
