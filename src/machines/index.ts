import type { Compiled, OpInfo } from "./machine";
import { compileMaMa, MAMA_OPS } from "./mama";
import { compileMiniC, MINIC_OPS } from "./minic";
import { compileWiM, WIM_OPS } from "./wim";

export type MachineId = "minic" | "mama" | "wim";
export type Options = { lazy: boolean };

export const MACHINES: Record<MachineId, { ops: Record<string, OpInfo>; compile(src: string, o: Options): Compiled }> = {
  minic: { ops: MINIC_OPS, compile: compileMiniC },
  mama: { ops: MAMA_OPS, compile: (src, o) => compileMaMa(src, o.lazy ? "cbn" : "cbv") },
  wim: { ops: WIM_OPS, compile: compileWiM },
};
