/** Texts shown next to a phase. */
export type Explanation = { what: string; why: string; rule?: string; note?: string };

export const FRONT: Record<"tree" | "cfg" | "result", Explanation> = {
  tree: {
    what: "The parser turns the text into a tree. Every node remembers the line it came from; point at one to find it in the source.",
    why: "Later phases work on structure, so brackets, precedence and layout only matter up to here.",
  },
  cfg: {
    what: "Nodes are program points, edges are commands. Pos(e) can only be passed if e is not 0, Neg(e) only if it is 0.",
    why: "Loops, breaks and branches all become plain edges, so an analysis needs one rule per command and no special cases.",
    note: "A read of M inside a larger expression becomes a load of its own. What a program computes is its result variable and the memory M; the optimizer may change everything else.",
  },
  result: {
    what: "The graph, translated back into C. Loops and branches are recovered from its shape; a jump that fits neither becomes a goto.",
    why: "It shows what the transformations did in the notation you started with.",
  },
};

export const ANALYSES: Record<string, Explanation> = {
  available: {
    what: "Which expressions have certainly been computed on every path to this point, with none of their variables changed since?",
    why: "An available expression does not have to be computed again.",
    rule: "Forward, intersection. A command adds what it evaluates and removes everything that mentions the variable it assigns. A store removes all loads, since it might hit any address.",
  },
  verybusy: {
    what: "Which expressions will certainly be computed on every path from here, before any of their variables changes?",
    why: "A very busy expression can be computed right here without wasting work on any path.",
    rule: "Backward, intersection. A command removes what mentions the variable it assigns, then adds what it evaluates.",
  },
  live: {
    what: "Which variables may still be read before they are overwritten?",
    why: "Variables that are live at the same time need different registers.",
    rule: "Backward, union. An assignment removes its target and adds the variables on its right.",
  },
  truelive: {
    what: "Which variables may still influence the outcome?",
    why: "An assignment to any other variable has no effect and can go.",
    rule: "Backward, union. Like liveness, but x = e only makes the variables of e live if x itself is live. That way chains of useless assignments vanish together.",
  },
  predominators: {
    what: "Which points does every path from the entry to here pass through?",
    why: "An edge back to a dominating point closes a loop with a single entry, which is the kind that can be rotated.",
    rule: "Forward, intersection. Every point dominates itself.",
  },
  reaching: {
    what: "Which assignments may have produced the value a variable has here? x@n is the assignment to x that ends in n.",
    why: "Where several definitions of a live variable meet, SSA form needs a copy that merges them.",
    rule: "Forward, union. An assignment replaces all definitions of its variable by itself.",
  },
  stores: {
    what: "For every expression: which variables certainly hold the value it has right now?",
    why: "If a variable and a register hold the same value, the variable can be replaced and often becomes dead.",
    rule: "Forward, intersection per expression. x = e adds x to the holders of e, x = y adds x wherever y is one. Changing a variable of e empties its set.",
  },
  constants: {
    what: "Which variables and memory cells have the same known value on every path? ⊤ means unknown, ⊥ unreachable.",
    why: "Known values can be computed now, and conditions with a known outcome lose one branch.",
    rule: "Forward. Two different values join to ⊤. A store to an unknown address forgets all of M.",
  },
  intervals: {
    what: "Between which bounds does each variable stay? ⊤ means no bound is known, ⊥ that the point cannot be reached.",
    why: "Bounds decide comparisons even if the exact value is unknown, for example array checks inside a loop.",
    rule: "Forward. Intervals join to the smallest interval around both. At loop heads (yellow), widening ∇ sends a growing bound straight to infinity, otherwise the bound could climb forever. Narrowing Δ afterwards recovers what the loop condition implies.",
  },
};

export const TRANSFORMS: Record<string, Explanation> = {
  "T0": {
    what: "Merges the two ends of every edge without a command.",
    why: "Other transformations leave such edges behind. Removing them saves jumps and keeps the graph readable.",
  },
  "T1.1": {
    what: "Splits x = e into T_e = e and x = T_e, with one fixed register per expression. Conditions, loads and stores are treated the same way.",
    why: "Afterwards every value of e can be found in T_e. This makes the program longer first; the next steps profit from it.",
  },
  "T1.2": {
    what: "Removes T_e = e wherever e is available.",
    why: "The register still holds that value.",
    rule: "T_e = e becomes a skip if e ∈ A[u].",
  },
  "T2": {
    what: "Removes assignments to variables that are not truly live afterwards.",
    why: "Nothing that counts depends on them.",
    rule: "x = e becomes a skip if x ∉ L*[v]. Loads count as assignments, stores always stay.",
  },
  "T3": {
    what: "Reads a value from its register T_e instead of from a variable that holds a copy.",
    why: "The copy is often not needed any more and T2 can remove it.",
    rule: "x becomes T_e if both are in V[u](e).",
  },
  "T4": {
    what: "Inserts known values, computes constant expressions and removes branches that cannot be taken.",
    why: "Work done now does not have to be done at run time.",
  },
  "T5": {
    what: "Removes branches whose condition has the same truth value for all values inside the computed bounds.",
    why: "The check costs time and never decides anything.",
    rule: "Pos(e) becomes a skip if ⟦e⟧ excludes 0. An edge whose outcome is impossible disappears, together with everything only reachable through it.",
  },
  "T5.1": {
    what: "Computes very busy expressions as early as possible: on the edges where they become busy and are not available yet.",
    why: "Computations that some path repeats, or a loop repeats every round, then happen once.",
    rule: "Edge (u, v) gets T_e = e for all e in B[v] that are not in ⟦edge⟧(A[u] ∪ B[u]).",
  },
  "T5.2": {
    what: "Replaces the original computations by the register that already holds the value.",
    why: "Without this step the hoisted computation would only be extra work.",
  },
  "T6": {
    what: "Copies the loop condition to the end of the body, so the loop turns from while into if plus do-while.",
    why: "Each round needs one jump less, and there is now a point that is only passed when the body runs. Hoisted code belongs there.",
    rule: "Applies to a back edge into v if v and the start of its body dominate the source of the edge.",
  },
  "T9": {
    what: "Replaces a call by a copy of the function body with renamed local variables.",
    why: "Saves the call, and the body can be optimized for this place.",
    note: "Calls inside the copy are unfolded once more, so recursive functions stay finite.",
  },
  "T11": {
    what: "Replaces a call that is the last action of its own function by a jump to the start of the function.",
    why: "The stack frame is reused. The recursion becomes a loop.",
    note: "Only calls to the function itself qualify here.",
  },
  "SSA.1": {
    what: "Gives every edge into a join its own point with an empty edge behind it.",
    why: "The merging copies of the next step need a place that belongs to exactly one predecessor.",
  },
  "SSA.2": {
    what: "Places x = x on all edges into a join if different definitions of a live x arrive there. All copies of one edge happen at the same time.",
    why: "The join becomes a definition of its own. That can make other joins ambiguous, so the step repeats until nothing changes.",
  },
  "SSA.3": {
    what: "Renames each definition after the point where it ends. Every variable now has exactly one definition, apart from the copies at a join, which share theirs.",
    why: "The name alone says which value is meant. Values present at the start keep their plain name.",
  },
  "RA": {
    what: "Maps the variables to as few registers as possible. Two variables that are live at the same time need different ones.",
    why: "In SSA form the conflicts form a chordal graph, and handing out the lowest free register in dominance order is already optimal.",
  },
};
