# Compiler playground

Workbenches that show what happens between source code and result. Everything runs in the browser.

**Optimizer** takes a small C program through syntax tree, control-flow graph, data-flow analyses and transformations, and prints the optimized graph as C again. Each analysis can be stepped, with the abstract state inside the graph nodes. The pipeline can be rearranged.

**CMa**, **MaMa** and **WiM** are virtual machines. The playground compiles and runs MiniC, MiniOCaml and MiniProlog on them. It steps forwards and backwards, labels every stack cell, draws the heap as linked objects, and shows calls and backtracking on a timeline.

The overview page explains what the machines have in common and links the lectures, textbooks and papers behind them.

It reimplements [program-optimization](https://github.com/ManuelLerchner/program-optimization) and [virtual-machines](https://github.com/ManuelLerchner/virtual-machines) in TypeScript.

## Development

```sh
npm ci
npm run dev
npm test
npm run build   # static files in build/
```

## Docker

```sh
docker build -t compiler-playground .
docker run --rm -p 8080:8080 compiler-playground
```

CI runs the tests and publishes `ghcr.io/manuellerchner/compiler-playground` for amd64 and arm64 from `main` and from version tags.

## Layout

| Path | Content |
| --- | --- |
| `src/c` | C subset shared by the optimizer and MiniC |
| `src/optimizer` | Graph, analyses, solver, transformations, translation back to C |
| `src/machines` | Compilers and machines, recorded runs with checkpoints |
| `src/ui` | React interface; Graphviz computes graph positions |
| `tests` | Comparison with the Python version, and random programs that run before and after each transformation |

## Limits

- Optimizer programs work on ints and one memory array `M`. Functions take no arguments and return values through globals.
- What a program computes is `result` and `M`. The optimizer may drop any other assignment, and a division by zero that nobody uses.
- Runs stop after 50,000 instructions.
- MiniOCaml is not type-checked, and its booleans are 0 and 1. MiniProlog has no arithmetic.
