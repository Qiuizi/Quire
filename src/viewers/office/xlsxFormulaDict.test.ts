import { describe, expect, it } from "vitest";
import { XLSX_ERROR_REASON_ZH, XLSX_FUNCTION_DESC_ZH, currentArgIndex, formulaFunctionPrefix, mapRecalcError, pillText, pillTone, splitSignatures, suggestFunction, suggestFunctions, toggleAbsoluteRef, toggleRefAtCaret, unsupportedFunctionText } from "./xlsxFormulaDict";

describe("M XLSX formula dictionary and helpers", () => {
  it("contains Chinese descriptions and error reasons including #CIRC!", () => {
    expect(XLSX_FUNCTION_DESC_ZH.SUM).toBe("求和");
    expect(XLSX_FUNCTION_DESC_ZH.IF).toBe("条件判断");
    expect(XLSX_ERROR_REASON_ZH["#CIRC!"]).toContain("循环引用");
    expect(XLSX_ERROR_REASON_ZH["#DIV/0!"]).toBe("除数为零");
    expect(unsupportedFunctionText("foo")).toContain("Quire 暂不支持函数 FOO");
    expect(unsupportedFunctionText("foo")).toContain("FOO");
    expect(unsupportedFunctionText("foo")).toContain("保存的结果");
  });
  it("suggests close function names within edit distance 2", () => {
    const cat = [{ name: "SUM" }, { name: "SUMSQ" }, { name: "AVERAGE" }];
    expect(suggestFunction("SUN", cat)).toBe("是否想用 SUM？");
    expect(suggestFunction("sum", cat)).toBeNull();
    expect(suggestFunction("XXXXXXXXXXXXXXXXX", cat)).toBeNull();
  });
  it("extracts function prefix, arguments and signature parts", () => {
    const cat = [{ name: "SUM", signature: "SUM(number1, number2, ...)", supported: true }, { name: "SUMIF", signature: "SUMIF(range, criteria, sum_range)", supported: false }];
    expect(formulaFunctionPrefix("=SU")).toBe("SU");
    expect(formulaFunctionPrefix("=SUM(A1:A2)")).toBeNull();
    expect(suggestFunctions("SU", cat, 6)).toHaveLength(2);
    expect(suggestFunctions("SU", cat, 6, true)[0].name).toBe("SUMIF");
    expect(currentArgIndex("=IF(A1>0, SUM(B1, B2)")).toBe(1);
    expect(currentArgIndex("=IF(A1>0, SUM(B1, B2)")).toBe(1);
    expect(currentArgIndex("=SUM(A1, B1)")).toBe(1);
    expect(splitSignatures("IF(logical_test, value_if_true, value_if_false)")).toEqual(["logical_test", "value_if_true", "value_if_false"]);
  });
  it("toggles absolute/relative references with F4 at caret", () => {
    expect(toggleAbsoluteRef("A1")).toBe("$A$1");
    expect(toggleAbsoluteRef("$A$1")).toBe("$A1");
    expect(toggleAbsoluteRef("$A1")).toBe("A$1");
    expect(toggleAbsoluteRef("A$1")).toBe("A1");
    const r = toggleRefAtCaret("=SUM(A1:B2)", 6);
    expect(r).toEqual({ input: "=SUM($A$1:B2)", caret: 9 });
  });
  it("maps every pill status to required Chinese label and tone", () => {
    expect(pillText("notNeeded")).toBe("");
    expect(pillText("idle")).toBe("未重算");
    expect(pillText("running")).toBe("重算中…");
    expect(pillText("done", 0)).toBe("已重算");
    expect(pillText("done", 3)).toBe("有 3 个错误");
    expect(pillText("cancelled")).toBe("已取消重算");
    expect(pillText("timeout")).toBe("重算超时");
    expect(pillText("skippedLimit")).toBe("大表未自动重算");
    expect(pillText("stale")).toBe("重算中…");
    expect(pillTone("done", 0)).toBe("green");
    expect(pillTone("done", 2)).toBe("red");
    expect(pillTone("timeout")).toBe("amber");
    expect(mapRecalcError({ code: "BUDGET_EXCEEDED" })).toContain("公式过多");
    expect(mapRecalcError({ code: "NOT_FOUND" })).toContain("会话已失效");
    expect(mapRecalcError({ code: "PARSE_FAILED" })).toContain("无法重算此工作簿");
  });
});




