import type { MouseEvent } from "react";
import { MACHINE_INFO } from "../machines/presets";
import { WORKBENCHES } from "./pages";

const LECTURES = {
  machines: "https://www.cs.cit.tum.de/pl/lehre/sommersemester-23/vorlesungen/virtual-machines-1/",
  optimization: "https://www.cs.cit.tum.de/fileadmin/w00cfj/pl/ProgOpt/folien.pdf",
};
const BOOKS = [
  { title: "Compiler Design: Virtual Machines", by: "Wilhelm and Seidl, 2010", url: "https://doi.org/10.1007/978-3-642-14909-2" },
  { title: "Compiler Design: Analysis and Transformation", by: "Seidl, Wilhelm and Hack, 2012", url: "https://doi.org/10.1007/978-3-642-17548-0" },
];
const PAPERS = [
  { title: "The Mechanical Evaluation of Expressions", by: "Landin, 1964", url: "https://doi.org/10.1093/comjnl/6.4.308", about: "an early abstract machine for functional programs" },
  { title: "A Unified Approach to Global Program Optimization", by: "Kildall, 1973", url: "https://doi.org/10.1145/512927.512945", about: "data-flow analysis" },
  { title: "Abstract Interpretation", by: "Cousot and Cousot, 1977", url: "https://doi.org/10.1145/512950.512973", about: "the theory behind interval analysis" },
  { title: "Register Allocation & Spilling via Graph Coloring", by: "Chaitin, 1982", url: "https://doi.org/10.1145/872726.806984", about: "sharing registers between variables" },
  { title: "An Abstract Prolog Instruction Set", by: "Warren, 1983", url: "https://www.sri.com/publication/cyber-formal-methods-pubs/an-abstract-prolog-instruction-set/", about: "the best-known machine for Prolog" },
  { title: "Efficiently Computing Static Single Assignment Form", by: "Cytron and others, 1991", url: "https://doi.org/10.1145/115372.115320", about: "SSA form" },
];

export function OverviewPage({ link }: { link(to: string): { href: string; onClick(e: MouseEvent): void } }) {
  return (
    <div className="overview">
      <p className="lead">This site runs small programs and shows every step along the way. The optimizer takes C, the three virtual machines run C, OCaml and Prolog.</p>
      <div className="cards">
        {WORKBENCHES.map((p) => <a key={p.path} {...link(p.path)} data-language={p.language}><small>{p.language}</small><h2>{p.title}</h2><p>{p.about}</p></a>)}
      </div>

      <h2>The machines</h2>
      <p>CMa, MaMa and WiM are stack machines. The register PC holds the number of the next instruction. An instruction pops its operands off the stack and pushes its result back on. Each cell holds one number or one address.</p>
      <p>There is no garbage collector, and runs stop after 50,000 instructions. The rest depends on the language:</p>
      <div className="scroll">
        <table>
          <thead><tr><td />{Object.values(MACHINE_INFO).map((m) => <th key={m.title} scope="col">{m.title}</th>)}</tr></thead>
          <tbody>
            <tr><th scope="row">On the stack</th><td>Numbers and addresses</td><td>Mostly references to the heap</td><td>References to terms</td></tr>
            <tr><th scope="row">In the heap</th><td>Blocks from malloc</td><td>Numbers, lists, functions and postponed computations</td><td>Atoms, variables and structures</td></tr>
            <tr><th scope="row">When a step fails</th><td>The program stops</td><td>The program stops</td><td>The search goes back to the last open choice</td></tr>
          </tbody>
        </table>
      </div>
      <p>Careful with the instruction names. MARK, CALL and ALLOC exist on more than one machine and do not do the same thing everywhere. The Machine tab under the source code lists all instructions.</p>

      <h2>C in the optimizer and C on CMa</h2>
      <p>Both use the same parser, but the optimizer only handles ints, one global array M and functions without parameters. CMa also has parameters, return values, pointers and structs. Examples from one page usually do not run on the other.</p>

      <h2>Sources</h2>
      <p>Everything here is based on two lectures at TUM, <a href={LECTURES.machines}>Virtual Machines</a> and <a href={LECTURES.optimization}>Program Optimization</a>, and their textbooks:</p>
      <ul>{BOOKS.map((b) => <li key={b.url}><a href={b.url}>{b.title}</a>, {b.by}</li>)}</ul>
      <p>Older papers on the same topics:</p>
      <ul>{PAPERS.map((p) => <li key={p.url}><a href={p.url}>{p.title}</a>, {p.by}: {p.about}</li>)}</ul>
    </div>
  );
}
