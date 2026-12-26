//! Windows 文件关联：注册能力（Capabilities）、查询 `UserChoice`、深链到系统设置页。
//!
//! Windows 10/11 不允许应用静默修改默认应用（`UserChoice` 受哈希保护、由 UCPD 过滤驱动看护），
//! 所以这里的流程是：
//! 1. 安装期 / 引导时把我们自己登记进 `RegisteredApplications` + `Capabilities`；
//! 2. 引导页用 `ms-settings:defaultapps?registeredAppUser=Quire` 打开系统设置里 Quire 的专属页；
//! 3. 用户点一下「设为默认值」后，回到 Quire 轮询 `UserChoice\ProgId` 自动打勾。

use quire_core::ExtensionStatus;

/// 在 `RegisteredApplications` 里登记的名字，也是深链里的 `registeredAppUser`。
pub const APP_NAME: &str = "Quire";
/// 所有被接管扩展名共用的 ProgId。
pub const PROG_ID: &str = "Quire.Document";

const CAPABILITIES_KEY: &str = r"Software\Quire\Capabilities";
const FILE_ASSOC_KEY: &str = r"Software\Quire\Capabilities\FileAssociations";
const REGISTERED_APPS_KEY: &str = r"Software\RegisteredApplications";
const USER_CHOICE_ROOT: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts";

/// 把扩展名规范成不带点的小写形式。
pub fn normalize(ext: &str) -> String {
    ext.trim().trim_start_matches('.').to_ascii_lowercase()
}

/// 把 ProgId 尽量翻译成人类能看懂的应用名。
pub fn friendly_name(prog_id: Option<&str>) -> String {
    let Some(p) = prog_id else {
        return "未设置".into();
    };
    if p.eq_ignore_ascii_case(PROG_ID) {
        return APP_NAME.into();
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
    p.to_string()
}

#[cfg(windows)]
mod platform {
    use super::*;
    use winreg::RegKey;
    use winreg::enums::HKEY_CURRENT_USER;

    fn win_err(e: std::io::Error) -> String {
        format!("写入注册表失败：{e}")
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
                let is_quire = prog_id
                    .as_deref()
                    .is_some_and(|p| p.eq_ignore_ascii_case(PROG_ID));
                ExtensionStatus {
                    current: friendly_name(prog_id.as_deref()),
                    prog_id,
                    is_quire,
                    registered,
                    ext,
                }
            })
            .collect()
    }

    /// 把 Quire 登记为 `exts` 的候选打开方式（不会、也不能直接改默认应用）。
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

        // 2. 能力清单：先清掉旧的 FileAssociations，再按本次选择重写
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

        for raw in exts {
            let ext = normalize(raw);
            if ext.is_empty() {
                continue;
            }
            fa.set_value(format!(".{ext}"), &PROG_ID).map_err(win_err)?;
            let (ow, _) = hkcu
                .create_subkey(format!(r"Software\Classes\.{ext}\OpenWithProgids"))
                .map_err(win_err)?;
            ow.set_value(PROG_ID, &"").map_err(win_err)?;
        }

        // 3. 让 Windows 设置页认得出我们
        let (ra, _) = hkcu.create_subkey(REGISTERED_APPS_KEY).map_err(win_err)?;
        ra.set_value(APP_NAME, &CAPABILITIES_KEY).map_err(win_err)?;
        Ok(())
    }

    /// 打开 Windows 设置里 Quire 的「默认应用」专属页。
    pub fn open_default_apps_settings() -> Result<(), String> {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        Command::new("cmd")
            .args([
                "/C",
                "start",
                "",
                "ms-settings:defaultapps?registeredAppUser=Quire",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map_err(|e| format!("无法打开 Windows 设置：{e}"))?;
        Ok(())
    }
}

#[cfg(not(windows))]
mod platform {
    use super::*;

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

    pub fn open_default_apps_settings() -> Result<(), String> {
        Err("文件关联设置页目前只支持 Windows".into())
    }
}

pub use platform::{open_default_apps_settings, register, status};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_extensions() {
        assert_eq!(normalize(" .PDF "), "pdf");
        assert_eq!(normalize("md"), "md");
    }

    #[test]
    fn friendly_names() {
        assert_eq!(friendly_name(None), "未设置");
        assert_eq!(friendly_name(Some("Quire.Document")), "Quire");
        assert_eq!(friendly_name(Some("MSEdgePDF")), "Microsoft Edge");
        assert_eq!(friendly_name(Some("txtfile")), "记事本");
        assert_eq!(friendly_name(Some("FirefoxHTML-ABCDEF")), "Mozilla Firefox");
        assert_eq!(friendly_name(Some("SomeUnknown.ProgId")), "SomeUnknown.ProgId");
    }
}