//! Windows 文件关联：注册能力（Capabilities）、查询 `UserChoice`、深链到系统设置页。
//!
//! Windows 10/11 不允许应用静默修改默认应用（`UserChoice` 受哈希保护、由 UCPD 过滤驱动看护），
//! 所以这里的流程是：
//! 1. 安装期 / 用户在设置里明确操作时，把我们自己登记进 `RegisteredApplications` + `Capabilities`；
//! 2. 引导页用 `ms-settings:defaultapps?registeredAppUser=Quire` 打开系统设置里 Quire 的专属页
//!    （旧版 Windows 10 回退到 `ms-settings:defaultapps`）；
//! 3. 用户点一下「设为默认值」后，回到 Quire 轮询 `UserChoice\ProgId` 自动打勾。
//!
//! 这里只写 `HKCU` 下属于 Quire 自己的键，不碰 `UserChoice`，也不覆盖其他程序的关联。

use quire_core::ExtensionStatus;

/// 在 `RegisteredApplications` 里登记的名字，也是深链里的 `registeredAppUser`。
pub const APP_NAME: &str = "Quire";
/// 所有被接管扩展名共用的 ProgId。
pub const PROG_ID: &str = "Quire.Document";

const CAPABILITIES_KEY: &str = r"Software\Quire\Capabilities";
const FILE_ASSOC_KEY: &str = r"Software\Quire\Capabilities\FileAssociations";
const REGISTERED_APPS_KEY: &str = r"Software\RegisteredApplications";
const USER_CHOICE_ROOT: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts";

/// 规范扩展名列表（与安装包声明的 7 个扩展名一致；`markdown` 是 `md` 的别名）。
pub const KNOWN_EXTS: [&str; 7] = ["pdf", "docx", "pptx", "xlsx", "md", "markdown", "txt"];

/// 把扩展名规范成不带点的小写形式。
pub fn normalize(ext: &str) -> String {
    ext.trim().trim_start_matches('.').to_ascii_lowercase()
}

/// 把一个类型展开成它包含的全部扩展名（Markdown 同时包含 `.md` 与 `.markdown`）。
pub fn expand_ext(ext: &str) -> Vec<String> {
    match normalize(ext).as_str() {
        "md" | "markdown" => vec!["md".into(), "markdown".into()],
        other if !other.is_empty() => vec![other.to_string()],
        _ => Vec::new(),
    }
}

/// 当前 ProgId 是否属于 Quire。
pub fn is_quire_prog_id(prog_id: &str) -> bool {
    let lower = prog_id.to_ascii_lowercase();
    lower == PROG_ID.to_ascii_lowercase() || lower.starts_with("quire.")
}

/// 打开命令是否由 Quire 主程序执行（`"…\quire.exe" "%1"`）。
///
/// 安装器（Tauri NSIS 的 `APP_ASSOCIATE`）注册时使用的 ProgId 是关联名
/// （如 `PDF Document`、`Markdown Document`），而不是运行时的 `Quire.Document`。
/// 因此判断“当前默认是不是 Quire”不能只看 ProgId 名字，还要看它指向的可执行文件；
/// 反过来，别的程序碰巧也叫 `PDF Document` 时不会被误判成 Quire。
pub fn command_runs_quire(command: &str) -> bool {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return false;
    }
    let exe = if let Some(rest) = trimmed.strip_prefix('"') {
        match rest.find('"') {
            Some(end) => &rest[..end],
            None => rest,
        }
    } else {
        trimmed.split_whitespace().next().unwrap_or("")
    };
    let base = exe.rsplit(['\\', '/']).next().unwrap_or(exe);
    base.eq_ignore_ascii_case("quire.exe")
}

/// 综合 ProgId 与其打开命令判断某个默认关联是否归属于 Quire。
pub fn is_quire_owned(prog_id: &str, open_command: Option<&str>) -> bool {
    is_quire_prog_id(prog_id) || open_command.is_some_and(command_runs_quire)
}

fn exe_friendly_name(prog_id: &str) -> Option<&'static str> {
    let lower = prog_id.to_ascii_lowercase();
    let base = lower.rsplit(['\\', '/']).next().unwrap_or(&lower);
    match base {
        "msedge.exe" => Some("Microsoft Edge"),
        "chrome.exe" => Some("Google Chrome"),
        "firefox.exe" => Some("Mozilla Firefox"),
        "notepad.exe" => Some("记事本"),
        "code.exe" => Some("Visual Studio Code"),
        "winword.exe" => Some("Microsoft Word"),
        "powerpnt.exe" => Some("Microsoft PowerPoint"),
        "excel.exe" => Some("Microsoft Excel"),
        _ => None,
    }
}

