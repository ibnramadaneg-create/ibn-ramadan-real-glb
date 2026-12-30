use crate::security::{
    contains_blocked_pattern, is_safe_https_url, resolve_allowed_path, DevicePermissions,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use enigo::{Button, Coordinate, Direction, Enigo, Key, Keyboard, Mouse, Settings};
use image::ImageEncoder;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use sysinfo::System;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolReceipt {
    pub command_id: String,
    pub tool: String,
    pub status: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

impl ToolReceipt {
    pub fn ok(command_id: &str, tool: &str, message: impl Into<String>, data: Option<Value>) -> Self {
        Self {
            command_id: command_id.to_string(),
            tool: tool.to_string(),
            status: "ok".to_string(),
            message: message.into(),
            data,
        }
    }

    pub fn denied(command_id: &str, tool: &str, message: impl Into<String>) -> Self {
        Self {
            command_id: command_id.to_string(),
            tool: tool.to_string(),
            status: "denied".to_string(),
            message: message.into(),
            data: None,
        }
    }

    pub fn error(command_id: &str, tool: &str, message: impl Into<String>) -> Self {
        Self {
            command_id: command_id.to_string(),
            tool: tool.to_string(),
            status: "error".to_string(),
            message: message.into(),
            data: None,
        }
    }
}

/// Checks local device permission enforcement (defense-in-depth independent of server).
pub fn is_tool_permitted(tool: &str, perms: &DevicePermissions) -> bool {
    match tool {
        "app.open" | "app.close" => perms.apps,
        "web.open" | "web.search" => perms.web,
        "fs.search" | "fs.read" => perms.files_read,
        "fs.create" => perms.files_write,
        "fs.move" | "fs.delete" => perms.files_delete,
        "office.word_write" | "office.excel_write" => perms.office,
        "screen.capture" => perms.screen_capture,
        "input.mouse" | "input.keyboard" => perms.mouse_keyboard,
        "comms.send" => perms.comms,
        _ => false,
    }
}

pub fn execute_tool(
    command_id: &str,
    tool: &str,
    args: &Value,
    allowed_folders: &[String],
) -> ToolReceipt {
    // Defense-in-depth blocked pattern check on serialized arguments
    let args_text = serde_json::to_string(args).unwrap_or_default();
    if contains_blocked_pattern(&args_text) {
        return ToolReceipt::denied(
            command_id,
            tool,
            "تم حظر الأمر أمنياً على الجهاز لاحتوائه على مسار أو أداة نظام محظورة.",
        );
    }

    match tool {
        "app.open" => handle_app_open(command_id, args),
        "app.close" => handle_app_close(command_id, args),
        "web.open" => handle_web_open(command_id, args),
        "web.search" => handle_web_search(command_id, args),
        "fs.search" => handle_fs_search(command_id, args, allowed_folders),
        "fs.read" => handle_fs_read(command_id, args, allowed_folders),
        "fs.create" => handle_fs_create(command_id, args, allowed_folders),
        "fs.move" => handle_fs_move(command_id, args, allowed_folders),
        "fs.delete" => handle_fs_delete(command_id, args, allowed_folders),
        "office.word_write" => handle_office_word(command_id, args, allowed_folders),
        "office.excel_write" => handle_office_excel(command_id, args, allowed_folders),
        "screen.capture" => handle_screen_capture(command_id, args),
        "input.mouse" => handle_input_mouse(command_id, args),
        "input.keyboard" => handle_input_keyboard(command_id, args),
        "comms.send" => handle_comms_send(command_id, args),
        _ => ToolReceipt::denied(command_id, tool, "أداة غير معروفة أو غير مسموح بها."),
    }
}

fn str_arg<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty())
}

