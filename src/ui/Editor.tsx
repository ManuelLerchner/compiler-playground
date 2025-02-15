import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { HighlightStyle, StreamLanguage, bracketMatching, syntaxHighlighting } from "@codemirror/language";
import { EditorState, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, highlightActiveLine, keymap, lineNumbers, type DecorationSet } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { useEffect, useRef } from "react";

export type Language = "c" | "ml" | "prolog";
type Marks = { active: number[]; error: number };

const KEYWORDS: Record<Language, RegExp> = {
  c: /^(int|void|struct|if|else|while|do|for|return|break|continue|sizeof)$/,
  ml: /^(let|rec|and|in|fun|if|then|else|match|with|not|mod|print|true|false)$/,
  prolog: /^$/,
};
const language = (lang: Language) => StreamLanguage.define<{ comment: string | null }>({
  startState: () => ({ comment: null }),
  token(s, state) {
    if (state.comment) {
      if (s.skipTo(state.comment)) {
        s.match(state.comment);
        state.comment = null;
      } else s.skipToEnd();
      return "comment";
    }
    if (s.eatSpace()) return null;
    if (lang === "prolog" ? s.match("%") : s.match("//")) return s.skipToEnd(), "comment";
    if (lang === "ml" ? s.match("(*") : s.match("/*")) {
      state.comment = lang === "ml" ? "*)" : "*/";
      return "comment";
    }
    if (s.match(/^\d+/)) return "number";
    const word = s.match(/^[A-Za-z_][\w']*/) as RegExpMatchArray | null;
    if (word) {
      if (KEYWORDS[lang].test(word[0])) return "keyword";
      if (lang === "prolog") return /^[A-Z_]/.test(word[0]) ? "variableName" : "atom";
      return lang === "c" && s.match(/^\s*\(/, false) ? "atom" : null;
    }
    if (s.match(/^[-+*/%=<>!&|:?#]+/)) return "operator";
    s.next();
    return null;
  },
});
const colours = syntaxHighlighting(HighlightStyle.define([
  { tag: tags.keyword, color: "var(--blue)", fontWeight: "600" },
  { tag: tags.number, color: "var(--green)" },
  { tag: tags.comment, color: "var(--mut)" },
  { tag: tags.variableName, color: "var(--blue)" },
  { tag: tags.atom, color: "var(--teal)" },
]));

const setMarks = StateEffect.define<Marks>();
const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    for (const e of tr.effects) {
      if (!e.is(setMarks)) continue;
      const lines = new Map(e.value.active.map((l) => [l, "cm-now"]));
      if (e.value.error) lines.set(e.value.error, "cm-wrong");
      return Decoration.set([...lines].filter(([l]) => l > 0 && l <= tr.state.doc.lines).sort(([a], [b]) => a - b)
        .map(([l, cls]) => Decoration.line({ class: cls }).range(tr.state.doc.line(l).from)));
    }
    return set.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

type Props = { value: string; language: Language; label: string; onChange(v: string): void; active?: number[]; error?: number };

export function Editor({ value, language: lang, label, onChange, active = [], error = 0 }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const change = useRef(onChange);
  change.current = onChange;

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(), history(), bracketMatching(), highlightActiveLine(), language(lang), colours, marks, EditorState.tabSize.of(2),
          keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]), EditorView.contentAttributes.of({ "aria-label": label }),
          EditorView.updateListener.of((u) => u.docChanged && change.current(u.state.doc.toString())),
        ],
      }),
    });
    view.current = v;
    return () => v.destroy();
    // the document is pushed in by the effect below; only another language needs a new editor
  }, [lang, label]);

  useEffect(() => {
    const v = view.current!;
    if (v.state.doc.toString() !== value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } });
  }, [value, lang, label]);

  const key = active.join();
  useEffect(() => {
    const v = view.current!;
    v.dispatch({ effects: setMarks.of({ active, error }) });
    const line = active[0];
    if (!line || line > v.state.doc.lines || v.hasFocus) return;
    // scroll only the editor; scrollIntoView would move the page as well
    const block = v.lineBlockAt(v.state.doc.line(line).from);
    const box = v.scrollDOM;
    if (block.top < box.scrollTop || block.bottom > box.scrollTop + box.clientHeight) box.scrollTop = block.top - box.clientHeight / 2;
  }, [key, error, value, lang, label]);

  return <div className="editor" ref={host} />;
}

/** Read-only listing in the same colours. */
export function Listing({ code }: { code: string }) {
  return (
    <pre className="listing m" tabIndex={0}>
      {code.split("\n").map((line, i) => (
        <div key={i}><i>{i + 1}</i>{line.split(/(\b(?:int|void|if|else|while|do|return|break|continue|goto)\b|\b\d+\b)/).map((w, j) =>
          j % 2 ? <span key={j} className={/^\d/.test(w) ? "num" : "kw"}>{w}</span> : w)}</div>
      ))}
    </pre>
  );
}
