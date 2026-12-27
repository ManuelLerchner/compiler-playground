import { showCExpr, showType, type CExpr, type CStmt, type CType } from "../c/ast";
import { cTree, parseC } from "../c/parser";
import { SourceError } from "../lexer";
import {
  ARITHMETIC_INFO, Assembler, BINARY, Label, MachineError, arithmetic, number, target,
  type Call, type Cell, type CellKind, type CellView, type Compiled, type HeapView, type Instr, type Machine, type OpInfo, type Output, type Segment, type View,
} from "./machine";

export const MINIC_OPS: Record<string, OpInfo> = {
  ...ARITHMETIC_INFO,
  LOADC: { kind: "stack", args: ["c"], text: ([c]) => `Pushes the constant ${c}` },
  LOADRC: { kind: "stack", args: ["c"], text: ([c]) => `Pushes the address FP ${c!.startsWith("-") ? `- ${c!.slice(1)}` : `+ ${c}`}` },
  LOAD: { kind: "memory", text: () => "Replaces the address on top of the stack by the value stored there" },
  STORE: { kind: "memory", text: () => "Stores the second cell at the address on top, then pops the address. The value stays" },
  POP: { kind: "stack", text: () => "Drops the topmost cell" },
  PRINT: { kind: "control", text: () => "Prints the topmost cell and leaves it there" },
  NEW: { kind: "memory", text: () => "Reserves as many heap cells as the top of the stack says and leaves their address, or 0 if stack and heap would collide" },
  MARK: { kind: "control", text: () => "Saves EP and FP, the first two organisational cells of a new frame", elsewhere: "MaMa saves GP, FP and the return address. WiM reserves six cells." },
  CALL: { kind: "control", text: () => "Swaps the function address on top with the PC and points FP at that cell, which now holds the return address", elsewhere: "WiM names the predicate in the instruction. MaMa uses APPLY." },
  RETURN: { kind: "control", text: () => "Restores PC, EP and FP from the organisational cells and drops the frame. The return value is on top", elsewhere: "On MaMa it can also apply the result to leftover arguments." },
  HALT: { kind: "control", text: () => "Stops the machine", elsewhere: "WiM reports a solution and searches on." },
  JUMP: { kind: "control", args: ["label"], text: ([l]) => `Continues at ${l}` },
  JUMPZ: { kind: "control", args: ["label"], text: ([l]) => `Pops the topmost cell and continues at ${l} if it was 0` },
  ALLOC: { kind: "stack", args: ["n"], text: ([n]) => `Reserves ${n} cell${n === "1" ? "" : "s"} on the stack`, elsewhere: "MaMa creates empty closures in the heap." },
  ENTER: { kind: "control", args: ["n"], text: ([n]) => `Sets EP to SP + ${n}, the highest cell this call can reach, and checks it against the heap` },
  SLIDE: { kind: "stack", args: ["n"], text: ([n]) => `Moves the topmost cell down by ${n}, over the remaining arguments` },
};

type Fn = {
  name: string; ret: CType; label: Label; line: number;
  params: { name: string; type: CType }[];
  /** Cell names from FP + 1 upwards. */
  locals: string[];
};
type Var = { type: CType; global: boolean; at: number };

const INT: CType = { k: "int" };
const isPointer = (t: CType): t is Extract<CType, { k: "ptr" }> => t.k === "ptr";
/** How far the stack grows or shrinks. */
const DELTA: Record<string, number> = { LOADC: 1, LOADRC: 1, STORE: -1, POP: -1, MARK: 2, CALL: -3, JUMPZ: -1 };

