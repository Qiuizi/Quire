#!/usr/bin/env python3
"""由正常样本派生局部损坏样本：保留 ZIP 包合法，仅破坏一个部件，用于验证 partFailures 提示。"""
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "verification" / "reading-v3" / "samples"

def derive(src: Path, dest: Path, part: str):
    zin = zipfile.ZipFile(src, "r")
    with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as zout:
        for info in zin.infolist():
            data = b"<<<<not-valid-xml" if info.filename == part else zin.read(info.filename)
            zout.writestr(info.filename.replace("\\", "/"), data)

derive(OUT / "pages.docx", OUT / "damaged.docx", "word/document.xml")
derive(OUT / "slides.pptx", OUT / "damaged.pptx", "ppt/slides/slide3.xml")
derive(OUT / "budget.xlsx", OUT / "damaged.xlsx", "xl/worksheets/sheet2.xml")
print("generated partial fixtures")
