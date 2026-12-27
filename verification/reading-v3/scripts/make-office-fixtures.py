#!/usr/bin/env python3
"""生成 Quire Office 续读/书签真机验证样本（离线、纯合成，不修改用户资料）。"""
from __future__ import annotations
import html, os, re, shutil, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "verification" / "reading-v3" / "samples"
OUT.mkdir(parents=True, exist_ok=True)
CLUB = ROOT / "verification" / "daynight-v1" / "samples"


def html_escape(s: str) -> str:
    return html.escape(s, quote=False)


def write_zip(path: Path, entries: dict[str, bytes]) -> None:
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in entries.items():
            z.writestr(name, data)


def read_zip(path: Path) -> dict[str, bytes]:
    with zipfile.ZipFile(path, "r") as z:
        return {n: z.read(n) for n in z.namelist()}


# ---------------- XLSX ----------------
def make_xlsx(path: Path, sheets: list[tuple[str, list[tuple[int, int, str]], tuple[int, int]]], active_tab: int = 0) -> None:
    """sheets: [(name, [(row, col0, value), ...], (active_row0, active_col0)), ...]"""
    entries = read_zip(CLUB / "club.xlsx")
    # 只保留基础公共部件
    keep_prefixes = ("docProps/", "xl/theme/", "xl/styles.xml", "_rels/.rels", "[Content_Types].xml", "xl/workbook.xml", "xl/_rels/workbook.xml.rels")
    base = {k: v for k, v in entries.items() if k.startswith(keep_prefixes) and not k.startswith("xl/worksheets/")}

    def col_name(c0: int) -> str:
        s = ""
        n = c0 + 1
        while n:
            n, r = divmod(n - 1, 26)
            s = chr(65 + r) + s
        return s

    def cell_addr(r0: int, c0: int) -> str:
        return f"{col_name(c0)}{r0 + 1}"

    wb_sheets = []
    rels = [
        '<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml" Id="rIdStyles"/>',
        '<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml" Id="rIdTheme"/>',
    ]
    overrides = []
    for i, (name, cells, active) in enumerate(sheets, start=1):
        rid = f"rId{i}"
        wb_sheets.append(
            f'<sheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" name="{html_escape(name)}" sheetId="{i}" state="visible" r:id="{rid}"/>'
        )
        rels.append(
            f'<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet{i}.xml" Id="{rid}"/>'
        )
        overrides.append(
            f'<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        )
        rows: dict[int, list[tuple[int, str]]] = {}
        for r0, c0, val in cells:
            rows.setdefault(r0, []).append((c0, val))
        max_r = max((r for r, _, _ in cells), default=0)
        max_c = max((c for _, c, _ in cells), default=0)
        row_xml = []
        for r0 in sorted(rows):
            cs = []
            for c0, val in sorted(rows[r0]):
                addr = cell_addr(r0, c0)
                if re.fullmatch(r"-?\d+(\.\d+)?", val):
                    cs.append(f'<c r="{addr}" t="n"><v>{val}</v></c>')
                else:
                    cs.append(f'<c r="{addr}" t="inlineStr"><is><t>{html_escape(val)}</t></is></c>')
            row_xml.append(f'<row r="{r0 + 1}">{"".join(cs)}</row>')
        active_addr = cell_addr(active[0], active[1])
        sheet_xml = (
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            '<sheetPr><outlinePr summaryBelow="1" summaryRight="1"/><pageSetUpPr/></sheetPr>'
            f'<dimension ref="A1:{cell_addr(max_r, max_c)}"/>'
            '<sheetViews><sheetView workbookViewId="0"'
            + (' tabSelected="1"' if i - 1 == active_tab else "")
            + f'><selection activeCell="{active_addr}" sqref="{active_addr}"/></sheetView></sheetViews>'
            '<sheetFormatPr baseColWidth="8" defaultRowHeight="15"/>'
            f'<sheetData>{"".join(row_xml)}</sheetData>'
            '<pageMargins left="0.75" right="0.75" top="1" bottom="1" header="0.5" footer="0.5"/>'
            "</worksheet>"
        )
        base[f"xl/worksheets/sheet{i}.xml"] = sheet_xml.encode("utf-8")

    base["xl/workbook.xml"] = (
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><workbookPr/><workbookProtection/>'
        f'<bookViews><workbookView visibility="visible" minimized="0" showHorizontalScroll="1" showVerticalScroll="1" showSheetTabs="1" tabRatio="600" firstSheet="0" activeTab="{active_tab}" autoFilterDateGrouping="1"/></bookViews>'
        f'<sheets>{"".join(wb_sheets)}</sheets><definedNames/><calcPr calcId="124519" fullCalcOnLoad="1"/></workbook>'
    ).encode("utf-8")
    base["xl/_rels/workbook.xml.rels"] = (
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + "".join(rels) + "</Relationships>"
    ).encode("utf-8")
    ct = base["[Content_Types].xml"].decode("utf-8")
    # 去掉旧的 sheet overrides 后追加新的
    ct = re.sub(r'<Override PartName="/xl/worksheets/sheet\d+\.xml"[^>]*/>', "", ct)
    ct = ct.replace("</Types>", "".join(overrides) + "</Types>")
    base["[Content_Types].xml"] = ct.encode("utf-8")
    write_zip(path, base)


def budget_sheets(order=("目录", "预算", "备注"), include_budget=True, budget_label="B42差旅预算-4200"):
    data = {
        "目录": ("目录", [(0, 0, "章节"), (1, 0, "一、预算"), (2, 0, "二、备注")], (0, 0)),
        "预算": (
            "预算",
            [(0, 0, "项目"), (0, 1, "金额")]
            + [(r, 0, f"项目{r}") for r in range(1, 50)]
            + [(r, 1, str(r * 100)) for r in range(1, 50)]
            + [(41, 1, budget_label)],
            (41, 1),
        ),
        "备注": ("备注", [(0, 0, "说明"), (1, 0, "预算表 B42 为目标单元格")], (0, 0)),
    }
    out = []
    for name in order:
        if name == "预算" and not include_budget:
            continue
        out.append(data[name])
    return out


make_xlsx(OUT / "budget.xlsx", budget_sheets(), active_tab=1)
make_xlsx(OUT / "budget-reordered.xlsx", budget_sheets(order=("备注", "预算", "目录")), active_tab=1)
make_xlsx(OUT / "budget-deleted.xlsx", budget_sheets(order=("目录", "备注"), include_budget=False), active_tab=0)
make_xlsx(OUT / "budget-alt.xlsx", budget_sheets(budget_label="B42差旅预算-改版9999"), active_tab=1)


# ---------------- PPTX ----------------
def make_pptx(path: Path, count: int, hidden: set[int] | None = None, title_prefix: str = "课件第") -> None:
    hidden = hidden or set()
    entries = read_zip(CLUB / "club.pptx")
    base = {k: v for k, v in entries.items() if not re.match(r"ppt/slides/(_rels/)?slide\d+\.xml(\.rels)?$", k)}
    pres = base["ppt/presentation.xml"].decode("utf-8")
    pres_rels = base["ppt/_rels/presentation.xml.rels"].decode("utf-8")
    ct = base["[Content_Types].xml"].decode("utf-8")

    # 从现有 presentation.xml 找到 sldIdLst 并替换
    sld_ids = "".join(f'<p:sldId id="{255 + i}" r:id="rIdS{i}"/>' for i in range(1, count + 1))
    pres = re.sub(r"<p:sldIdLst>.*?</p:sldIdLst>", f"<p:sldIdLst>{sld_ids}</p:sldIdLst>", pres, flags=re.S)
    base["ppt/presentation.xml"] = pres.encode("utf-8")

    # 删除旧 slide rels，再追加新关系
    pres_rels = re.sub(r'<Relationship[^>]*Type="[^"]*/slide"[^>]*/>', "", pres_rels)
    rel_xml = "".join(
        f'<Relationship Id="rIdS{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide{i}.xml"/>'
        for i in range(1, count + 1)
    )
    base["ppt/_rels/presentation.xml.rels"] = pres_rels.replace("</Relationships>", rel_xml + "</Relationships>").encode("utf-8")

    ct = re.sub(r'<Override PartName="/ppt/slides/slide\d+\.xml"[^>]*/>', "", ct)
    rel1 = entries["ppt/slides/_rels/slide1.xml.rels"]
    for i in range(1, count + 1):
        hidden_attr = ' show="0"' if (i - 1) in hidden else ""
        title = f"第 {i} 张幻灯片 · {title_prefix}"
        sub = f"Slide {i} | Quire 导航验证"
        slide = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            f'<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"{hidden_attr}>'
            '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>'
            '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>'
            + html_escape(title)
            + "</a:t></a:r></a:p></p:txBody></p:sp>"
            '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Subtitle 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="subTitle" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>'
            + html_escape(sub)
            + "</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>"
        )
        base[f"ppt/slides/slide{i}.xml"] = slide.encode("utf-8")
        base[f"ppt/slides/_rels/slide{i}.xml.rels"] = rel1
        ct = ct.replace(
            "</Types>",
            f'<Override PartName="/ppt/slides/slide{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>',
        )
    base["[Content_Types].xml"] = ct.encode("utf-8")
    write_zip(path, base)