export function compileMiniC(src: string): Compiled {
  const program = parseC(src);
  const asm = new Assembler();
  const globals = new Map<string, Var>();
  const functions = new Map<string, Fn>();

  const fields = (t: CType, line: number) => {
    const f = t.k === "struct" ? program.structs.get(t.name) : undefined;
    if (!f) throw new SourceError(`${showType(t)} is not a known struct`, line);
    return f;
  };
  const sizeOf = (t: CType, line: number): number => {
    if (t.k === "arr") {
      if (t.n === null) throw new SourceError("The array needs a size", line);
      return t.n * sizeOf(t.of, line);
    }
    if (t.k === "struct") return fields(t, line).reduce((n, f) => n + sizeOf(f.type, line), 0);
    return 1;
  };
  /** One name per cell of a variable, e.g. `p.x` or `a[2]`. */
  const cellNames = (name: string, t: CType, line: number): string[] => {
    if (t.k === "arr") return Array.from({ length: t.n ?? 0 }, (_, i) => cellNames(`${name}[${i}]`, t.of, line)).flat();
    if (t.k === "struct") return fields(t, line).flatMap((f) => cellNames(name ? `${name}.${f.name}` : f.name, f.type, line));
    return [name];
  };

  let depth = 0;
  let maxDepth = 0;
  const emit = (op: string, args: Instr["args"] = [], what?: string): Instr => {
    if (op === "ALLOC") depth += args[0] as number;
    else if (op === "SLIDE") depth -= args[0] as number;
    else depth += DELTA[op] ?? (op in ARITHMETIC_INFO && op !== "NEG" && op !== "NOT" ? -1 : 0);
    maxDepth = Math.max(maxDepth, depth);
    return asm.emit(op, args, what);
  };

  let scopes: Map<string, Var>[] = [globals];
  const lookup = (name: string, line: number): Var => {
    const v = scopes.findLast((s) => s.has(name))?.get(name);
    if (!v) throw new SourceError(functions.has(name) ? `'${name}' is a function; call it with ()` : `'${name}' is not declared`, line);
    return v;
  };

  /** Leaves the address of an lvalue on the stack and returns the type stored there. */
  const address = (e: CExpr): CType => asm.at(e.line, () => {
    const what = `address of ${showCExpr(e)}`;
    switch (e.k) {
      case "id": {
        const v = lookup(e.name, e.line);
        emit(v.global ? "LOADC" : "LOADRC", [v.at], what);
        return v.type;
      }
      case "un": {
        if (e.op !== "*") break;
        const t = value(e.e);
        if (!isPointer(t)) throw new SourceError(`${showCExpr(e.e)} is not a pointer`, e.line);
        if (t.to.k === "void") throw new SourceError("A void* has to be assigned to a typed pointer first", e.line);
        return t.to;
      }
      case "index": {
        const t = value(e.a);
        if (!isPointer(t)) throw new SourceError(`${showCExpr(e.a)} is not an array`, e.line);
        offset(e.i, t.to, e.line);
        emit("ADD", [], what);
        return t.to;
      }
      case "member": {
        const t = e.arrow ? value(e.e) : address(e.e);
        const struct = e.arrow && isPointer(t) ? t.to : t;
        if ((e.arrow && !isPointer(t)) || struct.k !== "struct") {
          throw new SourceError(`${showCExpr(e.e)} is not a ${e.arrow ? "pointer to a " : ""}struct`, e.line);
        }
        let at = 0;
        for (const f of fields(struct, e.line)) {
          if (f.name === e.name) {
            emit("LOADC", [at], `offset of ${e.name}`);
            emit("ADD", [], what);
            return f.type;
          }
          at += sizeOf(f.type, e.line);
        }
        throw new SourceError(`${showType(struct)} has no field '${e.name}'`, e.line);
      }
    }
    throw new SourceError(`${showCExpr(e)} has no address`, e.line);
  });

  /** Pushes `e` scaled by the size of what the pointer points to. */
  const offset = (e: CExpr, of: CType, line: number): void => {
    if (value(e).k !== "int") throw new SourceError(`${showCExpr(e)} has to be an int`, line);
    const size = sizeOf(of, line);
    if (size === 1) return;
    emit("LOADC", [size], `size of ${showType(of)}`);
    emit("MUL", [], `${showCExpr(e)} × ${size}`);
  };

  const scalar = (e: CExpr): CType => {
    const t = value(e);
    if (t.k === "void") throw new SourceError(`${showCExpr(e)} has no value`, e.line);
    return t;
  };

  /** Leaves the value of an expression on the stack. Arrays turn into pointers to their first element. */
  const value = (e: CExpr): CType => asm.at(e.line, () => {
    const what = showCExpr(e);
    switch (e.k) {
      case "num":
        emit("LOADC", [e.v], "constant");
        return INT;
      case "sizeof":
        emit("LOADC", [sizeOf(e.type, e.line)], what);
        return INT;
      case "cast":
        value(e.e);
        return e.type;
      case "id":
      case "index":
      case "member":
        return fetch(address(e), what, e.line);
      case "un": {
        if (e.op === "&") return { k: "ptr", to: address(e.e) };
        if (e.op === "*") return fetch(address(e), what, e.line);
        const t = scalar(e.e);
        if (e.op === "-" && t.k !== "int") throw new SourceError("Only ints can be negated", e.line);
        emit(e.op === "-" ? "NEG" : "NOT", [], what);
        return INT;
      }
      case "bin":
        return e.op === "&&" || e.op === "||" ? shortCircuit(e, what) : binary(e, what);
      case "assign": {
        scalar(e.r);
        const t = address(e.l);
        if (t.k === "struct" || t.k === "arr") throw new SourceError(`Copy ${showType(t)} values cell by cell`, e.line);
        emit("STORE", [], `new value of ${showCExpr(e.l)}`);
        return t;
      }
      case "call":
        return call(e, what);
    }
  });

  const fetch = (t: CType, what: string, line: number): CType => {
    if (t.k === "arr") return { k: "ptr", to: t.of };
    if (t.k === "struct") throw new SourceError(`${what} is a whole ${showType(t)}; use one of its fields or its address`, line);
    emit("LOAD", [], what);
    return t;
  };

  const binary = (e: Extract<CExpr, { k: "bin" }>, what: string): CType => {
    const l = scalar(e.l);
    const op = BINARY[e.op]!;
    if (isPointer(l) && (e.op === "+" || e.op === "-")) {
      // look at the type first: p - q is a distance, p - 1 a pointer
      const before = asm.code.length;
      const d = depth;
      if (isPointer(scalar(e.r))) {
        if (e.op === "+") throw new SourceError("Two pointers cannot be added", e.line);
        emit("SUB", [], `distance in cells`);
        emit("LOADC", [sizeOf(l.to, e.line)], `size of ${showType(l.to)}`);
        emit("DIV", [], what);
        return INT;
      }
      asm.code.length = before;
      depth = d;
      offset(e.r, l.to, e.line);
      emit(op, [], what);
      return l;
    }
    const r = scalar(e.r);
    if (isPointer(r) && e.op === "+") throw new SourceError("Write pointer + int with the pointer first", e.line);
    emit(op, [], what);
    return INT;
  };

  const shortCircuit = (e: Extract<CExpr, { k: "bin" }>, what: string): CType => {
    const other = new Label(e.op === "&&" ? "_false" : "_true");
    const end = new Label("_end");
    const start = depth;
    for (const side of [e.l, e.r]) {
      scalar(side);
      if (e.op === "||") emit("NOT", [], `!(${showCExpr(side)})`);
      emit("JUMPZ", [other]);
    }
    emit("LOADC", [e.op === "&&" ? 1 : 0], what);
    emit("JUMP", [end]);
    depth = start;
    asm.place(other);
    emit("LOADC", [e.op === "&&" ? 0 : 1], what);
    asm.place(end);
    return INT;
  };

  const call = (e: Extract<CExpr, { k: "call" }>, what: string): CType => {
    if (e.fn === "print" || e.fn === "malloc") {
      const [arg] = e.args;
      if (!arg || e.args.length !== 1) throw new SourceError(`${e.fn}() takes one argument`, e.line);
      const t = scalar(arg);
      if (e.fn === "print") {
        emit("PRINT", [], what);
        return t;
      }
      const i = emit("NEW", [], "address of the new block");
      if (arg.k === "sizeof") i.cells = cellNames("", arg.type, e.line);
      return { k: "ptr", to: { k: "void" } };
    }
    const fn = functions.get(e.fn);
    if (!fn) throw new SourceError(`Unknown function '${e.fn}'`, e.line);
    if (e.args.length !== fn.params.length) {
      throw new SourceError(`${e.fn}() takes ${fn.params.length} argument${fn.params.length === 1 ? "" : "s"}, not ${e.args.length}`, e.line);
    }
    // the first argument ends up closest to the frame, where the callee also leaves its result
    for (const a of e.args.toReversed()) scalar(a);
    if (!e.args.length) emit("ALLOC", [1], `room for the result of ${e.fn}()`);
    emit("MARK");
    emit("LOADC", [fn.label], `start of ${e.fn}()`);
    emit("CALL", [], what);
    if (e.args.length > 1) emit("SLIDE", [e.args.length - 1], what);
    return fn.ret;
  };

  const functionBody = (fn: Fn, body: Extract<CStmt, { k: "block" }>): void => {
    asm.place(fn.label);
    asm.line = fn.line;
    const enter = asm.emit("ENTER", [0]);
    const alloc = asm.emit("ALLOC", [0]);
    depth = maxDepth = 0;
    const params = new Map<string, Var>();
    fn.params.forEach((p, i) => {
      if (params.has(p.name)) throw new SourceError(`Parameter '${p.name}' appears twice`, fn.line);
      if (p.type.k === "struct") throw new SourceError(`Pass a pointer to ${showType(p.type)} instead`, fn.line);
      params.set(p.name, { type: p.type, global: false, at: -3 - i });
    });
    scopes = [globals, params];

    const leave = (e: CExpr | null, line: number) => asm.at(line, () => {
      if (e) {
        scalar(e);
        emit("LOADRC", [-3], "address of the result");
        emit("STORE", [], "result");
        emit("POP");
      }
      emit("RETURN");
    });
    const discard = (e: CExpr) => {
      value(e);
      emit("POP");
    };
    type Jumps = { brk: Label; cont: Label } | null;
    const loop = (c: CExpr | undefined, inside: CStmt, step: CExpr | undefined, jumps: { brk: Label; cont: Label }) => {
      const top = new Label("_loop");
      asm.place(top);
      if (c) {
        scalar(c);
        emit("JUMPZ", [jumps.brk]);
      }
      stmt(inside, jumps);
      asm.place(jumps.cont);
      if (step) asm.at(step.line, () => discard(step));
      emit("JUMP", [top]);
      asm.place(jumps.brk);
    };

    const stmt = (s: CStmt, jumps: Jumps): void => asm.at(s.line, () => {
      switch (s.k) {
        case "decl": {
          const scope = scopes.at(-1)!;
          if (scope.has(s.name)) throw new SourceError(`'${s.name}' is declared twice`, s.line);
          const v: Var = { type: s.type, global: false, at: fn.locals.length + 1 };
          sizeOf(s.type, s.line);
          fn.locals.push(...cellNames(s.name, s.type, s.line));
          scope.set(s.name, v);
          if (s.init) discard({ k: "assign", l: { k: "id", name: s.name, line: s.line }, r: s.init, line: s.line });
          break;
        }
        case "expr":
          discard(s.e);
          break;
        case "empty":
          break;
        case "block":
          scopes.push(new Map());
          for (const x of s.body) stmt(x, jumps);
          scopes.pop();
          break;
        case "if": {
          const no = new Label("_else");
          const end = new Label("_endif");
          scalar(s.c);
          emit("JUMPZ", [s.else ? no : end]);
          stmt(s.then, jumps);
          if (s.else) {
            emit("JUMP", [end]);
            asm.place(no);
            stmt(s.else, jumps);
          }
          asm.place(end);
          break;
        }
        case "while":
          loop(s.c, s.body, undefined, { brk: new Label("_endwhile"), cont: new Label("_continue") });
          break;
        case "for":
          scopes.push(new Map());
          if (s.init?.k === "block") for (const d of s.init.body) stmt(d, null);
          else if (s.init) stmt(s.init, null);
          loop(s.c, s.body, s.step, { brk: new Label("_endfor"), cont: new Label("_step") });
          scopes.pop();
          break;
        case "dowhile": {
          const top = new Label("_do");
          const inner = { brk: new Label("_enddo"), cont: new Label("_test") };
          asm.place(top);
          stmt(s.body, inner);
          asm.place(inner.cont);
          scalar(s.c);
          emit("NOT", [], `!(${showCExpr(s.c)})`);
          emit("JUMPZ", [top]);
          asm.place(inner.brk);
          break;
        }
        case "return":
          if (fn.ret.k === "void" && s.e) throw new SourceError(`${fn.name}() is void and cannot return a value`, s.line);
          if (fn.ret.k !== "void" && !s.e) throw new SourceError(`${fn.name}() has to return a value`, s.line);
          leave(s.e ?? null, s.line);
          break;
        case "break":
        case "continue":
          if (!jumps) throw new SourceError(`'${s.k}' outside of a loop`, s.line);
          emit("JUMP", [s.k === "break" ? jumps.brk : jumps.cont]);
          break;
      }
    });

    stmt(body, null);
    // C lets main() end without a return and yields 0
    leave(fn.name === "main" && fn.ret.k === "int" ? { k: "num", v: 0, line: fn.line } : null, fn.line);
    enter.args = [fn.locals.length + maxDepth];
    alloc.args = [fn.locals.length];
    alloc.cells = fn.locals;
  };

  let size = 0;
  const globalCells: string[] = [];
  for (const g of program.globals) {
    if (globals.has(g.name)) throw new SourceError(`'${g.name}' is declared twice`, g.line);
    globals.set(g.name, { type: g.type, global: true, at: size });
    size += sizeOf(g.type, g.line);
    globalCells.push(...cellNames(g.name, g.type, g.line));
  }
  for (const f of program.functions) {
    if (f.name === "print" || f.name === "malloc" || globals.has(f.name)) throw new SourceError(`'${f.name}' is already taken`, f.line);
    if (f.ret.k === "struct") throw new SourceError(`Return a pointer to ${showType(f.ret)} instead`, f.line);
    functions.set(f.name, { name: f.name, ret: f.ret, label: new Label(f.name), line: f.line, params: f.params, locals: [] });
  }
  const main = functions.get("main")!;
  if (main.params.length) throw new SourceError("main() takes no parameters here", main.line);

  asm.line = main.line;
  const enter = emit("ENTER", [0]);
  emit("ALLOC", [size + 1], "result of main()");
  for (const g of program.globals) {
    if (!g.init) continue;
    asm.at(g.line, () => {
      value({ k: "assign", l: { k: "id", name: g.name, line: g.line }, r: g.init!, line: g.line });
      emit("POP");
    });
  }
  emit("MARK");
  emit("LOADC", [main.label], "start of main()");
  emit("CALL", [], "main()");
  emit("HALT");
  enter.args = [maxDepth];
  for (const f of program.functions) functionBody(functions.get(f.name)!, f.body);

  const byEntry = new Map([...functions.values()].map((f) => [f.label.at, f]));
  return {
    tree: cTree(program),
    code: asm.code,
    labels: asm.labels,
    start: () => new MiniC(asm.code, byEntry, [...globalCells, "result of main()"]),
    result: (m) => {
      const v = (m as MiniC).stack[size]?.v;
      return { title: "main() returned", value: main.ret.k === "void" || v === undefined ? "nothing" : String(v) };
    },
  };
}

