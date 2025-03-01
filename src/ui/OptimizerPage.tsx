import { useEffect, useMemo, useRef, useState } from "react";
import { SourceError } from "../lexer";
import type { StateLine } from "../optimizer/analyses";
import { ANALYSES, FRONT, TRANSFORMS as TEXTS, type Explanation } from "../optimizer/explain";
import type { Node } from "../optimizer/ir";
import { edgeLabel, runPipeline, type PipelineRun, type Stage } from "../optimizer/pipeline";
import { OPTIMIZER_PRESETS } from "../optimizer/presets";
import type { SolverStep } from "../optimizer/solver";
import { TRANSFORMS, transformById, type Allocation } from "../optimizer/transforms";
import { Editor, Listing } from "./Editor";
import { Explain } from "./Explain";
import { Graph, wrap, type GraphEdge, type GraphLine, type GraphNode } from "./Graph";
import { useArrows, useDebounced, usePlayer } from "./hooks";
import { Tree } from "./Tree";

type Tab = { title: string; sub: string; text: Explanation } & ({ kind: "tree" } | { kind: "result" } | { kind: "stage"; stage: Stage });
type AnalysisStage = Extract<Stage, { kind: "analysis" }>;

const OPERATION = { join: "Join ⊔", widen: "Widening ∇", narrow: "Narrowing Δ", refine: "Refine" } as const;

export function OptimizerPage() {
  const [preset, setPreset] = useState(OPTIMIZER_PRESETS[0]!);
  const [source, setSource] = useState(preset.source);
  const [pipeline, setPipeline] = useState(preset.pipeline);
  const text = useDebounced(source);
  const [tab, setTab] = useState(2);
  const [step, setStep] = useState<number | null>(null);
  const [hover, setHover] = useState(0);

  const { run, error } = useMemo((): { run: PipelineRun | null; error: Error | null } => {
    try {
      const r = runPipeline(text, pipeline);
      return { run: r, error: r.error ?? null };
    } catch (e) {
      return { run: null, error: e as Error };
    }
  }, [text, pipeline]);
  // while the text is broken, the last valid run stays on screen
  const last = useRef(run);
  if (run) last.current = run;
  const shown = run ?? last.current;

  const tabs = useMemo((): Tab[] => shown ? [
    { kind: "tree", title: "Syntax tree", sub: "Input", text: FRONT.tree },
    ...shown.stages.map((stage): Tab => ({
      kind: "stage", stage,
      ...(stage.kind === "cfg" ? { title: "Control-flow graph", sub: "Input", text: FRONT.cfg }
        : stage.kind === "analysis" ? { title: stage.analysis.title, sub: `Analysis for ${stage.for.name}${stage.round > 1 ? `, round ${stage.round}` : ""}`, text: ANALYSES[stage.analysis.id]! }
        : { title: stage.transform.title, sub: `Transformation ${stage.transform.name}`, text: TEXTS[stage.transform.id]! }),
    })),
    { kind: "result", title: "Result", sub: "Output", text: FRONT.result },
  ] : [], [shown]);
  const at = Math.min(tab, tabs.length - 1);
  const current = tabs[at];

  const open = (i: number) => {
    setTab(i);
    setStep(null);
    setHover(0);
  };
  const choose = (id: string) => {
    const p = OPTIMIZER_PRESETS.find((x) => x.id === id)!;
    setPreset(p);
    setSource(p.source);
    setPipeline(p.pipeline);
    open(2);
  };
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = strip.current;
    const b = box?.children[at] as HTMLElement | undefined;
    if (box && b && (b.offsetLeft < box.scrollLeft || b.offsetLeft + b.offsetWidth > box.scrollLeft + box.clientWidth)) box.scrollLeft = b.offsetLeft - 40;
  }, [at]);
  const [editing, setEditing] = useState(false);
  const changed = source !== preset.source || pipeline.join() !== preset.pipeline.join();

  return (
    <div className="optimizer">
      <div className="bar">
        <label>Example
          <select value={preset.id} onChange={(e) => choose(e.target.value)}>
            {OPTIMIZER_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
          </select>
        </label>
        <p>{preset.about}</p>
        {changed && <button onClick={() => choose(preset.id)}>Reset example</button>}
      </div>
      <section className="phases">
        <div className="phaseshead">
          <h2>Pipeline</h2><p className="mut">Click a phase to look inside.</p>
          <button className="quiet" aria-expanded={editing} onClick={() => setEditing(!editing)}>{editing ? "Done editing" : "Edit pipeline"}</button>
        </div>
        {editing && <PipelineEditor value={pipeline} onChange={(p) => { setPipeline(p); setStep(null); }} />}
        <div className="strip" ref={strip} role="tablist" aria-label="Phases">
          {tabs.map((t, i) => (
            <button key={i} role="tab" aria-selected={i === at} className={t.kind === "stage" ? t.stage.kind : undefined} onClick={() => open(i)}>
              <small>{t.sub}</small>{t.title}
            </button>
          ))}
        </div>
      </section>
      {error && <p className="error" role="alert">{error instanceof SourceError && error.line ? `Line ${error.line}: ` : ""}{error.message}</p>}
      {current && (
        <div className="phase">
          <div><h2>{current.title}</h2><p>{current.text.what}</p></div>
          <div className="phasenav">
            <button onClick={() => open(at - 1)} disabled={at === 0}>← Previous</button>
            <button className="primary" onClick={() => open(at + 1)} disabled={at === tabs.length - 1}>{at === tabs.length - 1 ? "Last phase" : `Next: ${tabs[at + 1]!.title} →`}</button>
          </div>
        </div>
      )}
      <div className="cols opt">
        <section className="source">
          <h2>Source</h2>
          <Editor value={source} language="c" label="C source" onChange={setSource} active={hover ? [hover] : []} error={error instanceof SourceError ? error.line : 0} />
        </section>
        {current?.kind === "tree" && <><section className="stage"><Tree root={shown!.tree} onLine={setHover} /></section><aside><Explain text={FRONT.tree} /></aside></>}
        {current?.kind === "result" && (
          <><section className="stage"><Listing code={shown!.code} /></section>
          <aside><Explain text={FRONT.result} /></aside></>
        )}
        {current?.kind === "stage" && (current.stage.kind === "analysis"
          ? <AnalysisView key={`${at}-${current.sub}`} stage={current.stage} step={step} onStep={setStep} onLine={setHover} />
          : <GraphView key={at} stage={current.stage} onLine={setHover} />)}
      </div>
    </div>
  );
}

