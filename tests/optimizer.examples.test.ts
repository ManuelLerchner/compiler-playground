import { describe, expect, test } from "vitest";
import { EXAMPLES } from "./helpers";
import { FULL, SSA, checkPipeline } from "./semantics";

const seeds = [1, 2, 3, 4, 5, 6, 7, 8];

describe.each(Object.entries(EXAMPLES))("%s keeps its meaning", (_, source) => {
  test.each([
    ["full pipeline", FULL],
    ["inlining, then everything", ["T11", "T9", "T0", ...FULL]],
    ["SSA and registers", ["T11", "T9", "T0", ...SSA]],
    ["everything into SSA", ["T11", "T9", ...FULL, ...SSA]],
  ])("%s", (_name, transforms) => {
    expect(checkPipeline(source, transforms, seeds).compared).toBeGreaterThan(0);
  });
});
