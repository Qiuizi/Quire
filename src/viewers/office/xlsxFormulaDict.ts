export const XLSX_FUNCTION_DESC_ZH: Record<string, string> = {
  SUM: "求和", AVERAGE: "平均值", COUNT: "统计数值个数", COUNTA: "统计非空单元格个数", IF: "条件判断",
  IFERROR: "出错时返回备用值", VLOOKUP: "纵向查找", HLOOKUP: "横向查找", INDEX: "按行列返回区域中的值", MATCH: "查找值在数组中的位置",
  ROUND: "四舍五入", ROUNDUP: "向上舍入", ROUNDDOWN: "向下舍入", ABS: "绝对值", MAX: "最大值", MIN: "最小值",
  LEN: "文本长度", LEFT: "从左侧截取文本", RIGHT: "从右侧截取文本", MID: "从中间截取文本", TRIM: "去除多余空格",
  CONCAT: "连接文本", TEXTJOIN: "按分隔符连接文本", TEXT: "按格式转换文本", DATE: "由年月日构造日期", TODAY: "今天的日期", NOW: "当前日期时间",
  AND: "所有条件为真", OR: "任一条件为真", NOT: "取反", COUNTIF: "按条件计数", SUMIF: "按条件求和", COUNTIFS: "多条件计数", SUMIFS: "多条件求和",
  MEDIAN: "中位数", STDEV: "样本标准差", PI: "圆周率", MOD: "求余", INT: "向下取整", SQRT: "平方根", POWER: "乘幂",
};
export const XLSX_ERROR_REASON_ZH: Record<string, string> = {
  "#DIV/0!": "除数为零", "#REF!": "引用的单元格已失效", "#NAME?": "无法识别的函数或名称", "#VALUE!": "参数类型不正确",
  "#N/A": "找不到匹配值", "#NUM!": "数值超出范围或无效", "#NULL!": "区域交集为空", "#SPILL!": "动态数组溢出区域被占用",
  "#CALC!": "公式计算错误", "#CIRC!": "存在循环引用，无法计算最终结果",
};
export function unsupportedFunctionText(name: string): string { return `Quire 暂不支持函数 ${name.toUpperCase()}，显示的是文件中保存的结果`; }
export function errorReasonZh(err: string | null | undefined): string { return XLSX_ERROR_REASON_ZH[(err ?? "").toUpperCase()] ?? "公式计算错误"; }
export function levenshtein(a: string, b: string): number {
  const s = a.toUpperCase(), t = b.toUpperCase();
  const dp = Array.from({ length: t.length + 1 }, (_, j) => j);
  for (let i = 1; i <= s.length; i++) {
    let prev = dp[0]; dp[0] = i;
    for (let j = 1; j <= t.length; j++) { const tmp = dp[j]; dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (s[i - 1] === t[j - 1] ? 0 : 1)); prev = tmp; }
  }
  return dp[t.length];
}
export function suggestFunction(name: string, catalog: Array<{ name: string }>): string | null {
  const q = name.trim().toUpperCase();
  if (!q) return null;
  let best: string | null = null; let dist = 3;
  for (const f of catalog) {
    if (f.name.toUpperCase() === q) return null;
    const d = levenshtein(q, f.name);
    if (d <= 2 && d < dist) { dist = d; best = f.name; }
  }
  return best ? `是否想用 ${best.toUpperCase()}？` : null;
}
export function suggestFunctions(prefix: string, catalog: Array<{ name: string; signature: string; supported: boolean }>, limit = 6, onlyUnsupported = false) {
  const p = prefix.toUpperCase();
  return catalog.filter((f) => f.name.toUpperCase().startsWith(p) && (!onlyUnsupported || !f.supported)).slice(0, limit);
}
export function formulaFunctionPrefix(input: string): string | null {
  if (!input.startsWith("=")) return null;
  const m = input.match(/(?:^|[^A-Za-z0-9_.])([A-Za-z][A-Za-z0-9_.]*)$/);
  return m ? m[1] : null;
}
export function currentArgIndex(input: string): number {
  let depth = 0, arg = 0, inStr = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === "(") { depth++; if (depth === 1) arg = 0; }
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 1) arg++;
  }
  return arg;
}
export function splitSignatures(sig: string): string[] {
  const inner = sig.replace(/^[^(]*\(/, "").replace(/\)\s*$/, "");
  if (!inner.trim()) return [];
  const out: string[] = []; let cur = "", d = 0, q = false;
  for (const ch of inner) {
    if (ch === '"') q = !q;
    if (!q && ch === "(") d++;
    if (!q && ch === ")") d--;
    if (!q && d === 0 && ch === ",") { out.push(cur.trim()); cur = ""; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
export function toggleAbsoluteRef(ref: string): string {
  const m = ref.match(/^(\$?)([A-Z]+)(\$?)(\d+)$/i);
  if (!m) return ref;
  const [, cAbs, col, rAbs, row] = m;
  if (!cAbs && !rAbs) return `$${col.toUpperCase()}$${row}`;
  if (cAbs && rAbs) return `$${col.toUpperCase()}${row}`;
  if (cAbs && !rAbs) return `${col.toUpperCase()}$${row}`;
  if (!cAbs && rAbs) return `${col.toUpperCase()}${row}`;
  return `${col.toUpperCase()}${row}`;
}
export function toggleRefAtCaret(input: string, caret: number): { input: string; caret: number } {
  const re = /\$?[A-Za-z]{1,3}\$?\d+/g; let m: RegExpExecArray | null;
  while ((m = re.exec(input))) {
    if (caret >= m.index && caret <= m.index + m[0].length) {
      const next = toggleAbsoluteRef(m[0]);
      return { input: input.slice(0, m.index) + next + input.slice(m.index + m[0].length), caret: m.index + next.length };
    }
  }
  return { input, caret };
}
export function pillText(status: string, errorCount = 0, unsupportedCount = 0, formulaCount = 0): string {
  switch (status) {
    case "notNeeded": return formulaCount === 0 ? "" : "未重算";
    case "idle": return "未重算";
    case "running": case "stale": return "重算中…";
    case "done": return errorCount > 0 ? `有 ${errorCount} 个错误` : "已重算";
    case "cancelled": return "已取消重算";
    case "timeout": return "重算超时";
    case "skippedLimit": return "大表未自动重算";
    default: return unsupportedCount > 0 ? `另有 ${unsupportedCount} 个未支持的函数` : "";
  }
}
export function pillTone(status: string, errorCount = 0): "none" | "neutral" | "accent" | "green" | "red" | "amber" {
  if (status === "notNeeded") return "none";
  if (status === "running" || status === "stale") return "accent";
  if (status === "done") return errorCount > 0 ? "red" : "green";
  if (status === "timeout" || status === "skippedLimit") return "amber";
  return "neutral";
}
export function mapRecalcError(e: unknown): string {
  const err = e as { code?: string; details?: { reason?: string } };
  if (err?.code === "BUDGET_EXCEEDED") return "公式过多，无法重算，显示的是文件中保存的结果";
  if (err?.code === "NOT_FOUND") return "表格会话已失效，请重新打开";
  if (err?.code === "PARSE_FAILED") return "无法重算此工作簿，显示的是文件中保存的结果";
  return "重算失败";
}


