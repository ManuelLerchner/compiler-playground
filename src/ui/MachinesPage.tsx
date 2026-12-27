import { useEffect, useMemo, useRef, useState } from "react";
import { SourceError } from "../lexer";
import { MACHINES, type MachineId } from "../machines";
import { argText, Label, type CellView, type HeapView, type Instr, type OpInfo, type View } from "../machines/machine";
import { MACHINE_INFO, MACHINE_PRESETS } from "../machines/presets";
import { Session, type CallRecord } from "../machines/session";
import { Editor, type Language } from "./Editor";
import { Graph, wrap, type GraphEdge, type GraphNode } from "./Graph";
import { useArrows, useDebounced, usePlayer } from "./hooks";
import { Tree } from "./Tree";

const LANGUAGE: Record<MachineId, Language> = { minic: "c", mama: "ml", wim: "prolog" };
type Point = { space: "stack" | "heap"; addr: number } | null;

export function MachinesPage({ machine }: { machine: MachineId }) {
  const presets = MACHINE_PRESETS[machine];
  const [preset, setPreset] = useState(presets[0]!);
  const [program, setProgram] = useState({ source: preset.source, lazy: !!preset.lazy });
  const input = useDebounced(program);

  const { session, error } = useMemo((): { session: Session | null; error: Error | null } => {
    try {
      return { session: new Session(MACHINES[machine].compile(input.source, { lazy: input.lazy })), error: null };
    } catch (e) {
      return { session: null, error: e as Error };
    }
  }, [machine, input]);

  const choose = (id: string) => {
    const p = presets.find((x) => x.id === id)!;
    setPreset(p);
    setProgram({ source: p.source, lazy: !!p.lazy });
  };
  // while the text is broken, the last valid run stays on screen
  const last = useRef(session);
  if (session) last.current = session;
  const changed = program.source !== preset.source || program.lazy !== !!preset.lazy;

  return (
    <div className="machines">
      <div className="bar">
        <label>Example
          <select value={preset.id} onChange={(e) => choose(e.target.value)}>
            {presets.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
          </select>
        </label>
        <p>{preset.about}</p>
        {machine === "mama" && (
          <label>Arguments
            <select value={program.lazy ? "cbn" : "cbv"} onChange={(e) => setProgram({ ...program, lazy: e.target.value === "cbn" })}>
              <option value="cbv">Call-by-value</option><option value="cbn">Call-by-name</option>
            </select>
          </label>
        )}
        {changed && <button onClick={() => choose(preset.id)}>Reset example</button>}
      </div>
      {error && <p className="error" role="alert">{error instanceof SourceError && error.line ? `Line ${error.line}: ` : ""}{error.message}</p>}
      <Debugger key={preset.id} machine={machine} session={session ?? last.current} source={program.source}
        errorLine={error instanceof SourceError ? error.line : 0} onSource={(source) => setProgram({ ...program, source })} />
    </div>
  );
}

type DebuggerProps = { machine: MachineId; session: Session | null; source: string; errorLine: number; onSource(s: string): void };

function Debugger({ machine, session, source, errorLine, onSource }: DebuggerProps) {
  const [step, setStep] = useState(0);
  const [note, setNote] = useState("");
  const [panel, setPanel] = useState<"code" | "tree" | "trace" | "machine">("code");
  const [hover, setHover] = useState(0);
  const [point, setPoint] = useState<Point>(null);
  useEffect(() => setStep(0), [session]);
  const end = session?.length ?? 0;
  const k = Math.min(step, end);
  const go = (to: number, why = "") => {
    setStep(Math.max(0, Math.min(end, to)));
    setNote(why);
    setPoint(null);
  };
  useArrows((d) => go(k + d));
  const [playing, play] = usePlayer(() => (go(k + 1), k + 1 < end), 300);
  const state = useMemo(() => session?.at(k), [session, k]);
  const view = useMemo(() => state?.view(), [state]);

  // there from the start, so that it does not push the page around; only MiniC can do without, and it never frees
  const usesHeap = useMemo(() => machine !== "minic" || !!session?.at(end).view().heap.length, [machine, session]);

  const { ops } = MACHINES[machine];
  const info = MACHINE_INFO[machine];
  if (!session || !state || !view) {
    return <div className="cols vm"><section className="source"><h2>Source</h2><Editor value={source} language={LANGUAGE[machine]} label={`${info.language} source`} onChange={onSource} error={errorLine} /></section></div>;
  }
  const code = session.program.code;
  const next: Instr | undefined = state.halted ? undefined : code[state.pc];
  const previous = k > 0 ? code[session.pcs[k - 1]!] : undefined;
  const visible = session.output.filter((o) => o.step < k);
  const finished = k === end;

  return (
    <>
      <Timeline session={session} step={k} onStep={go} />
      <div className="controls main">
        <button onClick={() => go(k - 1)} disabled={k === 0}>Back</button>
        <button className="primary" onClick={() => go(k + 1)} disabled={finished}>Step</button>
        <button onClick={() => go(session.nextLine(k))} disabled={finished} title="Run until another source line">Next line</button>
        <button onClick={() => go(session.over(k))} disabled={finished} title="Run a call to its end without stopping inside">Step over</button>
        <button onClick={() => go(session.out(k))} disabled={finished} title="Run until the current call ends">Step out</button>
        <button onClick={() => { if (finished) go(0); play(!playing); }}>{playing ? "Pause" : finished ? "Replay" : "Play"}</button>
        <span className="gap" />
        <button className="quiet" onClick={() => go(0)} disabled={k === 0}>Start</button>
        <input type="range" min={0} max={end} value={k} aria-label="Machine step" onChange={(e) => go(Number(e.target.value))} />
        <button className="quiet" onClick={() => go(end)} disabled={finished}>End</button>
        <span className="m">{k} / {end}</span>
      </div>
      <div className="cols vm">
        <section className="source">
          <h2>Source</h2>
          <Editor value={source} language={LANGUAGE[machine]} label={`${info.language} source`} onChange={onSource} active={[hover || next?.line || 0]} error={errorLine} />
          <div className="tabs small" role="tablist" aria-label="Program view">
            {(["code", "tree", "trace", "machine"] as const).map((p) => <button key={p} role="tab" aria-selected={p === panel} onClick={() => { setPanel(p); setHover(0); }}>{{ code: "Instructions", tree: "Syntax tree", trace: "Trace", machine: "Machine" }[p]}</button>)}
          </div>
          {panel === "code" && <CodeList session={session} pc={state.halted ? -1 : state.pc} onLine={setHover} onRun={(pc) => {
            const hit = session.pcs.findIndex((p, i) => i > k && p === pc);
            go(hit < 0 ? k : hit, hit < 0 ? `Instruction ${pc} does not run again.` : `Ran to instruction ${pc}.`);
          }} />}
          {panel === "tree" && <Tree root={session.program.tree} onLine={setHover} />}
          {panel === "trace" && <Trace session={session} step={k} ops={ops} onStep={go} />}
          {panel === "machine" && <Reference info={info} registers={view.registers} ops={ops} />}
        </section>
        <section className="status">
          <div className="now" aria-live="polite">
            {note && <p className="hot">{note}</p>}
            {next && <><h2>Next instruction</h2><p className="big"><Op i={next} /></p><p className="describe">{ops[next.op]!.text(next.args.map(argText))}</p></>}
            {finished && session.error && <p className="error" role="alert">Stopped: {session.error}</p>}
            {finished && session.truncated && <p className="error">Paused after {end.toLocaleString("en")} instructions. The program may never end.</p>}
            {finished && session.result && (
              <div className="answer"><h2>{session.result.title}</h2><pre className="m">{session.result.value}</pre>{session.result.detail && <p>{session.result.detail}</p>}</div>
            )}
          </div>
          {previous && state.events.length > 0 && (
            <div className="events"><h3>Inside the last instruction, <Op i={previous} /></h3><ol>{state.events.map((e, i) => <li key={i}>{e}</li>)}</ol></div>
          )}
          <dl className="regs">{view.registers.map((r) => <div key={r.name} title={r.hint}><dt>{r.name}</dt><dd className="m">{r.value}</dd></div>)}</dl>
        </section>
        <section className="stackcard">
          <h2>Stack</h2>
          <Stack view={view} step={k} point={point} onPoint={setPoint} onStep={go} />
        </section>
        <aside>
          {usesHeap && <Heap machine={machine} heap={view.heap} step={k} point={point} onPoint={setPoint} onStep={go} />}
          {visible.length > 0 && <><h3>{machine === "wim" ? "Answers" : "Output"}</h3><ul className="output m">{visible.map((o, i) => <li key={i}><button className="link" onClick={() => go(o.step + 1, "This instruction produced the output.")}>{o.text}</button></li>)}</ul></>}
          {view.trail && <><h3>Trail</h3><p className="mut">Variables to unbind if the search goes back.</p><div className="chips m">{view.trail.length ? view.trail.map((t, i) => (
            <button key={i} onMouseEnter={() => setPoint({ space: "heap", addr: t.addr })} onMouseLeave={() => setPoint(null)}>{t.addr} = {t.text}</button>)) : "empty"}</div></>}
        </aside>
      </div>
    </>
  );
}

/** Instruction in the colours of the original debugger: operations yellow or cyan, arguments green. */
function Op({ i }: { i: Pick<Instr, "op" | "args"> }) {
  return <span className="m op"><b className={i.args.length ? "with" : "bare"}>{i.op}</b>{i.args.map((a, n) => <span key={n} className={a instanceof Label ? "lbl" : "arg"}> {argText(a)}</span>)}</span>;
}

function useKeepVisible(dependency: unknown) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    const row = el?.querySelector<HTMLElement>("[data-now]");
    if (el && row && (row.offsetTop < el.scrollTop + 24 || row.offsetTop + row.offsetHeight > el.scrollTop + el.clientHeight - 24)) el.scrollTop = row.offsetTop - el.clientHeight / 2;
  }, [dependency]);
  return box;
}

