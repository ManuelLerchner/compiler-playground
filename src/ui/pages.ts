import type { MachineId } from "../machines";

export type Workbench = { path: string; title: string; language: string; about: string; machine?: MachineId };

export const WORKBENCHES: Workbench[] = [
  { path: "/optimizer", title: "Optimizer", language: "C", about: "Control-flow graphs, data-flow analyses and the transformations that use them." },
  { path: "/machines/cma", title: "CMa", language: "C", machine: "minic", about: "Stack frames, pointers, structs and malloc." },
  { path: "/machines/mama", title: "MaMa", language: "OCaml", machine: "mama", about: "Closures, partial application and lists, with call-by-value or call-by-name." },
  { path: "/machines/wim", title: "WiM", language: "Prolog", machine: "wim", about: "Unification, backtracking and cuts." },
];

/** The workbench at a path, or undefined for the overview. */
export function pageAt(path: string): Workbench | undefined {
  const clean = path.replace(/\/+$/, "");
  // links from before every machine had its own page
  return WORKBENCHES.find((p) => p.path === (clean === "/machines" ? "/machines/cma" : clean));
}
