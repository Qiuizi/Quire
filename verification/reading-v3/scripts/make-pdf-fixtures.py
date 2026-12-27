#!/usr/bin/env python3
"""离线生成 PDF 文本验证样本：中英混排、双栏、旋转页、扫描页。"""
from __future__ import annotations
import struct, subprocess, tempfile, zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "verification" / "reading-v3" / "samples"
OUT.mkdir(parents=True, exist_ok=True)
CHROME = Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe")
if not CHROME.exists():
    CHROME = Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")


def chrome_pdf(html: str, dest: Path) -> None:
    with tempfile.TemporaryDirectory() as td:
        hp = Path(td) / "doc.html"
        hp.write_text(html, encoding="utf-8")
        prof = Path(td) / "profile"
        cmd = [
            str(CHROME), "--headless=new", "--disable-gpu", "--no-sandbox", "--no-pdf-header-footer",
            f"--user-data-dir={prof}", f"--print-to-pdf={dest}", hp.as_uri(),
        ]
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=90)
        if not dest.exists():
            raise SystemExit(f"chrome print failed: {r.returncode} {r.stderr[-500:]}")


mixed_html = """<!doctype html><html><head><meta charset="utf-8"><style>
@page { size: A4; margin: 24mm; }
body { font-family: "Microsoft YaHei", "Segoe UI", sans-serif; font-size: 14pt; line-height: 1.9; color:#111; }
h1 { font-size: 20pt; }
p { margin: 10pt 0; }
</style></head><body>
<h1>Quire 文本层验证 · Mixed Text</h1>
<p>第一段：条件概率 Conditional Probability 与 Bayes 定理是概率论的基础。</p>
<p>Second paragraph: Select this English sentence and copy it together with 中文文字。</p>
<p>第三段：数字 2026、符号 A+B=C，以及标点“引用”、括号（示例）。</p>
<p>Fourth line: quire-pdf offline extraction / no network access.</p>
</body></html>"""
chrome_pdf(mixed_html, OUT / "mixed.pdf")

two_col_html = """<!doctype html><html><head><meta charset="utf-8"><style>
@page { size: A4; margin: 18mm; }
body { font-family: "Microsoft YaHei", "Segoe UI", sans-serif; font-size: 12pt; line-height: 1.7; color:#111; margin:0; }
.cols { column-count: 2; column-gap: 14mm; height: 248mm; column-fill: auto; }
p { margin: 0 0 8pt; }
</style></head><body><div class="cols">
<p>左栏第一行：ALPHA-01 起始。</p><p>左栏第二行：ALPHA-02 继续。</p><p>左栏第三行：ALPHA-03 双栏顺序。</p>
<p>Left column line four: ALPHA-04 keeps reading order.</p><p>左栏第五行：ALPHA-05 结束左栏。</p>
<p>左栏第六行：ALPHA-06 填充。</p><p>左栏第七行：ALPHA-07 填充。</p><p>左栏第八行：ALPHA-08 填充。</p>
<p>左栏第九行：ALPHA-09 填充。</p><p>左栏第十行：ALPHA-10 填充。</p><p>左栏第十一行：ALPHA-11 填充。</p>
<p>左栏第十二行：ALPHA-12 填充。</p><p>左栏第十三行：ALPHA-13 填充。</p><p>左栏第十四行：ALPHA-14 填充。</p>
<p>左栏第十五行：ALPHA-15 填充。</p><p>左栏第十六行：ALPHA-16 填充。</p><p>左栏第十七行：ALPHA-17 填充。</p>
<p>左栏第十八行：ALPHA-18 填充。</p><p>左栏第十九行：ALPHA-19 填充。</p><p>左栏第二十行：ALPHA-20 结束。</p>
<p>右栏第一行：BETA-01 起始。</p><p>右栏第二行：BETA-02 继续。</p><p>右栏第三行：BETA-03 双栏顺序。</p>
<p>Right column line four: BETA-04 keeps reading order.</p><p>右栏第五行：BETA-05 结束。</p>
</div></body></html>"""
chrome_pdf(two_col_html, OUT / "two-column.pdf")


def make_pdf_unrotated(path: Path, rotate: int | None = None) -> None:
    """最小纯文本 PDF（Helvetica），可选 /Rotate 90。"""
    content = b"BT /F1 20 Tf 72 760 Td (Rotated page text: ROTATED-90 Quire) Tj ET\nBT /F1 14 Tf 72 730 Td (Second line after rotation: coordinate check.) Tj ET\n"
    objs: list[bytes] = []
    objs.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    objs.append(b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
    rot = f" /Rotate {rotate}" if rotate is not None else ""
    objs.append(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R{rot} >>".encode())
    objs.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    stream = b"<< /Length " + str(len(content)).encode() + b" >>\nstream\n" + content + b"endstream"
    objs.append(stream)
    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for i, o in enumerate(objs, start=1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + o + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objs)+1}\n".encode() + b"0000000000 65535 f \n"
    for off in offsets[1:]:
        out += f"{off:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objs)+1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    path.write_bytes(out)


make_pdf_unrotated(OUT / "rotated.pdf", rotate=90)


def make_scanned_pdf(path: Path) -> None:
    """嵌入一张纯色/图形 JPEG、不含任何文本算子的扫描页。"""
    # 用系统 PowerShell/System.Drawing 生成 300x120 JPEG（仅离线合成）
    jpg = path.with_suffix(".jpg")
    ps = f"""
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap 420, 180
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::FromArgb(245,240,228))
$pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(60,80,110), 4)
$g.DrawRectangle($pen, 24, 24, 372, 132)
$font = New-Object System.Drawing.Font('Microsoft YaHei', 18)
$g.DrawString('扫描页示意（无文本层）', $font, [System.Drawing.Brushes]::Black, 70, 72)
$g.Dispose(); $bmp.Save('{jpg}', [System.Drawing.Imaging.ImageFormat]::Jpeg); $bmp.Dispose()
"""
    subprocess.run(["pwsh", "-NoProfile", "-Command", ps], check=True, timeout=60)
    jpeg = jpg.read_bytes()
    content = b"q 420 0 0 180 96 300 cm /Im1 Do Q\n"
    objs: list[bytes] = []
    objs.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    objs.append(b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
    objs.append(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>")
    objs.append(f"<< /Type /XObject /Subtype /Image /Width 420 /Height 180 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {len(jpeg)} >>\nstream\n".encode() + jpeg + b"\nendstream")
    objs.append(b"<< /Length " + str(len(content)).encode() + b" >>\nstream\n" + content + b"endstream")
    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for i, o in enumerate(objs, start=1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + o + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objs)+1}\n".encode() + b"0000000000 65535 f \n"
    for off in offsets[1:]:
        out += f"{off:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objs)+1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    path.write_bytes(out)
    jpg.unlink(missing_ok=True)


make_scanned_pdf(OUT / "scanned.pdf")
print("generated PDF fixtures:", ", ".join(p.name for p in sorted(OUT.glob("*.pdf")) if p.name in {"mixed.pdf", "two-column.pdf", "rotated.pdf", "scanned.pdf"}))