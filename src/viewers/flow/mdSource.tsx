import type { ReactNode } from "react";

/**
 * 双栏左栏「Markdown 源码」语法着色：只弱化标记符号（# / ** / 列表符 / 引用 / 反引号等），
 * 正文保持原样，供与透明 textarea 叠层显示。返回值与原文逐字符一致（不含任何额外可见字符）。
 */
export function highlightMarkdownSource(src: string): ReactNode[] {
  const out: ReactNode[] = [];
  const lines = src.split("\n");
  let fence: string | null = null;
  let key = 0;

  const mark = (text: string, cls: string): void => {
    if (!text) return;
    out.push(
      <span key={`m${key++}`} className={cls}>
        {text}
      </span>,
    );
  };
  const inline = (text: string): void => {
    if (!text) return;
    const re = /(`+|\*\*|__|~~|\*|_)/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) out.push(text.slice(last, m.index));
      mark(m[0], "md-src-marker");
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push(text.slice(last));
  };

  lines.forEach((line, idx) => {
    const newline = idx < lines.length - 1 ? "\n" : "";
    const fenceMatch = line.match(/^(\s{0,3})(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (fenceMatch && fenceMatch[2][0] === fence[0] && fenceMatch[2].length >= fence.length) {
        mark(line, "md-src-marker");
        fence = null;
      } else {
        mark(line, "md-src-code");
      }
      if (newline) out.push(newline);
      return;
    }
    if (fenceMatch) {
      mark(line, "md-src-marker");
      fence = fenceMatch[2];
      if (newline) out.push(newline);
      return;
    }
    const heading = line.match(/^(\s{0,3})(#{1,6})(?=\s|$)/);
    if (heading) {
      if (heading[1]) out.push(heading[1]);
      mark(heading[2], "md-src-marker");
      inline(line.slice(heading[0].length));
    } else {
      const quote = line.match(/^(\s{0,3})(>+ ?)/);
      const list = line.match(/^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s*)?/);
      if (quote) {
        if (quote[1]) out.push(quote[1]);
        mark(quote[2], "md-src-marker");
        inline(line.slice(quote[0].length));
      } else if (list) {
        if (list[1]) out.push(list[1]);
        mark(list[2], "md-src-marker");
        out.push(list[3]);
        if (list[4]) {
          const task = list[4];
          const lead = task.length - task.trimStart().length;
          mark(task.trim(), "md-src-marker");
          if (lead > 0) out.push(task.slice(0, lead));
          if (task.length > task.trimEnd().length) out.push(task.slice(task.trimEnd().length));
        }
        inline(line.slice(list[0].length));
      } else {
        inline(line);
      }
    }
    if (newline) out.push(newline);
  });
  return out;
}