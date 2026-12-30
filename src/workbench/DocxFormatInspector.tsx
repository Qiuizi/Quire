import type { DocxPatch } from "../services/contractM3";
import DocxPageInspector from "./DocxPageInspector";

/** M3-C Slot 5 "格式" tab: property-level typography and paragraph metrics only. */
export interface DocxFormatValues {
  fontFamily: string;
  fontSizePt: number;
  color: string;
  lineSpacing: number;
  spaceBeforePt: number;
  spaceAfterPt: number;
  firstLineIndentPt: number;
  leftIndentPt: number;
  rightIndentPt: number;
}

export const DOCX_FORMAT_FIELD_LABELS = ["字体", "字号", "颜色", "行距", "段前距", "段后距", "首行缩进", "左缩进", "右缩进"] as const;

export const DEFAULT_DOCX_FORMAT: DocxFormatValues = {
  fontFamily: "Microsoft YaHei", fontSizePt: 11, color: "#222222",
  lineSpacing: 1.5, spaceBeforePt: 0, spaceAfterPt: 6,
  firstLineIndentPt: 0, leftIndentPt: 0, rightIndentPt: 0,
};

export function buildDocxFormatPatches(paragraphIndex: number, baseTextHash: string, v: DocxFormatValues, charStart = 0, charEnd = 0): DocxPatch[] {
  return [
    {
      type: "setParagraphFormat", paragraphIndex, baseTextHash,
      lineSpacing: v.lineSpacing, spaceBeforePt: v.spaceBeforePt, spaceAfterPt: v.spaceAfterPt,
      firstLineIndentPt: v.firstLineIndentPt, leftIndentPt: v.leftIndentPt, rightIndentPt: v.rightIndentPt,
    },
    {
      type: "setRunFormat", paragraphIndex, baseTextHash, charStart, charEnd,
      fontFamily: v.fontFamily, fontSizePt: v.fontSizePt, color: v.color,
    },
  ];
}

export default function DocxFormatInspector({
  value = DEFAULT_DOCX_FORMAT, onChange,
}: {
  value?: DocxFormatValues;
  onChange?: (next: DocxFormatValues) => void;
}) {
  const set = (patch: Partial<DocxFormatValues>) => onChange?.({ ...value, ...patch });
  return (
    <div className="insp-body m3-docx-format">
      <section className="m3-format-section">
        <h4>文字</h4>
        <label>字体<select value={value.fontFamily} onChange={(e) => set({ fontFamily: e.target.value })}>
          <option>Microsoft YaHei</option><option>SimSun</option><option>SimHei</option><option>KaiTi</option><option>Georgia</option>
        </select></label>
        <label>字号<input type="number" min={6} max={72} value={value.fontSizePt} onChange={(e) => set({ fontSizePt: Number(e.target.value) || 11 })} /></label>
        <label>颜色<input type="color" value={value.color} onChange={(e) => set({ color: e.target.value })} /></label>
      </section>
      <section className="m3-format-section">
        <h4>段落</h4>
        <label>行距<input type="number" step={0.1} min={0.8} max={3} value={value.lineSpacing} onChange={(e) => set({ lineSpacing: Number(e.target.value) || 1.5 })} /></label>
        <label>段前距<input type="number" min={0} max={72} value={value.spaceBeforePt} onChange={(e) => set({ spaceBeforePt: Number(e.target.value) || 0 })} /></label>
        <label>段后距<input type="number" min={0} max={72} value={value.spaceAfterPt} onChange={(e) => set({ spaceAfterPt: Number(e.target.value) || 0 })} /></label>
        <label>首行缩进<input type="number" min={0} max={144} value={value.firstLineIndentPt} onChange={(e) => set({ firstLineIndentPt: Number(e.target.value) || 0 })} /></label>
        <label>左缩进<input type="number" min={0} max={144} value={value.leftIndentPt} onChange={(e) => set({ leftIndentPt: Number(e.target.value) || 0 })} /></label>
        <label>右缩进<input type="number" min={0} max={144} value={value.rightIndentPt} onChange={(e) => set({ rightIndentPt: Number(e.target.value) || 0 })} /></label>
      </section>
      <DocxPageInspector />
    </div>
  );
}
