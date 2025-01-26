import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("../src/optimizer/examples/", import.meta.url);
export const EXAMPLES: Record<string, string> = Object.fromEntries(
  readdirSync(dir).map((f) => [f, readFileSync(new URL(f, dir), "utf8")]),
);

export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Small reproducible input value for a variable. */
export function inputs(seed: number): (name: string) => number {
  return (name) => {
    let h = seed * 7919;
    for (const c of name) h = (Math.imul(h, 31) + c.charCodeAt(0)) | 0;
    return (((h >>> 3) % 13) + 13) % 13 - 4;
  };
}

/** Random program over a few variables, memory, branches and loops. */
export function randomProgram(r: () => number): string {
  const names = ["a", "b", "c", "x", "y", "result"];
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!;
  const expr = (d: number): string => {
    const p = r();
    if (d === 0 || p < 0.3) return r() < 0.35 ? String(Math.floor(r() * 7)) : pick(names);
    if (p < 0.36) return `M[${expr(d - 1)}]`;
    if (p < 0.42) return `${pick(["-", "!"])}(${expr(d - 1)})`;
    return `(${expr(d - 1)} ${pick(["+", "-", "*", "+", "-", "/", "%", "<", "<=", "==", "!=", ">", ">=", "&&", "||"])} ${expr(d - 1)})`;
  };
  // a small pool makes repeated subexpressions likely
  const pool = Array.from({ length: 4 }, () => expr(1));
  const e = () => (r() < 0.6 ? pick(pool) : expr(2));
  let loops = 0;
  const block = (d: number, inLoop: boolean): string =>
    Array.from({ length: 1 + Math.floor(r() * 4) }, () => stmt(d, inLoop)).join("\n");
  const stmt = (d: number, inLoop: boolean): string => {
    const p = r();
    if (d > 0 && p < 0.17) return `if (${e()}) {\n${block(d - 1, inLoop)}\n} else {\n${block(d - 1, inLoop)}\n}`;
    if (d > 0 && p < 0.24) return `if (${e()}) {\n${block(d - 1, inLoop)}\n}`;
    if (d > 0 && p < 0.4) {
      const i = `i${loops++}`;
      const k = 1 + Math.floor(r() * 4);
      const body = block(d - 1, true);
      return pick([
        `int ${i} = 0;\nwhile (${i} < ${k}) {\n${i} = ${i} + 1;\n${body}\n}`,
        `for (int ${i} = 0; ${i} < ${k}; ${i}++) {\n${body}\n}`,
        `int ${i} = 0;\ndo {\n${i} = ${i} + 1;\n${body}\n} while (${i} < ${k});`,
        `while (${e()}) {\n${body}\n}`,
      ]);
    }
    if (inLoop && p < 0.45) return `if (${e()}) ${pick(["break", "continue"])};`;
    if (p < 0.55) return `M[${e()}] = ${e()};`;
    return `${pick(names)} = ${e()};`;
  };
  return `int M[];\nint a, b, c, result;\nvoid main(int x, int y) {\n${block(3, false)}\n}`;
}
