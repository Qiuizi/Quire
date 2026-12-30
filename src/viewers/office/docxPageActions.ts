import type { DocxPatch } from "../../services/contractM3";
export type MarginPreset = "normal" | "narrow" | "wide" | "custom";
export interface MarginValues { top: number; bottom: number; left: number; right: number; }
export const MARGIN_PRESETS: Record<Exclude<MarginPreset, "custom">, MarginValues> = {
  normal: { top: 2.54, bottom: 2.54, left: 2.54, right: 2.54 },
  narrow: { top: 1.27, bottom: 1.27, left: 1.27, right: 1.27 },
  wide: { top: 2.54, bottom: 2.54, left: 5.08, right: 5.08 },
};
export const MARGIN_MIN_CM = 0;
export const MARGIN_MAX_CM = 55.88;
export function round2(n: number): number { return Math.round(n * 100) / 100; }
export function validateMargins(v: MarginValues, pageWidth: number, pageHeight: number): { ok: true } | { ok: false; reason: string } {
  for (const x of [v.top, v.bottom, v.left, v.right]) {
    if (!Number.isFinite(x) || x < MARGIN_MIN_CM || x > MARGIN_MAX_CM) return { ok: false, reason: "页边距过大，左右之和需小于页宽，上下之和需小于页高" };
  }
  if (v.left + v.right >= pageWidth || v.top + v.bottom >= pageHeight) return { ok: false, reason: "页边距过大，左右之和需小于页宽，上下之和需小于页高" };
  return { ok: true };
}
export function pageMarginPatch(applyTo: "section" | "document", sectionIndex: number, v: MarginValues): DocxPatch {
  return { type: "setSectionPageMargins", applyTo, ...(applyTo === "section" ? { sectionIndex } : {}), marginTopCm: round2(v.top), marginBottomCm: round2(v.bottom), marginLeftCm: round2(v.left), marginRightCm: round2(v.right) };
}
export function sectionForParagraph(paragraphIndex: number, blockCount: number, sectionCount: number): number {
  if (sectionCount <= 1) return 0;
  if (blockCount <= 0) return 0;
  return Math.max(0, Math.min(sectionCount - 1, Math.floor((paragraphIndex / blockCount) * sectionCount)));
}

const PAPER_SIZES: Array<{ name: string; w: number; h: number }> = [
  { name: "A4", w: 21.0, h: 29.7 },
  { name: "Letter", w: 21.59, h: 27.94 },
  { name: "Legal", w: 21.59, h: 35.56 },
  { name: "A3", w: 29.7, h: 42.0 },
  { name: "A5", w: 14.8, h: 21.0 },
  { name: "B5", w: 17.6, h: 25.0 },
];

/** Identify the paper name from the actual DOCX section pgSz dimensions (cm), tolerant of twip rounding. */
export function identifyDocxPaper(widthCm: number, heightCm: number): string {
  if (!Number.isFinite(widthCm) || !Number.isFinite(heightCm) || widthCm <= 0 || heightCm <= 0) return "自定义";
  const short = Math.min(widthCm, heightCm);
  const long = Math.max(widthCm, heightCm);
  let best: { name: string; diff: number } | null = null;
  for (const p of PAPER_SIZES) {
    const diff = Math.abs(short - p.w) + Math.abs(long - p.h);
    if (Math.abs(short - p.w) <= 0.12 && Math.abs(long - p.h) <= 0.12 && (!best || diff < best.diff)) {
      best = { name: p.name, diff };
    }
  }
  return best?.name ?? "自定义";
}