/// 解析出来的名字是否像给人看的应用名（而不是 `PdfGear.App.1` 这类程序标识）。
fn looks_like_app_name(name: &str, prog_id: &str) -> bool {
    let name = name.trim();
    if name.is_empty() {
        return false;
    }
    // 与 ProgId 相同：像 `Markdown` 这种首字母大写的单词可以当名字，
    // 而 `PdfGear.App.1`、`Quire.Document` 这类带点的标识符不算。
    if name.eq_ignore_ascii_case(prog_id) {
        let first_upper = name.chars().next().is_some_and(|c| c.is_uppercase());
        return first_upper && !name.contains('.') && !name.contains('\\');
    }
    // 没有空格、以「点 + 数字」结尾的通常是 ProgId 形式的标识符。
    if !name.contains(' ') && name.contains('.') {
        if let Some(tail) = name.rsplit('.').next() {
            if !tail.is_empty() && tail.chars().all(|c| c.is_ascii_digit()) {
                return false;
            }
        }
    }
    true
}

/// 把 ProgId 尽量翻译成人类能看懂的应用名；无法解析时给出清晰的兜底文案。
pub fn friendly_name_with<F: Fn(&str) -> Option<String>>(
    prog_id: Option<&str>,
    resolve: F,
) -> String {
    let Some(p) = prog_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return "未设置".into();
    };
    if is_quire_prog_id(p) {
        return APP_NAME.into();
    }
    if let Some(name) = exe_friendly_name(p) {
        return name.into();
    }
    let lower = p.to_ascii_lowercase();
    match lower.as_str() {
        "msedgepdf" => return "Microsoft Edge".into(),
        "chromehtml" => return "Google Chrome".into(),
        "txtfile" | "txtfilelegacy" | r"applications\notepad.exe" | "notepad.exe" => {
            return "记事本".into();
        }
        "word.document.12" | "word.document.8" => return "Microsoft Word".into(),
        "powerpoint.show.12" | "powerpoint.show.8" => return "Microsoft PowerPoint".into(),
        "excel.sheet.12" | "excel.sheet.8" => return "Microsoft Excel".into(),
        _ => {}
    }
    if lower.starts_with("firefoxhtml") {
        return "Mozilla Firefox".into();
    }
    if lower.starts_with("appx") {
        return "Microsoft Store 应用".into();
    }
    if let Some(name) = resolve(p) {
        if looks_like_app_name(&name, p) {
            return name.trim().to_string();
        }
    }
    // 清晰兜底：标明是其他程序并保留标识，方便排查，但不把标识当应用名直接展示。
    format!("其他程序（{p}）")
}

/// 把 ProgId 翻译成人类能看懂的应用名（Windows 上会只读查询注册表里的友好名）。
pub fn friendly_name(prog_id: Option<&str>) -> String {
    friendly_name_with(prog_id, platform::prog_display_name)
}