function CodeList({ session, pc, onLine, onRun }: { session: Session; pc: number; onLine(l: number): void; onRun(pc: number): void }) {
  const box = useKeepVisible(pc);
  const { code, labels } = session.program;
  const at = useMemo(() => Map.groupBy(labels, (l) => l.at), [labels]);
  return (
    <div className="code m" ref={box} onMouseLeave={() => onLine(0)}>
      {code.map((i, n) => (
        <div key={n}>
          {at.get(n)?.map((l, j) => <div className="label" key={j}>{l.name}:</div>)}
          <button data-now={n === pc || undefined} title="Run to this instruction" onMouseEnter={() => onLine(i.line)} onClick={() => onRun(n)}><i>{n}</i><Op i={i} /></button>
        </div>
      ))}
    </div>
  );
}

const KINDS: Record<OpInfo["kind"], string> = {
  stack: "Moving values", memory: "Memory", arith: "Arithmetic", unify: "Unification", control: "Control",
};

/** What the machine consists of and every instruction it knows. */
function Reference({ info, registers, ops }: { info: (typeof MACHINE_INFO)[MachineId]; registers: View["registers"]; ops: Record<string, OpInfo> }) {
  const groups = Map.groupBy(Object.entries(ops), ([, o]) => o.kind);
  return (
    <div className="reference">
      <p>{info.summary}</p>
      <dl className="explain">{info.points.map(([t, d]) => <div key={t}><dt>{t}</dt><dd>{d}</dd></div>)}</dl>
      <h3>Registers</h3>
      <dl className="ops">{registers.map((r) => <div key={r.name}><dt className="m">{r.name}</dt><dd>{r.hint}</dd></div>)}</dl>
      {(Object.keys(KINDS) as OpInfo["kind"][]).filter((k) => groups.has(k)).map((k) => (
        <section key={k}>
          <h3>{KINDS[k]}</h3>
          <dl className="ops">{groups.get(k)!.map(([op, o]) => (
            <div key={op}><dt><Op i={{ op, args: o.args ?? [] }} /></dt><dd>{o.text(o.args ?? [])}.{o.elsewhere && <small>{o.elsewhere}</small>}</dd></div>
          ))}</dl>
        </section>
      ))}
      <p>The full story is in <a href={info.chapter}>the chapter on this machine</a> by Wilhelm and Seidl.</p>
    </div>
  );
}

