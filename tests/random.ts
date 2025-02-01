import { expect, test } from "vitest";
import { TRANSFORMS } from "../src/optimizer/transforms";
import { randomProgram, rng } from "./helpers";
import { FULL, SSA, checkPipeline } from "./semantics";

const PROGRAMS = 600;

/** Split over several files so that vitest runs the shards in parallel. */
export function randomPipelines(shard: number): void {
  const single = TRANSFORMS.map((t) => t.id).filter((t) => !t.startsWith("SSA") && t !== "RA");

  test(`random programs keep their meaning, shard ${shard}`, () => {
    let compared = 0;
    for (let i = 0; i < PROGRAMS; i++) {
      const r = rng(shard * 100_000 + i);
      const source = randomProgram(r);
      const shuffled = Array.from({ length: 6 }, () => single[Math.floor(r() * single.length)]!);
      const transforms = [FULL, shuffled, [...shuffled, ...SSA], SSA][i % 4]!;
      compared += checkPipeline(source, transforms, [1, 2, 3]).compared;
    }
    expect(compared).toBeGreaterThan(PROGRAMS);
  }, 60_000);
}
