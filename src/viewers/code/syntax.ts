//! Lightweight low-saturation syntax highlighting for the M3-C code viewer (no tree-sitter / syntect).
export type TokenClass = "plain" | "keyword" | "string" | "comment" | "number" | "tag";

const KEYWORDS = new Set([
  "fn", "let", "mut", "pub", "impl", "struct", "enum", "trait", "match", "if", "else", "for", "while", "loop", "return", "use", "mod", "async", "await", "const", "type", "where",
  "def", "class", "import", "from", "as", "with", "try", "except", "finally", "lambda", "yield", "pass", "raise", "None", "True", "False",
  "function", "var", "export", "default", "interface", "extends", "new", "this", "throw", "catch", "switch", "case", "break", "continue",
  "package", "func", "go", "defer", "range", "select", "chan", "map", "nil", "true", "false", "null", "true", "false", "typeof", "in", "of",
]);

export interface CodeToken { text: string; cls: TokenClass }

/** Tokenizes a single line deterministically for renderer spans. */
export function tokenizeCodeLine(line: string): CodeToken[] {
  const out: CodeToken[] = [];
  let i = 0;
  const push = (text: string, cls: TokenClass = "plain") => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.cls === cls) last.text += text;
    else out.push({ text, cls });
  };
  while (i < line.length) {
    const rest = line.slice(i);
    if (rest.startsWith("//") || rest.startsWith("#") && !/^#\w+\s*\(/.test(rest)) { push(rest, "comment"); break; }
    if (line.startsWith("/*", i)) {
      const end = line.indexOf("*/", i + 2);
      if (end < 0) { push(line.slice(i), "comment"); break; }
      push(line.slice(i, end + 2), "comment"); i = end + 2; continue;
    }
    const ch = line[i];
    if (ch === "\"" || ch === "'" || ch === "`") {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === "\\") { j += 2; continue; }
        if (line[j] === ch) { j += 1; break; }
        j += 1;
      }
      push(line.slice(i, j), "string"); i = j; continue;
    }
    const word = /^[A-Za-z_$][\w$]*/.exec(rest);
    if (word) {
      push(word[0], KEYWORDS.has(word[0]) ? "keyword" : "plain");
      i += word[0].length; continue;
    }
    const num = /^\d[\w.]*/.exec(rest);
    if (num) { push(num[0], "number"); i += num[0].length; continue; }
    push(ch); i += 1;
  }
  return out;
}

export function countCodeLines(text: string): number {
  if (!text) return 0;
  return text.split(/\r\n|\r|\n/).length;
}