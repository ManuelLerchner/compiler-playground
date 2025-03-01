import type { Explanation } from "../optimizer/explain";

/** The background to a phase; what it does stands in the page heading. */
export function Explain({ text }: { text: Explanation }) {
  return (
    <dl className="explain">
      <div><dt>What it is good for</dt><dd>{text.why}</dd></div>
      {text.rule && <div><dt>Rule</dt><dd>{text.rule}</dd></div>}
      {text.note && <div><dt>Note</dt><dd>{text.note}</dd></div>}
    </dl>
  );
}
