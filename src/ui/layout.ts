import type { Graphviz } from "@hpcc-js/wasm-graphviz";

export type LNode = { id: string; w: number; h: number };
export type LEdge = { id: string; from: string; to: string; label: string };
type Point = { x: number; y: number };
export type Layout = {
  width: number;
  height: number;
  nodes: Map<string, Point>;
  edges: Map<string, { path: string; label?: Point }>;
};

export const CHAR = 7.5;
export const LINE = 17;

let engine: Promise<Graphviz> | undefined;
const load = () => (engine ??= import("@hpcc-js/wasm-graphviz").then((m) => m.Graphviz.load()));

/** Graphviz only decides positions. Sizes go in as fixed boxes, drawing happens in React. */
export async function layout(nodes: LNode[], edges: LEdge[], direction: "TB" | "LR"): Promise<Layout> {
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const inch = (px: number) => (px / 72).toFixed(3);
  const box = (label: string) =>
    label ? `<<TABLE BORDER="0" CELLPADDING="0" CELLSPACING="0" FIXEDSIZE="TRUE" WIDTH="${Math.ceil(label.length * CHAR + 12)}" HEIGHT="${LINE + 2}"><TR><TD></TD></TR></TABLE>>` : `""`;
  const dot = [
    `digraph { rankdir=${direction}; nodesep=0.35; ranksep=0.4; node [shape=box fixedsize=true label=""];`,
    ...nodes.map((n, i) => `n${i} [width=${inch(n.w)} height=${inch(n.h)}];`),
    ...edges.map((e, i) => `n${index.get(e.from)} -> n${index.get(e.to)} [id="e${i}" label=${box(e.label)}];`),
    "}",
  ].join("\n");
  const out = JSON.parse((await load()).layout(dot, "json", "dot"));
  const [, , width, height] = (out.bb as string).split(",").map(Number) as [number, number, number, number];
  const point = (s: string): Point => {
    const [x, y] = s.split(",").map(Number) as [number, number];
    return { x, y: height - y };
  };
  const placed = new Map<string, Point>();
  for (const o of out.objects ?? []) placed.set(nodes[Number(o.name.slice(1))]!.id, point(o.pos));
  const routes: Layout["edges"] = new Map();
  for (const e of out.edges ?? []) {
    const parts = (e.pos as string).split(" ");
    const tip = parts[0]!.startsWith("e,") ? point(parts.shift()!.slice(2)) : undefined;
    const [first, ...rest] = parts.map(point);
    const at = (p: Point) => `${p.x},${p.y}`;
    routes.set(edges[Number(e.id.slice(1))]!.id, {
      path: `M${at(first!)} C${rest.map(at).join(" ")}${tip ? ` L${at(tip)}` : ""}`,
      label: e.lp ? point(e.lp) : undefined,
    });
  }
  return { width, height, nodes: placed, edges: routes };
}