/// Windows 10 与 Windows 11 的默认应用设置页地址不同。
pub fn settings_uri(windows_build: u32) -> &'static str {
    if windows_build >= 22_000 {
        "ms-settings:defaultapps?registeredAppUser=Quire"
    } else {
        "ms-settings:defaultapps"
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use winreg::RegKey;
    use winreg::enums::{HKEY_CLASSES_ROOT, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

    fn win_err(e: std::io::Error) -> String {
        format!("写入注册表失败：{e}")
    }

    /// 读取某个 ProgId 在注册表里的可读名称（只读）。
    pub fn prog_display_name(prog_id: &str) -> Option<String> {
        if prog_id.contains('\\') || prog_id.contains('/') || prog_id.trim().is_empty() {
            return None;
        }
        let hkcr = RegKey::predef(HKEY_CLASSES_ROOT);
        if let Ok(key) = hkcr.open_subkey(prog_id) {
            if let Ok(v) = key.get_value::<String, _>("") {
                if !v.trim().is_empty() {
                    return Some(v);
                }
            }
            if let Ok(app) = key.open_subkey("Application") {
                if let Ok(v) = app.get_value::<String, _>("ApplicationName") {
                    if !v.trim().is_empty() {
                        return Some(v);
                    }
                }
            }
        }
        None
    }

    /// 读取某个 ProgId 的打开命令（只读）。
    fn prog_open_command(prog_id: &str) -> Option<String> {
        if prog_id.contains('\\') || prog_id.contains('/') || prog_id.trim().is_empty() {
            return None;
        }
        let hkcr = RegKey::predef(HKEY_CLASSES_ROOT);
        let key = hkcr
            .open_subkey(format!(r"{prog_id}\shell\open\command"))
            .ok()?;
        key.get_value::<String, _>("").ok()
    }

    fn read_user_choice(hkcu: &RegKey, ext: &str) -> Option<String> {
        let key = format!(r"{USER_CHOICE_ROOT}\.{ext}\UserChoice");
        if let Ok(k) = hkcu.open_subkey(&key) {
            if let Ok(v) = k.get_value::<String, _>("ProgId") {
                if !v.is_empty() {
                    return Some(v);
                }
            }
        }
        // 回退：HKCU\Software\Classes\.ext 的默认值（没被用户显式选过时）
        if let Ok(k) = hkcu.open_subkey(format!(r"Software\Classes\.{ext}")) {
            if let Ok(v) = k.get_value::<String, _>("") {
                if !v.is_empty() {
                    return Some(v);
                }
            }
        }
        None
    }

    pub fn status(exts: &[String]) -> Vec<ExtensionStatus> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        exts.iter()
            .map(|raw| {
                let ext = normalize(raw);
                let prog_id = read_user_choice(&hkcu, &ext);
                let registered = hkcu
                    .open_subkey(FILE_ASSOC_KEY)
                    .ok()
                    .and_then(|k| k.get_value::<String, _>(format!(".{ext}")).ok())
                    .is_some();
                let is_quire = prog_id.as_deref().is_some_and(|p| {
                    let command = prog_open_command(p);
                    is_quire_owned(p, command.as_deref())
                });
                let current = if is_quire {
                    APP_NAME.into()
                } else {
                    friendly_name(prog_id.as_deref())
                };
                ExtensionStatus {
                    current,
                    prog_id,
                    is_quire,
                    registered,
                    ext,
                }
            })
            .collect()
    }

    /// 把 Quire 登记为 `exts` 的候选打开方式（不会、也不能直接改默认应用）。
    ///
    /// 只重建 `HKCU\Software\Quire\Capabilities\FileAssociations` 这一块属于我们自己的清单，
    /// 并同步 `.ext\OpenWithProgids` 里的 `Quire.Document` 值：本次选中的扩展名写入，
    /// 之前由我们写入但本次取消的类型只删除 `Quire.Document` 这一个值，不碰其他程序的项。
    pub fn register(exts: &[String]) -> Result<(), String> {
        let exe = std::env::current_exe().map_err(|e| format!("找不到 Quire 可执行文件：{e}"))?;
        let exe = exe.display().to_string();
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);

        // 1. ProgId：右键「打开方式」和系统设置页都要认它
        let (prog, _) = hkcu
            .create_subkey(r"Software\Classes\Quire.Document")
            .map_err(win_err)?;
        prog.set_value("", &"Quire 文档").map_err(win_err)?;
        prog.set_value("FriendlyTypeName", &"Quire 文档").map_err(win_err)?;

        let (icon, _) = hkcu
            .create_subkey(r"Software\Classes\Quire.Document\DefaultIcon")
            .map_err(win_err)?;
        icon.set_value("", &format!("{exe},0")).map_err(win_err)?;

        let (cmd, _) = hkcu
            .create_subkey(r"Software\Classes\Quire.Document\shell\open\command")
            .map_err(win_err)?;
        cmd.set_value("", &format!("\"{exe}\" \"%1\"")).map_err(win_err)?;

        // 2. 展开扩展名（Markdown → md + markdown），去重并排序
        let mut target: Vec<String> = exts.iter().flat_map(|e| expand_ext(e)).collect();
        target.sort();
        target.dedup();

        // 3. 能力清单：清掉旧的 FileAssociations 再按本次选择重写（这块键属于 Quire 自己）
        let _ = hkcu.delete_subkey_all(FILE_ASSOC_KEY);
        let (cap, _) = hkcu.create_subkey(CAPABILITIES_KEY).map_err(win_err)?;
        cap.set_value("ApplicationName", &APP_NAME).map_err(win_err)?;
        cap.set_value(
            "ApplicationDescription",
            &"把散落的纸页，收成一册。Windows 上的只读文档查看器。",
        )
        .map_err(win_err)?;
        cap.set_value("ApplicationIcon", &format!("{exe},0")).map_err(win_err)?;
        let (fa, _) = hkcu.create_subkey(FILE_ASSOC_KEY).map_err(win_err)?;

        for ext in &target {
            fa.set_value(format!(".{ext}"), &PROG_ID).map_err(win_err)?;
            let (ow, _) = hkcu
                .create_subkey(format!(r"Software\Classes\.{ext}\OpenWithProgids"))
                .map_err(win_err)?;
            ow.set_value(PROG_ID, &"").map_err(win_err)?;
        }

        // 4. 清理本次取消的扩展名里由我们写过的 OpenWithProgids 值（只删 Quire.Document）
        for ext in KNOWN_EXTS {
            if target.iter().any(|t| t == ext) {
                continue;
            }
            if let Ok(ow) = hkcu.open_subkey_with_flags(
                format!(r"Software\Classes\.{ext}\OpenWithProgids"),
                winreg::enums::KEY_SET_VALUE,
            ) {
                let _ = ow.delete_value(PROG_ID);
            }
        }

        // 5. 让 Windows 设置页认得出我们
        let (ra, _) = hkcu.create_subkey(REGISTERED_APPS_KEY).map_err(win_err)?;
        ra.set_value(APP_NAME, &CAPABILITIES_KEY).map_err(win_err)?;
        Ok(())
    }

    fn windows_build() -> u32 {
        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
        hklm.open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion")
            .ok()
            .and_then(|k| k.get_value::<String, _>("CurrentBuildNumber").ok())
            .and_then(|s| s.trim().parse::<u32>().ok())
            .unwrap_or(0)
    }

    /// 用 `ShellExecuteW` 打开一个 URI / 文件（不经过 cmd / 批处理解析）。
    pub fn open_uri(uri: &str) -> Result<(), String> {
        #[link(name = "shell32")]
        unsafe extern "system" {
            fn ShellExecuteW(
                hwnd: *mut core::ffi::c_void,
                lp_operation: *const u16,
                lp_file: *const u16,
                lp_parameters: *const u16,
                lp_directory: *const u16,
                n_show_cmd: i32,
            ) -> isize;
        }
        let wide: Vec<u16> = uri.encode_utf16().chain(std::iter::once(0)).collect();
        let op: Vec<u16> = "open".encode_utf16().chain(std::iter::once(0)).collect();
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                op.as_ptr(),
                wide.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1, // SW_SHOWNORMAL
            )
        };
        // ShellExecuteW 的返回值 > 32 才算成功。
        if result > 32 {
            Ok(())
        } else {
            Err(format!(
                "无法打开系统默认应用设置页（ShellExecuteW 返回 {result}）。可以手动打开：设置 › 应用 › 默认应用"
            ))
        }
    }

    /// 打开 Windows 设置里 Quire 的「默认应用」专属页（旧版系统回退到默认应用总览）。
    pub fn open_default_apps_settings() -> Result<(), String> {
        let uri = settings_uri(windows_build());
        open_uri(uri)
    }
}

