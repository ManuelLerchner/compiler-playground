import { useEffect, useMemo, useRef, useState } from "react";
import { CHAR, LINE, layout, type LEdge, type Layout } from "./layout";

export type GraphLine = { text: string; tone?: "changed" | "muted" };
export type GraphNode = {
  id: string;
  title: string;
  lines: GraphLine[];
  tone?: "loop" | "terminal" | "garbage" | "root";
  /** Room to reserve, so that stepping does not move the graph around. */
  reserve?: { chars: number; lines: number };
};
export type GraphEdge = LEdge & { tone?: "new" | "used" | "soft" };

type Props = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  label: string;
  active?: string | null;
  selected?: string | null;
  onSelect?(id: string | null): void;
  onHoverEdge?(id: string | null): void;
  direction?: "TB" | "LR";
  /** Keeps the scale while the graph grows, for graphs that change with every step. */
  steady?: boolean;
};

const PAD = 9;

export function Graph({ nodes: wanted, edges: wantedEdges, label, active, selected, onSelect, onHoverEdge, direction = "TB", steady }: Props) {
  const boxes = useMemo(() => wanted.map((n) => {
    const chars = Math.max(n.title.length * 1.02, n.reserve?.chars ?? 0, ...n.lines.map((l) => l.text.length));
    const lines = Math.max(n.reserve?.lines ?? 0, n.lines.length);
    return { id: n.id, w: Math.ceil(chars * CHAR + 2 * PAD), h: Math.ceil((lines + 1) * LINE + 2 * PAD - 4) };
  }), [wanted]);
  const key = JSON.stringify([boxes, wantedEdges.map((e) => [e.id, e.from, e.to, e.label]), direction]);

  const [placed, setPlaced] = useState<{ key: string; layout: Layout; nodes: GraphNode[]; edges: GraphEdge[]; sized: typeof boxes } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(600);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = true;
    layout(boxes, wantedEdges, direction).then(
      (l) => current && (setPlaced({ key, layout: l, nodes: wanted, edges: wantedEdges, sized: boxes }), setFailed(null)),
      (e: unknown) => current && setFailed(String(e)),
    );
    return () => void (current = false);
    // `key` covers everything the layout depends on
  }, [key]);

  useEffect(() => {
    const o = new ResizeObserver(([e]) => setWidth(e!.contentRect.width));
    o.observe(box.current!);
    return () => o.disconnect();
  }, []);

  // until the new layout arrives the previous graph stays, so stepping does not flicker
  const { nodes, edges, sized } = placed && placed.key !== key ? placed : { nodes: wanted, edges: wantedEdges, sized: boxes };
  const L = placed?.layout;
  // shrinking below this makes the text unreadable, so wide graphs scroll instead
  const scale = L ? steady ? 0.9 * zoom : Math.min(1.15, Math.max(0.72, (width - 4) / (L.width + 8))) * zoom : 1;
  const focus = active ?? selected;
  useEffect(() => {
    const p = focus ? L?.nodes.get(focus) : undefined;
    const el = box.current;
    if (!p || !el) return;
    const x = p.x * scale;
    const y = p.y * scale;
    const seen = x > el.scrollLeft + 60 && x < el.scrollLeft + el.clientWidth - 60 && y > el.scrollTop + 40 && y < el.scrollTop + el.clientHeight - 40;
    if (!seen) el.scrollTo({ left: x - el.clientWidth / 2, top: y - el.clientHeight / 2, behavior: "auto" });
  }, [focus, L, scale]);

  // a wide graph opens at its first node, not at an empty corner
  const first = nodes[0] && L?.nodes.get(nodes[0].id);
  const start = first && nodes[0]!.id;
  useEffect(() => {
    if (first && !focus && box.current) box.current.scrollLeft = first.x * scale - box.current.clientWidth / 2;
  }, [steady ? start : first]);

  const ready = L && nodes.every((n) => L.nodes.has(n.id));
  return (
    <div className="graph">
      <div className="zoom">
        <button onClick={() => setZoom((z) => Math.max(0.4, z / 1.2))} aria-label="Zoom out">−</button>
        <button onClick={() => setZoom(1)} aria-label="Fit to width">Fit</button>
        <button onClick={() => setZoom((z) => Math.min(3, z * 1.2))} aria-label="Zoom in">+</button>
      </div>
      <div className="canvas" ref={box} onClick={(e) => e.target === e.currentTarget && onSelect?.(null)}>
        {failed && <p className="error">The graph could not be drawn: {failed}</p>}
        {!ready && !failed && <p className="mut">Drawing the graph…</p>}
        {ready && (
          <svg width={(L.width + 8) * scale} height={(L.height + 8) * scale} viewBox={`-4 -4 ${L.width + 8} ${L.height + 8}`} role="group" aria-label={label}>
            <defs>
              {["plain", "new", "used", "soft"].map((t) => (
                <marker key={t} id={`arrow-${t}`} className={`arrow ${t}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto" markerUnits="userSpaceOnUse">
                  <path d="M0,0.5 L8,4 L0,7.5 Z" />
                </marker>
              ))}
            </defs>
            {edges.map((e) => {
              const r = L.edges.get(e.id);
              if (!r) return null;
              return (
                <g key={e.id} className={`edge ${e.tone ?? ""}`} onMouseEnter={() => onHoverEdge?.(e.id)} onMouseLeave={() => onHoverEdge?.(null)}>
                  <path className="hit" d={r.path} />
                  <path d={r.path} markerEnd={`url(#arrow-${e.tone ?? "plain"})`} />
                  {e.label && r.label && <text x={r.label.x} y={r.label.y + 4} textAnchor="middle">{e.label}</text>}
                </g>
              );
            })}
            {nodes.map((n, i) => {
              const p = L.nodes.get(n.id)!;
              const { w, h } = sized[i]!;
              const cls = ["node", n.tone, n.id === active && "active", n.id === selected && "selected"].filter(Boolean).join(" ");
              const pick = () => onSelect?.(n.id === selected ? null : n.id);
              return (
                <g key={n.id} className={cls} transform={`translate(${p.x - w / 2},${p.y - h / 2})`} onClick={pick}
                  {...(onSelect && { tabIndex: 0, role: "button", "aria-pressed": n.id === selected, "aria-label": `${n.title}: ${n.lines.map((l) => l.text).join(", ")}` })}
                  onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), pick())}>
                  <rect width={w} height={h} rx={6} />
                  <text x={PAD} y={PAD + 11} className="title">{n.title}</text>
                  {n.lines.map((l, k) => <text key={k} x={PAD} y={PAD + 11 + (k + 1) * LINE} className={l.tone}>{l.text}</text>)}
                </g>
              );
            })}
          </svg>
        )}
      </div>
    </div>
  );
}

/** Breaks a long set over several lines at its commas. */
export function wrap(text: string, max = 30): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let line = "";
  for (const part of text.split(/(?<=, )/)) {
    if (line && (line + part).trimEnd().length > max) {
      out.push(line.trimEnd());
      line = "  ";
    }
    line += part;
  }
  return [...out, line];
}