fn handle_app_open(command_id: &str, args: &Value) -> ToolReceipt {
    let Some(name_raw) = str_arg(args, "appName") else {
        return ToolReceipt::error(command_id, "app.open", "اسم البرنامج مفقود.");
    };
    let lower = name_raw.to_lowercase();

    // Strict allowlist of safe Windows desktop application aliases
    let mapped_target = match lower.as_str() {
        "notepad" | "المفكرة" | "نوت باد" => "notepad.exe",
        "calculator" | "calc" | "الآلة الحاسبة" | "حاسبة" => "calc.exe",
        "explorer" | "file explorer" | "مستكشف الملفات" => "explorer.exe",
        "mspaint" | "paint" | "الرسام" => "mspaint.exe",
        "chrome" | "google chrome" | "كروم" => "chrome",
        "edge" | "microsoft edge" | "ايدج" => "msedge",
        "word" | "microsoft word" | "وورد" => "winword",
        "excel" | "microsoft excel" | "إكسيل" | "اكسل" => "excel",
        "powerpoint" | "باوربوينت" => "powerpnt",
        "outlook" | "أوتلوك" => "outlook",
        "teams" | "تيمز" => "ms-teams:",
        "settings" | "الإعدادات" => "ms-settings:",
        _ => {
            return ToolReceipt::denied(
                command_id,
                "app.open",
                format!("البرنامج \"{name_raw}\" غير مدرج ضمن قائمة التطبيقات الآمنة المسموح بفتحها تلقائياً."),
            )
        }
    };

    match open::that(mapped_target) {
        Ok(_) => ToolReceipt::ok(
            command_id,
            "app.open",
            format!("تم فتح البرنامج \"{name_raw}\" بنجاح."),
            Some(json!({ "app": mapped_target })),
        ),
        Err(e) => ToolReceipt::error(
            command_id,
            "app.open",
            format!("تعذر فتح البرنامج \"{name_raw}\": {e}"),
        ),
    }
}

fn handle_app_close(command_id: &str, args: &Value) -> ToolReceipt {
    let Some(name_raw) = str_arg(args, "appName") else {
        return ToolReceipt::error(command_id, "app.close", "اسم البرنامج مفقود.");
    };
    let needle = name_raw.to_lowercase();
    let mut sys = System::new_all();
    sys.refresh_all();

    let mut closed = 0usize;
    for proc_info in sys.processes().values() {
        let pname = proc_info.name().to_string_lossy().to_lowercase();
        if pname.contains(&needle) && !contains_blocked_pattern(&pname) {
            if proc_info.kill() {
                closed += 1;
            }
        }
    }

    if closed > 0 {
        ToolReceipt::ok(
            command_id,
            "app.close",
            format!("تم إغلاق {closed} عملية مطابقة لـ \"{name_raw}\"."),
            Some(json!({ "closedCount": closed })),
        )
    } else {
        ToolReceipt::ok(
            command_id,
            "app.close",
            format!("لم يتم العثور على نافذة مفتوحة باسم \"{name_raw}\"."),
            Some(json!({ "closedCount": 0 })),
        )
    }
}

fn handle_web_open(command_id: &str, args: &Value) -> ToolReceipt {
    let Some(url) = str_arg(args, "url") else {
        return ToolReceipt::error(command_id, "web.open", "رابط الموقع مفقود.");
    };
    if !is_safe_https_url(url) {
        return ToolReceipt::denied(
            command_id,
            "web.open",
            "يُسمح بفتح روابط https:// الآمنة فقط.",
        );
    }
    match open::that(url) {
        Ok(_) => ToolReceipt::ok(
            command_id,
            "web.open",
            format!("تم فتح الرابط في المتصفح الافتراضي: {url}"),
            Some(json!({ "url": url })),
        ),
        Err(e) => ToolReceipt::error(command_id, "web.open", format!("تعذر فتح الرابط: {e}")),
    }
}

fn handle_web_search(command_id: &str, args: &Value) -> ToolReceipt {
    let Some(query) = str_arg(args, "query") else {
        return ToolReceipt::error(command_id, "web.search", "نص البحث مفقود.");
    };
    let encoded = urlencoding::encode(query);
    let url = format!("https://www.google.com/search?q={encoded}");
    match open::that(&url) {
        Ok(_) => ToolReceipt::ok(
            command_id,
            "web.search",
            format!("تم فتح البحث عن \"{query}\" في المتصفح."),
            Some(json!({ "query": query, "url": url })),
        ),
        Err(e) => ToolReceipt::error(command_id, "web.search", format!("تعذر فتح البحث: {e}")),
    }
}

