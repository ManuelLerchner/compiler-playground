const files = import.meta.glob<string>("./examples/*.c", { query: "?raw", import: "default", eager: true });
const source = (name: string) => files[`./examples/${name}.c`]!;

export type OptimizerPreset = { id: string; title: string; about: string; source: string; pipeline: string[] };

const FULL = ["T4", "T5", "T6", "T1.1", "T1.2", "T3", "T2", "T5.1", "T5.2", "T3", "T2", "T5", "T0"];
const REGISTERS = ["SSA.1", "SSA.2", "SSA.3", "RA", "T0"];
const preset = (id: string, title: string, pipeline: string[], about: string): OptimizerPreset => ({ id, title, pipeline, about, source: source(id) });

export const OPTIMIZER_PRESETS: OptimizerPreset[] = [
  preset("interval_analysis", "Bounds checks in a loop", ["T5", "T0"],
    "The body checks 0 <= i and i < 5 although the loop already guarantees both. Interval analysis proves it, and the checks disappear."),
  preset("available_expr", "Repeated expressions", ["T1.1", "T1.2", "T0"],
    "y + 3 and M[i] are computed more than once. Watch where the store to M[i] makes the earlier load unusable."),
  preset("dead_variables", "Overwritten variable", ["T2", "T0"],
    "The first value of x is overwritten before anyone reads it."),
  preset("dead_variables2", "Loop with nothing dead", ["T2", "T0"],
    "Every assignment feeds the final store, so the transformation has to leave the loop alone."),
  preset("true_liveness", "Dead chain", ["T2", "T0"],
    "x is only used to compute z, and z is never used. True liveness removes both at once, plain liveness would need two rounds."),
  preset("superflous", "Needless copies", ["T1.1", "T3", "T2", "T0"],
    "Values travel through T, y, z and w. Copy propagation reads them from their registers, which leaves the copies dead."),
  preset("decr", "Decrement in memory", ["T1.1", "T1.2", "T3", "T2", "T0"],
    "The address A + 7 is computed for the load and again for the store."),
  preset("constant_propagation", "Constants through memory", ["T4", "T0"],
    "x, y and u are known, so the analysis can even follow the values stored in M[42]."),
  preset("very_busy", "Same work on both paths", ["T5.1", "T5.2", "T0"],
    "x + 1 is needed after the branch whichever way it goes, but only one side computes it early."),
  preset("very_busy_loop_invariant", "Loop-invariant code", ["T5.1", "T5.2", "T0"],
    "b + 3 never changes inside the loop. Because the do-while body always runs, the computation can move in front of it."),
  preset("loop_rotation", "Loop rotation", ["T6"],
    "Turns a while loop into an if around a do-while. That creates the spot where loop-invariant code can go."),
  preset("inline", "Inlining a function", ["T9"],
    "The body of max() replaces the call. Arguments and results travel through globals here."),
  preset("tail_recursive", "Tail recursion", ["T11"],
    "fact() calls itself as its last action, so the call can become a jump back to the start."),
  preset("static_single_assigment_form", "SSA with an early exit", REGISTERS,
    "Two paths leave the loop with different values of y. SSA form gives each its own name, then registers are assigned."),
  preset("static_single_assigment_form_factorial", "SSA for a factorial", REGISTERS,
    "x and y change on every round. Parallel copies at the loop head merge the old and the new version."),
  preset("factorial", "Factorial of a constant", FULL,
    "The complete pipeline on a small loop. Interval analysis runs a second time at the end, because rotating the loop leaves a check that never fails."),
  preset("big_program", "Greatest common divisor", FULL,
    "The complete pipeline on a program with nested branches and a flag that controls the loop."),
];

export const DEFAULT_PIPELINE = FULL;