const TRACE_WINDOW = 150;
function Trace({ session, step, ops, onStep }: { session: Session; step: number; ops: Record<string, { text(a: string[]): string }>; onStep(k: number): void }) {
  const box = useKeepVisible(step);
  const from = Math.max(0, step - TRACE_WINDOW);
  const to = Math.min(session.length, step + TRACE_WINDOW);
  return (
    <div className="code trace m" ref={box}>
      {from > 0 && <p className="mut">{from} earlier steps</p>}
      {Array.from({ length: to - from }, (_, n) => {
        const k = from + n;
        const i = session.program.code[session.pcs[k]!]!;
        const text = ops[i.op]!.text(i.args.map(argText));
        return <button key={k} title={text} data-now={k === step || undefined} style={{ paddingLeft: Math.min(session.depths[k]!, 12) * 8 }} onClick={() => onStep(k)}><i>{k}</i><Op i={i} /><span className="describe">{text}</span></button>;
      })}
      {to < session.length && <p className="mut">{session.length - to} later steps</p>}
    </div>
  );
}

function Stack({ view, step, point, onPoint, onStep }: { view: View; step: number; point: Point; onPoint(p: Point): void; onStep(k: number, why: string): void }) {
  const [all, setAll] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const size = view.segments.reduce((n, s) => n + s.cells.length, 0);
  useEffect(() => {
    const el = box.current;
    const top = el?.querySelector<HTMLElement>(".frame:last-of-type > :last-child");
    if (!el || !top) return;
    const y = top.offsetTop + top.offsetHeight;
    // move only when the top leaves the view, and then leave room for the next pushes
    if (y > el.scrollTop + el.clientHeight - 8 || y < el.scrollTop + 60) el.scrollTop = y - el.clientHeight + 130;
  }, [size]);
  const reg = new Map<number, string[]>();
  for (const name of ["SP", "FP", "BP"]) {
    const r = view.registers.find((x) => x.name === name);
    if (r && Number(r.value) >= 0) reg.set(Number(r.value), [...(reg.get(Number(r.value)) ?? []), name]);
  }
  const { segments } = view;
  const skip = !all && segments.length > 20 ? segments.length - 16 : 0;
  const STATE = { active: "running", waiting: "waiting", building: "in preparation", kept: "finished, kept for a choice point", base: "" };
  return (
    <div className="stack" ref={box}>
      {segments.map((s, n) => {
        if (skip && n === 3) return <button key="more" className="more" onClick={() => setAll(true)}>Show {skip - 3} more frames</button>;
        if (skip && n > 3 && n < skip) return null;
        return (
          <div key={s.key} className={`frame ${s.state} ${n % 2 ? "odd" : ""}`}>
            <h3><button className="link m" disabled={s.call === undefined} onClick={() => onStep(s.call!, `${s.title} was called here.`)}>{s.title}</button> <span>{STATE[s.state]}</span></h3>
            {s.cells.map((c) => <CellRow key={c.addr} c={c} fresh={c.at === step - 1} regs={reg.get(c.addr)} target={point?.space === "stack" && point.addr === c.addr} onPoint={onPoint} onStep={onStep} />)}
          </div>
        );
      })}
    </div>
  );
}

