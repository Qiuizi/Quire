use std::io::{Cursor, Read, Write};

use quire_office_meta::xlsx::{xlsx_view_info, XlsxViewInfo};
use quire_office_meta::OfficeLimits;

fn base_book() -> Vec<u8> {
    let mut book = umya_spreadsheet::new_file();
    let sheet = book.get_sheet_mut(&0).unwrap();
    sheet.cell_mut("A1").set_value("x");
    let mut buf = Cursor::new(Vec::new());
    umya_spreadsheet::writer::xlsx::write_writer(&book, &mut buf).unwrap();
    buf.into_inner()
}

fn rewrite_entries(base: &[u8], f: impl Fn(&str, Vec<u8>) -> Vec<u8>) -> Vec<u8> {
    let mut archive = zip::ZipArchive::new(Cursor::new(base.to_vec())).unwrap();
    let mut out = Cursor::new(Vec::new());
    {
        let mut writer = zip::ZipWriter::new(&mut out);
        let options: zip::write::SimpleFileOptions = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).unwrap();
            let name = entry.name().to_string();
            let mut data = Vec::new();
            entry.read_to_end(&mut data).unwrap();
            let data = f(&name, data);
            writer.start_file(name, options).unwrap();
            writer.write_all(&data).unwrap();
        }
        writer.finish().unwrap();
    }
    out.into_inner()
}

#[test]
fn v040_b9_xlsx_view_info_frozen_autofilter_and_errors() {
    let base = base_book();
    let plain: XlsxViewInfo = xlsx_view_info(&base, 0, &OfficeLimits::default()).unwrap();
    assert_eq!(plain.sheet_index, 0);
    assert_eq!(plain.frozen.rows, 0);
    assert_eq!(plain.frozen.columns, 0);
    assert!(!plain.auto_filter);
    assert!(plain.auto_filter_ref.is_none());
    assert_eq!(plain.print_title_rows, 0);

    let enriched = rewrite_entries(&base, |name, data| {
        if name != "xl/worksheets/sheet1.xml" {
            return data;
        }
        let mut xml = String::from_utf8(data).unwrap();
        if let Some(pos) = xml.find("<sheetView") {
            if let Some(end) = xml[pos..].find('>') {
                let end = pos + end + 1;
                if xml[pos..end].ends_with("/>") {
                    let head = xml[..end - 2].to_string();
                    xml = format!(
                        "{}{}><pane xSplit=\"1\" ySplit=\"2\" topLeftCell=\"B3\" activePane=\"bottomRight\" state=\"frozen\"/></sheetView>{}",
                        head,
                        xml[pos + (xml[pos..].find("<sheetView").unwrap())..pos + (xml[pos..].find("<sheetView").unwrap())].split_once(' ').unwrap().0,
                        &xml[end..]
                    );
                } else {
                    xml.insert_str(end, "<pane xSplit=\"1\" ySplit=\"2\" topLeftCell=\"B3\" activePane=\"bottomRight\" state=\"frozen\"/>");
                }
            }
        }
        if let Some(pos) = xml.find("</worksheet>") {
            xml.insert_str(pos, "<autoFilter ref=\"A1:C5\"/>");
        }
        xml.into_bytes()
    });
    let info = xlsx_view_info(&enriched, 0, &OfficeLimits::default()).unwrap();
    assert_eq!(info.frozen.rows, 2);
    assert_eq!(info.frozen.columns, 1);
    assert!(info.auto_filter);
    assert_eq!(info.auto_filter_ref.as_deref(), Some("A1:C5"));
    assert_eq!(info.print_title_rows, 0);

    // Only an explicit Print_Titles defined name repeats header rows on continuation pages.
    let titled = rewrite_entries(&base, |name, data| {
        if name != "xl/workbook.xml" {
            return data;
        }
        let mut xml = String::from_utf8(data).unwrap();
        if let Some(pos) = xml.find("</workbook>") {
            xml.insert_str(pos, "<definedNames><definedName name=\"_xlnm.Print_Titles\" localSheetId=\"0\">Sheet1!$1:$2</definedName></definedNames>");
        }
        xml.into_bytes()
    });
    let titled_info = xlsx_view_info(&titled, 0, &OfficeLimits::default()).unwrap();
    assert_eq!(titled_info.print_title_rows, 2);
    let other_sheet = xlsx_view_info(&titled, 1, &OfficeLimits::default());
    assert!(other_sheet.is_err() || other_sheet.unwrap().print_title_rows == 0);

    let err = xlsx_view_info(&base, 9, &OfficeLimits::default()).unwrap_err();
    assert!(matches!(err, quire_core::AppError::InvalidArgument { .. }));
    assert!(xlsx_view_info(b"not a zip", 0, &OfficeLimits::default()).is_err());
}