const HEAP_END = 10_000;
type Frame = { fn: Fn; fp: number; call: Call; caller: Frame | null };
type Block = { addr: number; size: number; names?: string[]; at: number };

class MiniC implements Machine {
  pc = 0;
  now = 0;
  halted = false;
  active: Call | null = null;
  returned: Machine["returned"] = null;
  output: Output[] = [];
  events: string[] = [];
  stack: Cell[] = [];
  heap = new Map<number, Cell>();
  blocks: Block[] = [];
  fp = -1;
  ep = -1;
  np = HEAP_END;
  frame: Frame | null = null;

  constructor(readonly code: Instr[], readonly functions: ReadonlyMap<number, Fn>, readonly globals: string[]) {}

  clone(): MiniC {
    const c = new MiniC(this.code, this.functions, this.globals);
    Object.assign(c, this, { stack: [...this.stack], heap: new Map(this.heap), blocks: [...this.blocks], output: [...this.output] });
    return c;
  }

  private push(v: number | undefined, k: CellKind, what?: string): void {
    this.stack.push({ v, k, what, at: this.now });
  }
  private pop(): Cell & { v: number } {
    const c = this.stack.pop()!;
    if (c.v === undefined) throw new MachineError(`${c.what ?? "A cell"} is used before it has a value`);
    return c as Cell & { v: number };
  }
  private name(addr: number): string {
    if (addr >= this.np) {
      const b = this.blocks.find((x) => addr >= x.addr && addr < x.addr + x.size);
      return b?.names?.[addr - b.addr] ? `field ${b.names[addr - b.addr]}` : "heap cell";
    }
    let f = this.frame;
    while (f && addr < f.fp - 2 - Math.max(1, f.fn.params.length)) f = f.caller;
    if (!f) return this.globals[addr] ?? "temporary cell";
    const d = addr - f.fp;
    return (d <= -3 ? (f.fn.params[-3 - d]?.name ?? "result") : f.fn.locals[d - 1]) ?? "temporary cell";
  }
  private check(a: number): void {
    if ((a >= 0 && a < this.stack.length) || this.heap.has(a)) return;
    throw new MachineError(`Address ${a} belongs to neither the stack nor an allocated heap block`);
  }