function CellRow({ c, fresh, regs, target, onPoint, onStep }: { c: CellView; fresh: boolean; regs?: string[]; target: boolean; onPoint(p: Point): void; onStep(k: number, why: string): void }) {
  const goal: Point = (c.k === "stack" || c.k === "heap") && c.v !== undefined && c.v >= 0 ? { space: c.k, addr: c.v } : null;
  return (
    <button className={["cell", c.role, fresh && "fresh", target && "target"].filter(Boolean).join(" ")} disabled={c.at < 0}
      title={c.at < 0 ? "Reserved, never written" : `Written by step ${c.at}. Click to go there.`}
      onMouseEnter={() => onPoint(goal)} onMouseLeave={() => onPoint(null)} onFocus={() => onPoint(goal)} onBlur={() => onPoint(null)}
      onClick={() => onStep(c.at, `The next instruction writes cell ${c.addr}.`)}>
      <span className="addr m">{c.addr}</span><b className={`m k-${c.k}`}>{c.text}</b><span className="what">{c.label}</span><em>{regs?.join(" ")}</em>
    </button>
  );
}

const TAG: Record<string, string> = {
  B: "number", C: "closure", F: "function", V: "vector", Nil: "empty list", Cons: "list cell", block: "malloc block", A: "atom", S: "structure", R: "reference",
};
const GRAPH_LIMIT = 90;

