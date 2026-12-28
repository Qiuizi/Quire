//! 统一大纲 / 幻灯片 / 工作表信息（与 IPC 契约 `DocumentOutline` 1:1，camelCase）。

use serde::{Deserialize, Serialize};

/// 大纲节点；`locator` 为对应格式的结构化锚点 JSON。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutlineItem {
    pub level: u8,
    pub title: String,
    pub locator: serde_json::Value,
    #[serde(default)]
    pub children: Vec<OutlineItem>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlideItem {
    /// 1 基。
    pub index: u32,
    pub title: String,
    pub notes_preview: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrozenPane {
    pub rows: u32,
    pub columns: u32,
}

/// 与前端 SheetInfo 一致，另加 hidden。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetInfo {
    /// 0 基。
    pub index: u32,
    pub name: String,
    pub row_count: u32,
    pub column_count: u32,
    pub frozen: FrozenPane,
    pub hidden: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentOutline {
    pub kind: String,
    pub items: Vec<OutlineItem>,
    pub slides: Option<Vec<SlideItem>>,
    pub sheets: Option<Vec<SheetInfo>>,
    pub truncated: bool,
}

/// 进入全文索引的 Office 文本单元（与 quire-store `TextUnit` 同构）。
#[derive(Debug, Clone, PartialEq)]
pub struct OfficeTextUnit {
    pub unit_kind: String,
    pub unit_index: u32,
    pub locator: serde_json::Value,
    pub body: String,
}

/// 把扁平标题列表（按文档顺序）组织成 H1–H6 树。
pub fn build_outline_tree(flat: Vec<(u8, OutlineItem)>) -> Vec<OutlineItem> {
    let mut roots: Vec<OutlineItem> = Vec::new();
    let mut stack: Vec<(u8, OutlineItem)> = Vec::new();
    for (level, item) in flat {
        while let Some((top_level, _)) = stack.last() {
            if *top_level >= level {
                let (_, finished) = stack.pop().unwrap();
                match stack.last_mut() {
                    Some((_, parent)) => parent.children.push(finished),
                    None => roots.push(finished),
                }
            } else {
                break;
            }
        }
        stack.push((level, item));
    }
    while let Some((_, finished)) = stack.pop() {
        match stack.last_mut() {
            Some((_, parent)) => parent.children.push(finished),
            None => roots.push(finished),
        }
    }
    roots
}

pub fn docx_anchor_json(part: &str, paragraph_index: u32, char_start: u32, char_end: u32) -> serde_json::Value {
    serde_json::json!({
        "kind": "docx",
        "part": part,
        "paragraphIndex": paragraph_index,
        "charStart": char_start,
        "charEnd": char_end,
    })
}

pub fn pptx_anchor_json(
    slide_index: u32,
    shape_id: Option<u32>,
    paragraph_index: Option<u32>,
    char_start: u32,
    char_end: u32,
) -> serde_json::Value {
    let mut map = serde_json::Map::new();
    map.insert("kind".into(), serde_json::json!("pptx"));
    map.insert("slideIndex".into(), serde_json::json!(slide_index));
    if let Some(id) = shape_id {
        map.insert("shapeId".into(), serde_json::json!(id));
    }
    if let Some(idx) = paragraph_index {
        map.insert("paragraphIndex".into(), serde_json::json!(idx));
    }
    map.insert("charStart".into(), serde_json::json!(char_start));
    map.insert("charEnd".into(), serde_json::json!(char_end));
    serde_json::Value::Object(map)
}

pub fn xlsx_anchor_json(sheet_name: &str, sheet_index: u32, range: &str) -> serde_json::Value {
    serde_json::json!({
        "kind": "xlsx",
        "sheetName": sheet_name,
        "sheetIndex": sheet_index,
        "range": range,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn heading(level: u8, title: &str) -> (u8, OutlineItem) {
        (
            level,
            OutlineItem {
                level,
                title: title.into(),
                locator: serde_json::Value::Null,
                children: vec![],
            },
        )
    }

    #[test]
    fn builds_nested_tree_in_order() {
        let flat = vec![
            heading(1, "第一章"),
            heading(2, "1.1"),
            heading(3, "1.1.1"),
            heading(2, "1.2"),
            heading(1, "第二章"),
            heading(4, "2.1.1.1"),
            heading(5, "H5 仍返回"),
        ];
        let roots = build_outline_tree(flat);
        assert_eq!(roots.len(), 2);
        assert_eq!(roots[0].title, "第一章");
        assert_eq!(roots[0].children.len(), 2);
        assert_eq!(roots[0].children[0].children[0].title, "1.1.1");
        assert_eq!(roots[0].children[1].title, "1.2");
        assert_eq!(roots[1].children[0].title, "2.1.1.1");
        assert_eq!(roots[1].children[0].children[0].level, 5);
    }
}