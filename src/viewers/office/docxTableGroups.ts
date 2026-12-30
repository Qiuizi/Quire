import type { DocxBlock } from "../../services/contractM3";

export interface DocxTableRow {
  row: number;
  cells: Array<DocxBlock | null>;
}

export interface DocxTableGroup {
  tableIndex: number;
  rows: DocxTableRow[];
  colCount: number;
  /** Original blocks in document order (for keying/paragraph indexes). */
  blocks: DocxBlock[];
}

/**
 * Group consecutive `kind === "tableCell"` blocks by tableIndex into a real
 * row/column grid so edit mode renders tables as tables instead of stacked text.
 */
export function groupDocxTableCells(blocks: DocxBlock[]): Array<{ kind: "block"; block: DocxBlock } | { kind: "table"; table: DocxTableGroup }> {
  const out: Array<{ kind: "block"; block: DocxBlock } | { kind: "table"; table: DocxTableGroup }> = [];
  let i = 0;
  while (i < blocks.length) {
    const b = blocks[i];
    if (b.kind !== "tableCell" || !b.table) {
      out.push({ kind: "block", block: b });
      i += 1;
      continue;
    }
    const tableIndex = b.table.tableIndex;
    const members: DocxBlock[] = [];
    while (i < blocks.length) {
      const cur = blocks[i];
      if (cur.kind !== "tableCell" || !cur.table || cur.table.tableIndex !== tableIndex) break;
      members.push(cur);
      i += 1;
    }
    let rowCount = 0;
    let colCount = 0;
    for (const m of members) {
      rowCount = Math.max(rowCount, m.table!.row + 1);
      colCount = Math.max(colCount, m.table!.col + 1);
    }
    const rows: DocxTableRow[] = Array.from({ length: rowCount }, (_, row) => ({
      row,
      cells: Array.from({ length: colCount }, () => null),
    }));
    for (const m of members) {
      const { row, col } = m.table!;
      if (row >= 0 && row < rowCount && col >= 0 && col < colCount) rows[row].cells[col] = m;
    }
    out.push({ kind: "table", table: { tableIndex, rows, colCount, blocks: members } });
  }
  return out;
}