function Heap({ machine, heap, step, point, onPoint, onStep }: { machine: MachineId; heap: HeapView[]; step: number; point: Point; onPoint(p: Point): void; onStep(k: number, why: string): void }) {
  const [mode, setMode] = useState<"graph" | "list">("graph");
  const [garbage, setGarbage] = useState(machine === "minic");
  const shown = heap.filter((h) => garbage || !h.garbage);
  const hidden = heap.length - shown.length;
  return (
    <div className="heap">
      <div className="heaphead">
        <h2>Heap</h2>
        <div className="tabs small" role="tablist" aria-label="Heap view">{(["graph", "list"] as const).map((m) => <button key={m} role="tab" aria-selected={m === mode} onClick={() => setMode(m)}>{m === "graph" ? "Links" : "List"}</button>)}</div>
        <label className="check" title={`${hidden} hidden`}><input type="checkbox" checked={garbage} onChange={(e) => setGarbage(e.target.checked)} /> Show unreachable</label>
      </div>
      {mode === "graph" && shown.length > GRAPH_LIMIT && <p>Too many objects to draw ({shown.length}), so here is the list.</p>}
      {mode === "graph" && shown.length <= GRAPH_LIMIT ? (shown.length ? <HeapGraph heap={shown} step={step} point={point} onStep={onStep} /> : <p className="mut">Nothing reachable at the moment.</p>) : (
        <div className="objects">{shown.map((h) => (
          <button key={h.addr} className={["object", h.garbage && "garbage", h.at === step - 1 && "fresh", point?.space === "heap" && point.addr === h.addr && "target"].filter(Boolean).join(" ")}
            title={`Written by step ${h.at}. Click to go there.`} onClick={() => onStep(h.at, `The next instruction writes object ${h.addr}.`)}>
            <span className="addr m">{h.addr}</span><b className="tag" title={TAG[h.tag]}>{h.tag}</b>
            <span className="m fields">{h.fields.map((f, i) => <span key={i} className={f.target !== undefined ? "ptr" : ""} onMouseEnter={() => f.target !== undefined && onPoint({ space: "heap", addr: f.target })} onMouseLeave={() => onPoint(null)}>{f.name && `${f.name}: `}{f.text} </span>)}</span>
            <span className="mut m">{h.text}</span>{h.names.length > 0 && <em>{h.names.join(", ")}</em>}
          </button>
        ))}</div>
      )}
    </div>
  );
}