fn handle_fs_search(command_id: &str, args: &Value, allowed_folders: &[String]) -> ToolReceipt {
    let Some(query) = str_arg(args, "query") else {
        return ToolReceipt::error(command_id, "fs.search", "كلمة البحث عن الملف مفقودة.");
    };
    let needle = query.to_lowercase();
    let roots: Vec<PathBuf> = if let Some(folder) = str_arg(args, "folder") {
        match resolve_allowed_path(folder, allowed_folders, true) {
            Ok(p) => vec![p],
            Err(e) => return ToolReceipt::denied(command_id, "fs.search", e),
        }
    } else {
        allowed_folders.iter().map(PathBuf::from).collect()
    };

    let mut matches = Vec::new();
    for root in roots {
        if matches.len() >= 30 {
            break;
        }
        walk_collect(&root, &needle, 0, &mut matches);
    }

    ToolReceipt::ok(
        command_id,
        "fs.search",
        format!("تم العثور على {} ملف/مجلد مطابق لـ \"{query}\".", matches.len()),
        Some(json!({ "matches": matches })),
    )
}

fn walk_collect(dir: &Path, needle: &str, depth: usize, out: &mut Vec<String>) {
    if depth > 4 || out.len() >= 30 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        if out.len() >= 30 {
            break;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if name.contains(needle) {
            out.push(path.to_string_lossy().to_string());
        }
        if path.is_dir() {
            walk_collect(&path, needle, depth + 1, out);
        }
    }
}

fn handle_fs_read(command_id: &str, args: &Value, allowed_folders: &[String]) -> ToolReceipt {
    let Some(raw) = str_arg(args, "path") else {
        return ToolReceipt::error(command_id, "fs.read", "مسار الملف مفقود.");
    };
    let path = match resolve_allowed_path(raw, allowed_folders, true) {
        Ok(p) => p,
        Err(e) => return ToolReceipt::denied(command_id, "fs.read", e),
    };
    let Ok(meta) = fs::metadata(&path) else {
        return ToolReceipt::error(command_id, "fs.read", "الملف غير موجود.");
    };
    if meta.len() > 256 * 1024 {
        return ToolReceipt::error(command_id, "fs.read", "حجم الملف أكبر من الحد المسموح للقراءة النصية (256KB).");
    }
    match fs::read_to_string(&path) {
        Ok(content) => ToolReceipt::ok(
            command_id,
            "fs.read",
            format!("تمت قراءة الملف بنجاح ({} حرف).", content.chars().count()),
            Some(json!({ "path": path.to_string_lossy(), "content": content.chars().take(12_000).collect::<String>() })),
        ),
        Err(e) => ToolReceipt::error(command_id, "fs.read", format!("تعذر قراءة الملف كنص: {e}")),
    }
}

fn handle_fs_create(command_id: &str, args: &Value, allowed_folders: &[String]) -> ToolReceipt {
    let kind = str_arg(args, "kind").unwrap_or("file");
    let Some(raw) = str_arg(args, "path") else {
        return ToolReceipt::error(command_id, "fs.create", "المسار المطلوب مفقود.");
    };
    let path = match resolve_allowed_path(raw, allowed_folders, false) {
        Ok(p) => p,
        Err(e) => return ToolReceipt::denied(command_id, "fs.create", e),
    };

    if kind == "folder" {
        match fs::create_dir_all(&path) {
            Ok(_) => ToolReceipt::ok(
                command_id,
                "fs.create",
                format!("تم إنشاء المجلد: {}", path.to_string_lossy()),
                Some(json!({ "path": path.to_string_lossy(), "kind": "folder" })),
            ),
            Err(e) => ToolReceipt::error(command_id, "fs.create", format!("تعذر إنشاء المجلد: {e}")),
        }
    } else {
        let content = args.get("content").and_then(|v| v.as_str()).unwrap_or("");
        match fs::write(&path, content.as_bytes()) {
            Ok(_) => ToolReceipt::ok(
                command_id,
                "fs.create",
                format!("تم إنشاء الملف: {}", path.to_string_lossy()),
                Some(json!({ "path": path.to_string_lossy(), "kind": "file", "bytes": content.len() })),
            ),
            Err(e) => ToolReceipt::error(command_id, "fs.create", format!("تعذر إنشاء الملف: {e}")),
        }
    }
}