  step(): void {
    const i = this.code[this.pc++]!;
    this.events = [];
    const s = this.stack;
    switch (i.op) {
      case "LOADC": {
        const c = i.args[0]!;
        if (c instanceof Label) this.push(c.at, "code", i.what);
        else this.push(c as number, i.what?.startsWith("address of") ? "stack" : "int", i.what);
        break;
      }
      case "LOADRC":
        this.push(this.fp + number(i), "stack", i.what);
        break;
      case "LOAD": {
        const a = this.pop().v;
        this.check(a);
        const c = a >= this.np ? this.heap.get(a)! : s[a]!;
        if (c.v === undefined) throw new MachineError(`${this.name(a)} is read before it has a value`);
        this.push(c.v, c.k, i.what);
        this.events.push(`${this.name(a)} (cell ${a}) holds ${c.v}`);
        break;
      }
      case "STORE": {
        const a = this.pop().v;
        this.check(a);
        const c = s.pop()!;
        this.events.push(`${this.name(a)} (cell ${a}) becomes ${c.v ?? "?"}`);
        const written = { ...c, at: this.now, what: undefined };
        if (a >= this.np) this.heap.set(a, written);
        else s[a] = written;
        this.push(c.v, c.k, i.what);
        break;
      }
      case "POP":
        s.pop();
        break;
      case "NEG":
        this.push((0 - this.pop().v) | 0, "int", i.what);
        break;
      case "NOT":
        this.push(this.pop().v === 0 ? 1 : 0, "int", i.what);
        break;
      case "PRINT": {
        const c = this.pop();
        this.output.push({ step: this.now, text: String(c.v), kind: "print" });
        this.push(c.v, c.k, i.what);
        break;
      }
      case "NEW": {
        const n = this.pop().v;
        if (n < 0) throw new MachineError(`malloc(${n}) needs a size of at least 0`);
        if (this.np - n <= this.ep) {
          this.push(0, "int", "malloc failed: 0");
          break;
        }
        this.np -= n;
        for (let a = this.np; a < this.np + n; a++) this.heap.set(a, { v: undefined, k: "none", at: this.now });
        this.events.push(`Block of ${n} cell${n === 1 ? "" : "s"} at ${this.np}`);
        this.blocks.push({ addr: this.np, size: n, names: i.cells, at: this.now });
        this.push(this.np, "heap", i.what);
        break;
      }
      case "MARK":
        this.push(this.ep, "stack", "saved EP");
        this.push(this.fp, "stack", "saved FP");
        break;
      case "CALL": {
        const to = this.pop().v;
        const fn = this.functions.get(to)!;
        this.push(this.pc, "code", "return address");
        this.fp = s.length - 1;
        const args = fn.params.map((_, n) => s[this.fp - 3 - n]!.v ?? "?");
        this.active = {
          id: this.now, parent: this.active, depth: (this.active?.depth ?? 0) + 1, title: `${fn.name}(${args.join(", ")})`, line: i.line,
        };
        this.frame = { fn, fp: this.fp, call: this.active, caller: this.frame };
        this.pc = to;
        this.events.push(`Frame of ${this.active.title} starts, FP = ${this.fp}`);
        break;
      }
      case "RETURN": {
        const { fn, call, caller } = this.frame!;
        const fp = this.fp;
        this.pc = s[fp]!.v!;
        this.ep = s[fp - 2]!.v!;
        this.fp = s[fp - 1]!.v!;
        if (this.ep >= this.np) throw new MachineError("Stack overflow");
        s.length = fp - 2;
        const r = s.pop()!;
        const result = fn.ret.k === "void" ? { v: undefined, k: "none" as const } : r;
        this.push(result.v, result.k, `result of ${call.title}`);
        this.returned = { call: call.id, text: fn.ret.k === "void" ? "" : String(result.v ?? "?") };
        this.frame = caller;
        this.active = call.parent;
        this.events.push(`Frame dropped, back to ${caller ? caller.call.title : "the start-up code"}, FP = ${this.fp}`);
        break;
      }
      case "HALT":
        this.halted = true;
        break;
      case "JUMP":
        this.pc = target(i);
        break;
      case "JUMPZ":
        if (this.pop().v === 0) this.pc = target(i);
        break;
      case "ALLOC":
        // globals live as long as the program and start out as 0
        for (let n = 0; n < number(i); n++) this.push(this.frame || n === number(i) - 1 ? undefined : 0, this.frame ? "none" : "int", i.what);
        break;
      case "ENTER":
        this.ep = s.length - 1 + number(i);
        if (this.ep >= this.np) throw new MachineError("Stack overflow: the stack would run into the heap");
        break;
      case "SLIDE": {
        const top = s.pop()!;
        s.length -= number(i);
        this.push(top.v, top.k, i.what);
        break;
      }
      default: {
        const b = this.pop();
        const a = this.pop();
        const pointer = a.k === "stack" || a.k === "heap" ? a.k : null;
        const v = arithmetic(i.op, a.v, b.v);
        this.push(v, pointer && (i.op === "ADD" || i.op === "SUB") && b.k === "int" ? pointer : "int", i.what);
      }
    }
    this.now++;
  }