function PipelineEditor({ value, onChange }: { value: string[]; onChange(v: string[]): void }) {
  const move = (i: number, by: number) => {
    const next = [...value];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    onChange(next);
  };
  return (
    <div className="pipeline">
      <span className="lead">Pipeline</span>
      {value.map((id, i) => (
        <span className="chip" key={i} title={TEXTS[id]!.what}>
          <button onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move ${id} left`}>‹</button>
          {transformById.get(id)!.name}
          <button onClick={() => move(i, 1)} disabled={i === value.length - 1} aria-label={`Move ${id} right`}>›</button>
          <button onClick={() => onChange(value.filter((_, k) => k !== i))} aria-label={`Remove ${id}`}>×</button>
        </span>
      ))}
      <select value="" aria-label="Add a transformation" onChange={(e) => e.target.value && onChange([...value, e.target.value])}>
        <option value="">Add…</option>
        {TRANSFORMS.map((t) => <option key={t.id} value={t.id}>{t.name}: {t.title}{t.analyses.length ? ` (needs ${t.analyses.map((a) => a.title.toLowerCase()).join(", ")})` : ""}</option>)}
      </select>
    </div>
  );
}

const lineOf = (l: StateLine) => (l.key === undefined ? l.value : `${l.key} = ${l.value}`);
const edgeId = (i: number) => `e${i}`;
const toneOf = (n: Node, heads: ReadonlySet<Node>): GraphNode["tone"] => (n.start || n.end ? "terminal" : heads.has(n) ? "loop" : undefined);

function AnalysisView({ stage, step, onStep, onLine }: { stage: AnalysisStage; step: number | null; onStep(k: number): void; onLine(l: number): void }) {
  const { cfg, analysis, solution } = stage;
  const { steps, problem, initial } = solution;
  const end = steps.length;
  // state k: after k solver steps; opens on the finished solution
  const k = Math.min(step ?? end, end);
  const [selected, setSelected] = useState<string | null>(null);
  const [follow, setFollow] = useState(false);
  const [all, setAll] = useState(false);
  const now: SolverStep | undefined = follow && k > 0 ? steps[k - 1] : undefined;
  const go = (to: number) => {
    setSelected(null);
    setFollow(true);
    onStep(Math.max(0, Math.min(end, to)));
  };
  useArrows((d) => go(k + d));
  const [playing, play] = usePlayer(() => (go(k + 1), k + 1 < end), 550);

  const nodes = useMemo(() => cfg.nodes(), [cfg]);
  const heads = useMemo(() => cfg.loopHeads(), [cfg]);
  const states = useMemo(() => {
    const m = new Map(initial);
    for (const s of steps.slice(0, k)) m.set(s.node, s.after);
    return m;
  }, [initial, steps, k]);
  const text = (s: unknown): string[] => problem.show(s).filter((l) => all || !l.trivial).flatMap((l) => wrap(lineOf(l)));
  const reserve = useMemo(() => {
    const size = new Map<Node, { chars: number; lines: number }>();
    const add = (n: Node, s: unknown) => {
      const t = text(s);
      const old = size.get(n) ?? { chars: 0, lines: 0 };
      size.set(n, { chars: Math.max(old.chars, ...t.map((x) => x.length)), lines: Math.max(old.lines, t.length) });
    };
    for (const [n, s] of initial) add(n, s);
    for (const s of steps) if (s.changed) add(s.node, s.after);
    return size;
  }, [steps, initial, all]);

  const before = now?.changed ? new Set(text(now.before)) : null;
  const graphNodes = nodes.map((n): GraphNode => ({
    id: n.name, title: n.name, tone: toneOf(n, heads), reserve: reserve.get(n),
    lines: text(states.get(n)).map((t): GraphLine => ({ text: t, tone: now?.node === n && before && !before.has(t) ? "changed" : undefined })),
  }));
  const forward = analysis.direction === "forward";
  const graphEdges = cfg.edges.map((e, i): GraphEdge => ({
    id: edgeId(i), from: e.src.name, to: e.dst.name, label: edgeLabel(e), tone: now && (forward ? e.dst : e.src) === now.node ? "used" : undefined,
  }));

  const focus = nodes.find((n) => n.name === selected) ?? now?.node;
  const visits = focus ? steps.slice(0, k).filter((s) => s.node === focus && (s.changed || s === now)) : [];
  const show = (s: unknown) => {
    const lines = problem.show(s);
    const known = lines.filter((l) => all || !l.trivial);
    return (known.length ? known : lines).map(lineOf).join(", ");
  };
  const constraints = (n: Node) => (forward ? cfg.in(n) : cfg.out(n)).map((e) => problem.constraint(e, `${analysis.symbol}[${(forward ? e.src : e.dst).name}]`));

  return (
    <>
      <section className="stage">
        <div className="controls">
          <button onClick={() => go(k - 1)} disabled={k === 0}>Back</button>
          <button className="primary" onClick={() => go(k + 1)} disabled={k === end}>Step</button>
          <button onClick={() => { if (k === end) go(0); play(!playing); }}>{playing ? "Pause" : k === end ? "Replay" : "Play"}</button>
          <input type="range" min={0} max={end} value={k} aria-label="Solver step" onChange={(e) => go(Number(e.target.value))} />
          <span className="m">{k} / {end}</span>
          <label className="check"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show unknown values</label>
        </div>
        <Graph nodes={graphNodes} edges={graphEdges} label={analysis.title} active={now?.node.name} selected={selected} onSelect={setSelected}
          onHoverEdge={(id) => onLine(id ? cfg.edges[Number(id.slice(1))]!.line : 0)} />
      </section>
      <aside aria-live="polite">
        {focus && now && !selected && <StepDetails step={now} last={k === end} show={show} symbol={analysis.symbol} />}
        {focus && selected && (
          <>
            <h2 className="m">{focus.name}</h2>
            <p className="m big">{show(states.get(focus))}</p>
            <h3>How it got there</h3>
            {visits.length ? <ol className="visits">{visits.map((v) => (
              <li key={steps.indexOf(v)}><button className="link" onClick={() => go(steps.indexOf(v) + 1)}>Step {steps.indexOf(v) + 1}</button> {OPERATION[v.op]}: <span className="m">{show(v.after)}</span></li>
            ))}</ol> : <p>Still the initial value.</p>}
            {constraints(focus).length > 0 && <><h3>Constraints</h3><div className="equations m">{constraints(focus).map((c, i) => <div key={i}>{analysis.symbol}[{focus.name}] {analysis.order} {c}</div>)}</div></>}
          </>
        )}
        {!focus && <p>{k === 0 ? "Every point starts at the most optimistic value. Step to see how the constraints correct it." : "This is the finished solution. Step back, press Replay, or select a node to see how its value came about."}</p>}
        {focus ? <details><summary>About this analysis</summary><Explain text={ANALYSES[analysis.id]!} /></details> : <Explain text={ANALYSES[analysis.id]!} />}
        <details><summary>All constraints</summary>
          <div className="equations m">{nodes.flatMap((n) => constraints(n).map((c, i) => <div key={`${n.name}${i}`}>{analysis.symbol}[{n.name}] {analysis.order} {c}</div>))}</div>
        </details>
      </aside>
    </>
  );
}

function StepDetails({ step, last, show, symbol }: { step: SolverStep; last: boolean; show(s: unknown): string; symbol: string }) {
  return (
    <div className="step">
      <h2 className="m">{step.node.name}</h2>
      <dl>
        {step.inputs.map((x, i) => <div key={i}><dt>Arrives from <span className="m">{x.from.name}</span>{x.cmd && <> through <span className="m">{x.cmd}</span></>}</dt><dd className="m">{show(x.value)}</dd></div>)}
        <div><dt>Before</dt><dd className="m">{show(step.before)}</dd></div>
        <div><dt>{OPERATION[step.op]}{step.changed ? "" : ": nothing changes"}</dt><dd className={`m big ${step.changed ? "hot" : ""}`}>{show(step.after)}</dd></div>
        <div><dt>Still to check{step.changed ? ` (everything that depends on ${symbol}[${step.node.name}] is back in)` : ""}</dt>
          <dd className="chips">{step.worklist.length ? step.worklist.map((n) => <span key={n.name}>{n.name}</span>) : last ? "nothing, the solution is final" : "nothing, the next pass starts"}</dd></div>
      </dl>
    </div>
  );
}

function GraphView({ stage, onLine }: { stage: Exclude<Stage, { kind: "analysis" }>; onLine(l: number): void }) {
  const { cfg } = stage;
  const heads = useMemo(() => cfg.loopHeads(), [cfg]);
  const fresh = stage.kind === "transform" ? stage.fresh : undefined;
  const nodes = cfg.nodes().map((n): GraphNode => ({ id: n.name, title: n.name, lines: [], tone: toneOf(n, heads) }));
  const edges = cfg.edges.map((e, i): GraphEdge => ({ id: edgeId(i), from: e.src.name, to: e.dst.name, label: edgeLabel(e), tone: fresh?.has(e) ? "new" : undefined }));
  const title = stage.kind === "cfg" ? "Control-flow graph" : `${stage.transform.name}: ${stage.transform.title}`;
  return (
    <>
      <section className="stage">
        <Graph nodes={nodes} edges={edges} label={title} onHoverEdge={(id) => onLine(id ? cfg.edges[Number(id.slice(1))]!.line : 0)} />
      </section>
      <aside>
        {stage.kind === "transform" && (
          <>
            <h2>What changed</h2>
            {stage.fresh.size + stage.removed.length === 0 ? <p>Nothing. The conditions for this transformation are met nowhere.</p>
              : <p><span className="hot">{stage.fresh.size} new or changed edges</span> are red in the graph. {stage.removed.length} old ones are gone.</p>}
            {stage.removed.length > 0 && <details><summary>Removed or replaced</summary><ul className="m removed">{stage.removed.map((r, i) => <li key={i}>{r}</li>)}</ul></details>}
            {stage.allocation && <AllocationView a={stage.allocation} />}
          </>
        )}
        <Explain text={stage.kind === "cfg" ? FRONT.cfg : TEXTS[stage.transform.id]!} />
      </aside>
    </>
  );
}

function AllocationView({ a }: { a: Allocation }) {
  const names = [...a.registers.keys()].sort((x, y) => a.registers.get(x)! - a.registers.get(y)! || (x < y ? -1 : 1));
  return (
    <>
      <p>{names.length} variables fit into <b>{a.count} registers</b>. Each column is a variable, each row a program point; filled means live.</p>
      <div className="alloc">
        <table>
          <thead><tr><td />{names.map((n) => <th key={n} className="m"><span>{n}</span></th>)}</tr></thead>
          <tbody>
            <tr><th>Register</th>{names.map((n) => <td key={n} className={`m r${a.registers.get(n)! % 6}`}>{a.registers.get(n)}</td>)}</tr>
            {a.live.map((row) => (
              <tr key={row.node}><th className="m">{row.node}</th>
                {names.map((n) => <td key={n} className={row.vars.includes(n) ? `r${a.registers.get(n)! % 6}` : ""} aria-label={row.vars.includes(n) ? "live" : undefined} />)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
