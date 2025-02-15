import type { TreeNode } from "../c/parser";

/** Syntax tree as an outline; pointing at a node reports its source line. */
export function Tree({ root, onLine }: { root: TreeNode; onLine(line: number): void }) {
  const rows: { node: TreeNode; prefix: string }[] = [];
  const walk = (node: TreeNode, lead: string, branch: string) => {
    rows.push({ node, prefix: lead + branch });
    const inner = lead + (branch === "" ? "" : branch === "└ " ? "  " : "│ ");
    node.children.forEach((c, i) => walk(c, inner, i === node.children.length - 1 ? "└ " : "├ "));
  };
  walk(root, "", "");
  return (
    <div className="tree m" onMouseLeave={() => onLine(0)}>
      {rows.map(({ node, prefix }, i) => (
        <div key={i} onMouseEnter={() => onLine(node.line)} onClick={() => onLine(node.line)}>
          <span className="mut">{prefix}</span>{node.label}
        </div>
      ))}
    </div>
  );
}