  view(): View {
    const frames: Frame[] = [];
    for (let f = this.frame; f; f = f.caller) frames.unshift(f);
    const start = (f: Frame) => f.fp - 2 - Math.max(1, f.fn.params.length);
    const text = (c: Cell) => (c.v === undefined ? "?" : c.k === "code" ? `#${c.v}` : String(c.v));
    const cell = (addr: number, label: string, role: CellView["role"]): CellView => ({ ...this.stack[addr]!, addr, text: text(this.stack[addr]!), label, role });
    const segments: Segment[] = [];
    const end = (n: number) => (frames[n] ? start(frames[n]!) : this.stack.length);

    const base: CellView[] = [];
    for (let a = 0; a < end(0); a++) {
      const role = a < this.globals.length - 1 ? "global" : a === this.globals.length - 1 ? "result" : "temp";
      base.push(cell(a, role === "temp" ? (this.stack[a]!.what ?? "") : this.globals[a]!, role));
    }
    segments.push({ key: "base", title: "Globals", state: "base", cells: base });

    frames.forEach((f, n) => {
      const { params, locals } = f.fn;
      const cells: CellView[] = [];
      for (let a = start(f); a < end(n + 1); a++) {
        const d = a - f.fp;
        if (d <= -3) {
          const p = params[-3 - d]?.name;
          cells.push(cell(a, p ?? "result", p ? "arg" : "result"));
        } else if (d <= 0) cells.push(cell(a, ["return address", "saved FP", "saved EP"][-d]!, "org"));
        else if (d <= locals.length) cells.push(cell(a, locals[d - 1]!, "local"));
        else cells.push(cell(a, this.stack[a]!.what ?? "", "temp"));
      }
      segments.push({ key: `f${f.call.id}`, title: f.call.title, call: f.call.id, state: n === frames.length - 1 ? "active" : "waiting", cells });
    });

    const pointers = new Map<number, string[]>();
    const all = segments.flatMap((s) => s.cells);
    for (const c of all) if (c.k === "heap" && c.v !== undefined && c.role !== "temp") pointers.set(c.v, [...(pointers.get(c.v) ?? []), c.label]);
    // a block is garbage once no chain of pointers from the stack leads into it
    const blockOf = (a: number) => this.blocks.find((b) => a >= b.addr && a < b.addr + Math.max(1, b.size));
    const live = new Set<Block>();
    const mark = (cells: Iterable<Cell>) => {
      for (const c of cells) {
        const b = c.k === "heap" && c.v !== undefined ? blockOf(c.v) : undefined;
        if (!b || live.has(b)) continue;
        live.add(b);
        mark(Array.from({ length: b.size }, (_, n) => this.heap.get(b.addr + n)!));
      }
    };
    mark(all);
    const heap: HeapView[] = this.blocks.map((b) => {
      const fields = Array.from({ length: b.size }, (_, n) => {
        const c = this.heap.get(b.addr + n)!;
        return { name: b.names?.[n] || `[${n}]`, text: text(c), kind: c.k, target: c.k === "heap" ? blockOf(c.v!)?.addr : undefined, at: c.at };
      });
      return { addr: b.addr, tag: "block", fields, text: "", names: pointers.get(b.addr) ?? [], garbage: !live.has(b), at: b.at };
    });
    return {
      segments, heap,
      registers: [
        { name: "PC", value: String(this.pc), hint: "next instruction" },
        { name: "SP", value: String(this.stack.length - 1), hint: "topmost stack cell" },
        { name: "FP", value: String(this.fp), hint: "current frame: parameters below, locals above" },
        { name: "EP", value: String(this.ep), hint: "highest cell the current call can reach" },
        { name: "NP", value: String(this.np), hint: "lowest heap cell; the heap grows downwards" },
      ],
    };
  }
}