#[cfg(not(windows))]
mod platform {
    use super::*;

    pub fn prog_display_name(_prog_id: &str) -> Option<String> {
        None
    }

    pub fn status(exts: &[String]) -> Vec<ExtensionStatus> {
        exts.iter()
            .map(|raw| ExtensionStatus {
                ext: normalize(raw),
                prog_id: None,
                current: "非 Windows 平台".into(),
                is_quire: false,
                registered: false,
            })
            .collect()
    }

    pub fn register(_exts: &[String]) -> Result<(), String> {
        Err("文件关联目前只支持 Windows".into())
    }

    pub fn open_uri(_uri: &str) -> Result<(), String> {
        Err("仅支持在 Windows 上打开系统设置".into())
    }

    pub fn open_default_apps_settings() -> Result<(), String> {
        Err("文件关联设置页目前只支持 Windows".into())
    }
}

pub use platform::{open_default_apps_settings, open_uri, register, status};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_extensions() {
        assert_eq!(normalize(" .PDF "), "pdf");
        assert_eq!(normalize("md"), "md");
    }

    #[test]
    fn expands_markdown_aliases() {
        assert_eq!(expand_ext("md"), vec!["md", "markdown"]);
        assert_eq!(expand_ext(".MARKDOWN"), vec!["md", "markdown"]);
        assert_eq!(expand_ext("pdf"), vec!["pdf"]);
        assert!(expand_ext("  ").is_empty());
    }

    #[test]
    fn friendly_names_without_registry() {
        let none = |_: &str| None;
        assert_eq!(friendly_name_with(None, none), "未设置");
        assert_eq!(friendly_name_with(Some(""), none), "未设置");
        assert_eq!(friendly_name_with(Some("Quire.Document"), none), "Quire");
        assert_eq!(friendly_name_with(Some("Quire.pdf"), none), "Quire");
        assert_eq!(friendly_name_with(Some("MSEdgePDF"), none), "Microsoft Edge");
        assert_eq!(friendly_name_with(Some("txtfile"), none), "记事本");
        assert_eq!(
            friendly_name_with(Some("FirefoxHTML-ABCDEF"), none),
            "Mozilla Firefox"
        );
        assert_eq!(friendly_name_with(Some("AppX1234"), none), "Microsoft Store 应用");
        assert_eq!(
            friendly_name_with(Some(r"Applications\msedge.exe"), none),
            "Microsoft Edge"
        );
    }

    #[test]
    fn unreadable_prog_ids_get_a_clear_fallback_and_human_names_are_used() {
        // 注册表读不到友好名，或读到的仍是 ProgId 形态：给出清晰兜底。
        assert_eq!(
            friendly_name_with(Some("PdfGear.App.1"), |_| None),
            "其他程序（PdfGear.App.1）"
        );
        assert_eq!(
            friendly_name_with(Some("WPS.Docx.6"), |p| Some(p.to_string())),
            "其他程序（WPS.Docx.6）"
        );
        // 注册表里有可读名称（Markdown）时采用它。
        assert_eq!(
            friendly_name_with(Some("Markdown"), |_| Some("Markdown".into())),
            "Markdown"
        );
        assert_eq!(
            friendly_name_with(Some("PdfGear.App.1"), |_| Some("PDFgear".into())),
            "PDFgear"
        );
    }

    #[test]
    fn recognizes_quire_by_prog_id_or_open_command() {
        assert!(command_runs_quire(r#""D:\Apps\Quire\quire.exe" "%1""#));
        assert!(command_runs_quire(r#""C:\Program Files\Quire\QUIRE.EXE" /open "%1""#));
        assert!(command_runs_quire(r"D:\Qiuizi\project\Quire\quire.exe %1"));
        assert!(!command_runs_quire(r#""D:\Apps\quire-helper.exe" "%1""#));
        assert!(!command_runs_quire(r#""C:\Windows\System32\notepad.exe" "%1""#));
        assert!(!command_runs_quire(""));

        // 运行时的 ProgId 直接认定为 Quire
        assert!(is_quire_owned("Quire.Document", None));
        assert!(is_quire_owned("Quire.pdf", None));
        // 安装器（Tauri NSIS）写的关联名：只有命令确实指向 quire.exe 才算 Quire
        assert!(is_quire_owned(
            "PDF Document",
            Some(r#""C:\Users\me\AppData\Local\Quire\quire.exe" "%1""#)
        ));
        assert!(is_quire_owned(
            "Markdown Document",
            Some(r#""C:\Users\me\AppData\Local\Quire\quire.exe" "%1""#)
        ));
        // 同名但指向别的程序时绝不能误判，也不会被运行时注册覆盖
        assert!(!is_quire_owned(
            "PDF Document",
            Some(r#""C:\Program Files\Other\other-viewer.exe" "%1""#)
        ));
        assert!(!is_quire_owned("MSEdgePDF", Some(r#""msedge.exe" --single-argument %1"#)));
        assert!(!is_quire_owned("txtfile", None));
    }

    #[test]
    fn settings_uri_falls_back_on_windows_10() {
        assert_eq!(settings_uri(19045), "ms-settings:defaultapps");
        assert_eq!(settings_uri(17763), "ms-settings:defaultapps");
        assert_eq!(
            settings_uri(22631),
            "ms-settings:defaultapps?registeredAppUser=Quire"
        );
        assert_eq!(
            settings_uri(26100),
            "ms-settings:defaultapps?registeredAppUser=Quire"
        );
    }
}