import { useEffect, useState } from "react";
import type { DocxSectionSetup } from "../services/contractM3";
import { getDocxEdit, useDocxEdit } from "../stores/docxEditStore";
import { docxApplyPageMargins, docxLoadPageSetup } from "../viewers/office/docxEditActions";
import { MARGIN_PRESETS, identifyDocxPaper, pageMarginPatch, sectionForParagraph, validateMargins, type MarginPreset, type MarginValues } from "../viewers/office/docxPageActions";

export default function DocxPageInspector() {
  const edit = useDocxEdit();
  const [sections, setSections] = useState<DocxSectionSetup[]>([]);
  const [preset, setPreset] = useState<MarginPreset>("normal");
  const [m, setM] = useState<MarginValues>({ top: 2.54, bottom: 2.54, left: 2.54, right: 2.54 });
  const [applyTo, setApplyTo] = useState<"section" | "document">("section");
  const sessionId = edit.session?.sessionId ?? "";
  useEffect(() => {
    if (!sessionId) return;
    let alive = true;
    void docxLoadPageSetup().then((list) => { if (alive && list?.length) { setSections(list); const s = list[0]; setM({ top: s.marginTopCm, bottom: s.marginBottomCm, left: s.marginLeftCm, right: s.marginRightCm }); } });
    return () => { alive = false; };
  }, [sessionId]);
  const current = sections.length ? sections[Math.min(sections.length - 1, sectionForParagraph(getDocxEdit().selectedIndex, edit.blocks.length, sections.length))] : null;
  const pickPreset = (p: MarginPreset) => { setPreset(p); if (p !== "custom") setM(MARGIN_PRESETS[p]); };
  const setField = (k: keyof MarginValues, raw: string) => { setPreset("custom"); setM((v) => ({ ...v, [k]: Number(raw) })); };
  const apply = async () => {
    if (!current) return;
    if (!validateMargins(m, current.pageWidthCm, current.pageHeightCm).ok) return;
    const ok = await docxApplyPageMargins(applyTo, current.index, m);
    if (ok) { const list = await docxLoadPageSetup(); if (list) setSections(list); }
  };
  const err = current ? validateMargins(m, current.pageWidthCm, current.pageHeightCm) : { ok: true as const };
  if (!edit.active) return null;
  return (
    <section className="m3-format-section m3-page-section" aria-label="页面">
      <h4>页面</h4>
      {!sections.length ? <div className="insp-note">会话已失效，页面设置为空</div> : null}
      {current ? (
        <>
          <div className="m3-page-paper">纸张：{identifyDocxPaper(current.pageWidthCm, current.pageHeightCm)} {current.pageWidthCm.toFixed(2)} × {current.pageHeightCm.toFixed(2)} cm · {current.orientation === "landscape" ? "横向" : "纵向"}</div>
          <label>预设<select value={preset} onChange={(e) => pickPreset(e.target.value as MarginPreset)}>
            <option value="normal">普通（2.54 cm）</option><option value="narrow">窄（1.27 cm）</option><option value="wide">宽（上下 2.54，左右 5.08 cm）</option><option value="custom">自定义</option>
          </select></label>
          <div className="m3-page-fields">
            <label>上 (cm)<input type="number" min={0} max={55.88} step={0.01} value={m.top} onChange={(e) => setField("top", e.target.value)} /></label>
            <label>下 (cm)<input type="number" min={0} max={55.88} step={0.01} value={m.bottom} onChange={(e) => setField("bottom", e.target.value)} /></label>
            <label>左 (cm)<input type="number" min={0} max={55.88} step={0.01} value={m.left} onChange={(e) => setField("left", e.target.value)} /></label>
            <label>右 (cm)<input type="number" min={0} max={55.88} step={0.01} value={m.right} onChange={(e) => setField("right", e.target.value)} /></label>
          </div>
          <label>应用范围<select value={applyTo} onChange={(e) => setApplyTo(e.target.value as "section" | "document")}>
            <option value="section">本节（第 {current.index + 1} 节）</option><option value="document">整篇文档</option>
          </select></label>
          {!err.ok ? <div className="m3-link-error" role="alert">{err.reason}</div> : null}
          <button type="button" className="m3-btn-primary" disabled={!edit.session?.editable || !err.ok} onClick={() => void apply()}>应用页边距</button>
        </>
      ) : null}
    </section>
  );
}