make_pptx(OUT / "slides.pptx", 22)
make_pptx(OUT / "slides-hidden.pptx", 22, hidden={7})  # 第 8 张为隐藏幻灯片


# ---------------- DOCX ----------------
try:
    from docx import Document
    from docx.enum.text import WD_BREAK
    from docx.shared import Pt
except Exception as exc:  # pragma: no cover
    raise SystemExit(f"python-docx required for docx samples: {exc}")


def make_docx(path: Path, pages: int, prefix: str = "排版页", extra: str = "") -> None:
    doc = Document()
    style = doc.styles["Normal"]
    style.font.name = "Microsoft YaHei"
    style.font.size = Pt(14)
    for i in range(1, pages + 1):
        p = doc.add_paragraph()
        r = p.add_run(f"{prefix} {i}｜第 {i} 页正文")
        r.bold = True
        r.font.size = Pt(24)
        doc.add_paragraph(f"这是用于验证 DOCX 当前排版页定位的合成内容。页码标记：PAGE-{i:02d}。{extra}")
        for j in range(1, 7):
            doc.add_paragraph(f"第 {i} 页 · 段落 {j}：本地、离线、只读。")
        if i != pages:
            doc.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
    doc.save(path)


make_docx(OUT / "pages.docx", 25)
make_docx(OUT / "pages-alt.docx", 25, prefix="改版页", extra="内容已替换")

print("generated:", ", ".join(sorted(p.name for p in OUT.iterdir())))