/** Heap objects and the references between them. */
function HeapGraph({ heap, step, point, onStep }: { heap: HeapView[]; step: number; point: Point; onStep(k: number, why: string): void }) {
  const ids = new Set(heap.map((h) => h.addr));
  const nodes = heap.map((h): GraphNode => {
    const plain = h.fields.filter((f) => f.target === undefined || !ids.has(f.target)).map((f) => ({ text: f.name ? `${f.name}: ${f.text}` : f.text, tone: f.at === step - 1 ? "changed" as const : undefined }));
    // objects without readable fields show their value instead
    const value = h.text && !["B", "R"].includes(h.tag) ? wrap(h.text, 24).slice(0, 3).map((text) => ({ text, tone: "muted" as const })) : [];
    return {
      id: String(h.addr), title: `${h.addr} ${h.tag}${h.names.length ? `  ${h.names.join(", ")}` : ""}`, lines: [...value, ...plain],
      tone: h.garbage ? "garbage" : h.names.length ? "root" : undefined,
    };
  });
  const edges = heap.flatMap((h) => h.fields.flatMap((f, i): GraphEdge[] =>
    f.target !== undefined && ids.has(f.target) ? [{ id: `${h.addr}.${i}`, from: String(h.addr), to: String(f.target), label: f.name, tone: f.at === step - 1 ? "new" : undefined }] : []));
  return <Graph nodes={nodes} edges={edges} label="Heap objects" steady selected={point?.space === "heap" ? String(point.addr) : null}
    onSelect={(id) => { const h = heap.find((x) => String(x.addr) === id); if (h) onStep(h.at, `The next instruction writes object ${h.addr}.`); }} />;
}

const ROWS = 9;
function Timeline({ session, step, onStep }: { session: Session; step: number; onStep(k: number, why: string): void }) {
  const calls = useMemo(() => [...session.calls.values()], [session]);
  const total = Math.max(1, session.length);
  const depth = Math.min(ROWS, Math.max(1, ...calls.map((c) => c.depth)));
  // slivers narrower than this cannot be seen or clicked
  const bars = useMemo(() => calls.filter((c) => c.depth <= ROWS).flatMap((c) => c.spans.map((s, i) => ({ c, s, i })))
    .filter(({ s }) => (s.to - s.from) / total > 0.0015).slice(0, 1500), [calls, total]);
  // neighbours on the same level get different tints
  const order = useMemo(() => {
    const perDepth = new Map<number, number>();
    return new Map(calls.map((c) => {
      const n = (perDepth.get(c.depth) ?? c.depth) + 1;
      perDepth.set(c.depth, n);
      return [c.id, n] as const;
    }));
  }, [calls]);
  if (!calls.length) return null;
  const text = (c: CallRecord, end: string) => (end === "fail" ? `${c.title} fails` : end === "return" && c.result && c.result !== "yes" ? `${c.title} = ${c.result}` : c.title);
  return (
    <div className="timeline" style={{ height: depth * 25 + 1 }} role="group" aria-label="Calls over time">
      {bars.map(({ c, s, i }) => (
        <button key={`${c.id}-${i}`} className={[s.end, order.get(c.id)! % 2 ? "odd" : "", step > s.from && step <= s.to ? "on" : ""].join(" ")}
          style={{ left: `${(s.from / total) * 100}%`, width: `${((s.to - s.from) / total) * 100}%`, top: (c.depth - 1) * 25 }}
          title={`${text(c, s.end)}\nSteps ${s.from} to ${s.to}`} onClick={() => onStep(s.from, i ? `${c.title} is tried again from here.` : `${c.title} starts here.`)}>{text(c, s.end)}</button>
      ))}
      <u style={{ left: `${(step / total) * 100}%` }} />
    </div>
  );
}
