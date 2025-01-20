/** An error in the user's program, tied to a source line where one is known. */
export class SourceError extends Error {
  constructor(message: string, readonly line: number = 0) {
    super(message);
  }
}

export type Token = { t: "num" | "id" | "sym" | "eof"; v: string; line: number };

export type LexerSpec = {
  /** Longest symbols first. */
  symbols: string[];
  lineComment: string;
  blockComment?: [string, string];
  identifier?: RegExp;
};

export function tokenize(src: string, spec: LexerSpec): Token[] {
  const out: Token[] = [];
  const ident = new RegExp(spec.identifier ?? /[A-Za-z_][A-Za-z0-9_]*/, "y");
  const num = /\d+/y;
  let i = 0;
  let line = 1;
  while (i < src.length) {
    const c = src[i]!;
    if (c === "\n") line++;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (src.startsWith(spec.lineComment, i)) {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (spec.blockComment && src.startsWith(spec.blockComment[0], i)) {
      const end = src.indexOf(spec.blockComment[1], i + 2);
      if (end < 0) throw new SourceError("Comment is never closed", line);
      line += src.slice(i, end).split("\n").length - 1;
      i = end + spec.blockComment[1].length;
      continue;
    }
    num.lastIndex = ident.lastIndex = i;
    const n = num.exec(src)?.[0];
    const id = n ? undefined : ident.exec(src)?.[0];
    const sym = n || id ? undefined : spec.symbols.find((s) => src.startsWith(s, i));
    const v = n ?? id ?? sym;
    if (!v) throw new SourceError(`Unexpected character '${c}'`, line);
    if (n && Number(n) > 2147483647) throw new SourceError(`${n} does not fit into a 32-bit int`, line);
    out.push({ t: n ? "num" : id ? "id" : "sym", v, line });
    i += v.length;
  }
  out.push({ t: "eof", v: "end of input", line });
  return out;
}

export class TokenStream {
  private pos = 0;
  constructor(private readonly tokens: Token[]) {}

  peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)]!;
  }
  next(): Token {
    const t = this.peek();
    this.pos++;
    return t;
  }
  is(v: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t.t !== "eof" && t.v === v;
  }
  accept(v: string): boolean {
    if (!this.is(v)) return false;
    this.pos++;
    return true;
  }
  expect(v: string): Token {
    const t = this.peek();
    if (!this.is(v)) throw new SourceError(`Expected '${v}' but found '${t.v}'`, t.line);
    return this.next();
  }
  ident(what = "a name", reserved?: ReadonlySet<string>): Token {
    const t = this.peek();
    if (t.t !== "id" || reserved?.has(t.v)) throw new SourceError(`Expected ${what} but found '${t.v}'`, t.line);
    return this.next();
  }
  get line(): number {
    return this.peek().line;
  }
  get done(): boolean {
    return this.peek().t === "eof";
  }
}