fn handle_fs_move(command_id: &str, args: &Value, allowed_folders: &[String]) -> ToolReceipt {
    let (Some(src_raw), Some(dst_raw)) = (str_arg(args, "sourcePath"), str_arg(args, "targetPath")) else {
        return ToolReceipt::error(command_id, "fs.move", "مسار المصدر أو الوجهة مفقود.");
    };
    let src = match resolve_allowed_path(src_raw, allowed_folders, true) {
        Ok(p) => p,
        Err(e) => return ToolReceipt::denied(command_id, "fs.move", e),
    };
    let dst = match resolve_allowed_path(dst_raw, allowed_folders, false) {
        Ok(p) => p,
        Err(e) => return ToolReceipt::denied(command_id, "fs.move", e),
    };
    match fs::rename(&src, &dst) {
        Ok(_) => ToolReceipt::ok(
            command_id,
            "fs.move",
            format!("تم نقل/إعادة تسمية الملف إلى: {}", dst.to_string_lossy()),
            Some(json!({ "source": src.to_string_lossy(), "target": dst.to_string_lossy() })),
        ),
        Err(e) => ToolReceipt::error(command_id, "fs.move", format!("تعذر نقل الملف: {e}")),
    }
}

fn handle_fs_delete(command_id: &str, args: &Value, allowed_folders: &[String]) -> ToolReceipt {
    let Some(raw) = str_arg(args, "path") else {
        return ToolReceipt::error(command_id, "fs.delete", "مسار الملف مفقود.");
    };
    let path = match resolve_allowed_path(raw, allowed_folders, true) {
        Ok(p) => p,
        Err(e) => return ToolReceipt::denied(command_id, "fs.delete", e),
    };
    // Always move to Recycle Bin instead of irreversible unlink
    match trash::delete(&path) {
        Ok(_) => ToolReceipt::ok(
            command_id,
            "fs.delete",
            format!("تم نقل العنصر إلى سلة المحذوفات بأمان: {}", path.to_string_lossy()),
            Some(json!({ "path": path.to_string_lossy(), "recycleBin": true })),
        ),
        Err(e) => ToolReceipt::error(command_id, "fs.delete", format!("تعذر النقل إلى سلة المحذوفات: {e}")),
    }
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// Writes a real OOXML Word (.docx) document directly without needing MS Word installed.
fn handle_office_word(command_id: &str, args: &Value, allowed_folders: &[String]) -> ToolReceipt {
    let Some(raw) = str_arg(args, "path") else {
        return ToolReceipt::error(command_id, "office.word_write", "مسار ملف Word مفقود.");
    };
    let fixed_raw = if raw.to_lowercase().ends_with(".docx") {
        raw.to_string()
    } else {
        format!("{raw}.docx")
    };
    let path = match resolve_allowed_path(&fixed_raw, allowed_folders, false) {
        Ok(p) => p,
        Err(e) => return ToolReceipt::denied(command_id, "office.word_write", e),
    };
    let title = str_arg(args, "title").unwrap_or("");
    let paragraphs = str_arg(args, "paragraphs").unwrap_or("");

    let mut body_xml = String::new();
    if !title.is_empty() {
        body_xml.push_str(&format!(
            "<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val=\"32\"/></w:rPr><w:t>{}</w:t></w:r></w:p>",
            xml_escape(title)
        ));
    }
    for line in paragraphs.lines() {
        body_xml.push_str(&format!(
            "<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t xml:space=\"preserve\">{}</w:t></w:r></w:p>",
            xml_escape(line)
        ));
    }

    let doc_xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>{body_xml}<w:sectPr/></w:body>
</w:document>"#
    );

    let res = (|| -> Result<(), String> {
        let file = File::create(&path).map_err(|e| e.to_string())?;
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        zip.start_file("[Content_Types].xml", opts).map_err(|e| e.to_string())?;
        zip.write_all(br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>"#).map_err(|e| e.to_string())?;

        zip.start_file("_rels/.rels", opts).map_err(|e| e.to_string())?;
        zip.write_all(br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#).map_err(|e| e.to_string())?;

        zip.start_file("word/document.xml", opts).map_err(|e| e.to_string())?;
        zip.write_all(doc_xml.as_bytes()).map_err(|e| e.to_string())?;
        zip.finish().map_err(|e| e.to_string())?;
        Ok(())
    })();

    match res {
        Ok(_) => ToolReceipt::ok(
            command_id,
            "office.word_write",
            format!("تم إنشاء مستند Word بنجاح: {}", path.to_string_lossy()),
            Some(json!({ "path": path.to_string_lossy() })),
        ),
        Err(e) => ToolReceipt::error(command_id, "office.word_write", format!("تعذر كتابة ملف Word: {e}")),
    }
}

/// Writes a real OOXML Excel (.xlsx) workbook directly without needing MS Excel installed.
fn handle_office_excel(command_id: &str, args: &Value, allowed_folders: &[String]) -> ToolReceipt {
    let Some(raw) = str_arg(args, "path") else {
        return ToolReceipt::error(command_id, "office.excel_write", "مسار ملف Excel مفقود.");
    };
    let fixed_raw = if raw.to_lowercase().ends_with(".xlsx") {
        raw.to_string()
    } else {
        format!("{raw}.xlsx")
    };
    let path = match resolve_allowed_path(&fixed_raw, allowed_folders, false) {
        Ok(p) => p,
        Err(e) => return ToolReceipt::denied(command_id, "office.excel_write", e),
    };
    let sheet_name = str_arg(args, "sheetName").unwrap_or("Sheet1");
    let rows_json = str_arg(args, "rowsJson").unwrap_or("[]");
    let rows: Vec<Vec<Value>> = match serde_json::from_str(rows_json) {
        Ok(r) => r,
        Err(e) => return ToolReceipt::error(command_id, "office.excel_write", format!("صيغة صفوف الجدول غير صالحة: {e}")),
    };

    let mut sheet_rows_xml = String::new();
    for (r_idx, row) in rows.iter().enumerate() {
        let r_num = r_idx + 1;
        sheet_rows_xml.push_str(&format!("<row r=\"{r_num}\">"));
        for (c_idx, cell) in row.iter().enumerate() {
            let col_ref = format!("{}{r_num}", excel_col_label(c_idx));
            if let Some(num) = cell.as_f64() {
                sheet_rows_xml.push_str(&format!("<c r=\"{col_ref}\"><v>{num}</v></c>"));
            } else {
                let text = match cell {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                };
                sheet_rows_xml.push_str(&format!(
                    "<c r=\"{col_ref}\" t=\"inlineStr\"><is><t>{}</t></is></c>",
                    xml_escape(&text)
                ));
            }
        }
        sheet_rows_xml.push_str("</row>");
    }

    let sheet_xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews><sheetView workbookViewId="0" rightToLeft="1"/></sheetViews>
  <sheetData>{sheet_rows_xml}</sheetData>
</worksheet>"#
    );
    let workbook_xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="{}" sheetId="1" r:id="rId1"/></sheets>
</workbook>"#,
        xml_escape(sheet_name)
    );

    let res = (|| -> Result<(), String> {
        let file = File::create(&path).map_err(|e| e.to_string())?;
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

        zip.start_file("[Content_Types].xml", opts).map_err(|e| e.to_string())?;
        zip.write_all(br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>"#).map_err(|e| e.to_string())?;

        zip.start_file("_rels/.rels", opts).map_err(|e| e.to_string())?;
        zip.write_all(br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"#).map_err(|e| e.to_string())?;

        zip.start_file("xl/_rels/workbook.xml.rels", opts).map_err(|e| e.to_string())?;
        zip.write_all(br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>"#).map_err(|e| e.to_string())?;

        zip.start_file("xl/workbook.xml", opts).map_err(|e| e.to_string())?;
        zip.write_all(workbook_xml.as_bytes()).map_err(|e| e.to_string())?;

        zip.start_file("xl/worksheets/sheet1.xml", opts).map_err(|e| e.to_string())?;
        zip.write_all(sheet_xml.as_bytes()).map_err(|e| e.to_string())?;

        zip.finish().map_err(|e| e.to_string())?;
        Ok(())
    })();

    match res {
        Ok(_) => ToolReceipt::ok(
            command_id,
            "office.excel_write",
            format!("تم إنشاء ملف Excel ({} صف) بنجاح: {}", rows.len(), path.to_string_lossy()),
            Some(json!({ "path": path.to_string_lossy(), "rowCount": rows.len() })),
        ),
        Err(e) => ToolReceipt::error(command_id, "office.excel_write", format!("تعذر كتابة ملف Excel: {e}")),
    }
}

fn excel_col_label(mut idx: usize) -> String {
    let mut s = String::new();
    loop {
        s.insert(0, (b'A' + (idx % 26) as u8) as char);
        if idx < 26 {
            break;
        }
        idx = idx / 26 - 1;
    }
    s
}

fn handle_screen_capture(command_id: &str, _args: &Value) -> ToolReceipt {
    let screens = match screenshots::Screen::all() {
        Ok(s) if !s.is_empty() => s,
        _ => return ToolReceipt::error(command_id, "screen.capture", "لم يتم العثور على شاشة متاحة للالتقاط."),
    };
    let image = match screens[0].capture() {
        Ok(img) => img,
        Err(e) => return ToolReceipt::error(command_id, "screen.capture", format!("فشل التقاط الشاشة: {e}")),
    };
    let mut png_bytes = Vec::new();
    let encoder = image::codecs::png::PngEncoder::new(&mut png_bytes);
    if let Err(e) = encoder.write_image(
        image.as_raw(),
        image.width(),
        image.height(),
        image::ExtendedColorType::Rgba8,
    ) {
        return ToolReceipt::error(command_id, "screen.capture", format!("فشل ترميز الصورة: {e}"));
    }
    ToolReceipt::ok(
        command_id,
        "screen.capture",
        format!("تم التقاط صورة الشاشة ({}×{}).", image.width(), image.height()),
        Some(json!({
            "width": image.width(),
            "height": image.height(),
            "mimeType": "image/png",
            "byteLength": png_bytes.len(),
            "imageBase64": B64.encode(&png_bytes),
        })),
    )
}

fn handle_input_mouse(command_id: &str, args: &Value) -> ToolReceipt {
    let action = str_arg(args, "action").unwrap_or("move");
    let x = args.get("x").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
    let y = args.get("y").and_then(|v| v.as_i64()).unwrap_or(0) as i32;

    let Ok(mut enigo) = Enigo::new(&Settings::default()) else {
        return ToolReceipt::error(command_id, "input.mouse", "تعذر تهيئة التحكم في الماوس.");
    };
    if let Err(e) = enigo.move_mouse(x, y, Coordinate::Abs) {
        return ToolReceipt::error(command_id, "input.mouse", format!("تعذر تحريك الماوس: {e}"));
    }
    let click_res = match action {
        "move" => Ok(()),
        "click" => enigo.button(Button::Left, Direction::Click),
        "double_click" => enigo
            .button(Button::Left, Direction::Click)
            .and_then(|_| enigo.button(Button::Left, Direction::Click)),
        "right_click" => enigo.button(Button::Right, Direction::Click),
        _ => return ToolReceipt::denied(command_id, "input.mouse", "إجراء ماوس غير مدعوم."),
    };
    match click_res {
        Ok(_) => ToolReceipt::ok(
            command_id,
            "input.mouse",
            format!("تم تنفيذ إجراء الماوس ({action}) عند الإحداثي ({x}, {y})."),
            None,
        ),
        Err(e) => ToolReceipt::error(command_id, "input.mouse", format!("فشل تنفيذ نقرة الماوس: {e}")),
    }
}

fn handle_input_keyboard(command_id: &str, args: &Value) -> ToolReceipt {
    let mode = str_arg(args, "mode").unwrap_or("text");
    let Some(value) = str_arg(args, "value") else {
        return ToolReceipt::error(command_id, "input.keyboard", "النص أو الاختصار مفقود.");
    };
    let Ok(mut enigo) = Enigo::new(&Settings::default()) else {
        return ToolReceipt::error(command_id, "input.keyboard", "تعذر تهيئة لوحة المفاتيح.");
    };

    if mode == "hotkey" {
        // Strict safe hotkey allowlist only
        let combo = value.to_lowercase();
        let res = match combo.as_str() {
            "ctrl+c" => send_ctrl_char(&mut enigo, 'c'),
            "ctrl+v" => send_ctrl_char(&mut enigo, 'v'),
            "ctrl+s" => send_ctrl_char(&mut enigo, 's'),
            "ctrl+z" => send_ctrl_char(&mut enigo, 'z'),
            "enter" => enigo.key(Key::Return, Direction::Click),
            "tab" => enigo.key(Key::Tab, Direction::Click),
            "esc" | "escape" => enigo.key(Key::Escape, Direction::Click),
            _ => return ToolReceipt::denied(command_id, "input.keyboard", "هذا الاختصار غير مدرج ضمن الاختصارات الآمنة."),
        };
        return match res {
            Ok(_) => ToolReceipt::ok(command_id, "input.keyboard", format!("تم إرسال الاختصار {combo}."), None),
            Err(e) => ToolReceipt::error(command_id, "input.keyboard", format!("فشل إرسال الاختصار: {e}")),
        };
    }

    match enigo.text(value) {
        Ok(_) => ToolReceipt::ok(command_id, "input.keyboard", "تمت كتابة النص المطلوب بنجاح.", None),
        Err(e) => ToolReceipt::error(command_id, "input.keyboard", format!("فشل كتابة النص: {e}")),
    }
}

fn send_ctrl_char(enigo: &mut Enigo, ch: char) -> Result<(), enigo::InputError> {
    enigo.key(Key::Control, Direction::Press)?;
    let res = enigo.key(Key::Unicode(ch), Direction::Click);
    let _ = enigo.key(Key::Control, Direction::Release);
    res
}

fn handle_comms_send(command_id: &str, args: &Value) -> ToolReceipt {
    let channel = str_arg(args, "channel").unwrap_or("email");
    let Some(recipient) = str_arg(args, "recipient") else {
        return ToolReceipt::error(command_id, "comms.send", "المستلم مفقود.");
    };
    let subject = str_arg(args, "subject").unwrap_or("");
    let body = str_arg(args, "body").unwrap_or("");

    // Opens the user's native mail client with pre-filled draft instead of silently transmitting emails
    if channel == "email" {
        let mailto = format!(
            "mailto:{}?subject={}&body={}",
            urlencoding::encode(recipient),
            urlencoding::encode(subject),
            urlencoding::encode(body)
        );
        return match open::that(&mailto) {
            Ok(_) => ToolReceipt::ok(
                command_id,
                "comms.send",
                format!("تم فتح مسودة بريد جاهزة للمستلم {recipient} في برنامج البريد الافتراضي."),
                None,
            ),
            Err(e) => ToolReceipt::error(command_id, "comms.send", format!("تعذر فتح برنامج البريد: {e}")),
        };
    }

    ToolReceipt::ok(
        command_id,
        "comms.send",
        format!("تم تحضير الرسالة للمستلم {recipient} بعد موافقتك (يلزم إرسالها من تطبيق المحادثة المعتمد)."),
        Some(json!({ "channel": channel, "recipient": recipient })),
    )
}
