use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::PathBuf;

/// OS クリップボードから取得したファイル一覧と変更カウント（TypeScript側 OsClipboardFiles と一致）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OsClipboardFiles {
    pub change_count: i64,
    pub paths: Vec<String>,
}

/// クリップボード書き込み用の絶対パス一覧を検証し、順序を保持して重複を除去する
fn validate_and_dedup_paths(paths: Vec<String>) -> Result<Vec<PathBuf>, String> {
    let mut seen = HashSet::new();
    let mut validated = Vec::new();

    for raw in paths {
        if raw.is_empty() {
            continue;
        }
        let path_buf = PathBuf::from(&raw);
        if !path_buf.is_absolute() {
            return Err(format!("絶対パスを指定してください: {raw}"));
        }
        if seen.insert(path_buf.clone()) {
            validated.push(path_buf);
        }
    }

    if validated.is_empty() {
        return Err("クリップボードへ書き込むファイルパスが指定されていません".to_string());
    }

    Ok(validated)
}

/// OS クリップボードから読み取ったパス一覧を検証し、順序を保持して重複を除去する
fn normalize_read_paths(raw_paths: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut normalized = Vec::new();

    for raw in raw_paths {
        // 空文字や未解決の macOS File Reference パスは除外する
        if raw.is_empty() || raw.starts_with("/.file/id=") {
            continue;
        }
        let path_buf = PathBuf::from(&raw);
        if !path_buf.is_absolute() {
            continue;
        }
        if seen.insert(path_buf.clone()) {
            if let Some(path_str) = path_buf.to_str() {
                normalized.push(path_str.to_string());
            }
        }
    }

    normalized
}

#[cfg(target_os = "macos")]
mod macos_impl {
    use super::{OsClipboardFiles, normalize_read_paths, validate_and_dedup_paths};
    use objc2::ClassType;
    use objc2::rc::{Retained, autoreleasepool};
    use objc2::runtime::{AnyObject, ProtocolObject};
    use objc2_app_kit::{NSPasteboard, NSPasteboardURLReadingFileURLsOnlyKey, NSPasteboardWriting};
    use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSString, NSURL};

    /// NSURL から POSIX 絶対パスを取得する（File Reference URL を含む）
    fn resolve_file_url_path(url: &NSURL) -> Option<String> {
        if !url.isFileURL() {
            return None;
        }
        let resolved_url = url.filePathURL();
        let target_url = resolved_url.as_deref().unwrap_or(url);
        target_url.path().map(|ns_path| ns_path.to_string())
    }

    /// 指定されたファイル／フォルダの絶対パス一覧を OS クリップボードへ書き込む
    pub fn write_files(paths: Vec<String>) -> Result<i64, String> {
        let validated_paths = validate_and_dedup_paths(paths)?;

        autoreleasepool(|_| {
            let mut objects: Vec<Retained<ProtocolObject<dyn NSPasteboardWriting>>> =
                Vec::with_capacity(validated_paths.len());

            for path_buf in &validated_paths {
                let path_str = path_buf.to_str().ok_or_else(|| {
                    "UTF-8 として扱えないパスが指定されました".to_string()
                })?;
                let ns_path = NSString::from_str(path_str);
                let url = NSURL::fileURLWithPath(&ns_path);
                objects.push(ProtocolObject::from_retained(url));
            }

            let array = NSArray::from_retained_slice(&objects);
            let pasteboard = NSPasteboard::generalPasteboard();
            // 既存のクリップボード内容をクリアしてから新しいファイル URL 一覧を書き込む
            pasteboard.clearContents();

            if !pasteboard.writeObjects(&array) {
                return Err("OS クリップボードへのファイル書き込みに失敗しました".to_string());
            }

            Ok(pasteboard.changeCount() as i64)
        })
    }

    /// OS クリップボードの changeCount と含まれるファイル／フォルダの POSIX 絶対パス一覧を読み取る
    pub fn read_files() -> Result<OsClipboardFiles, String> {
        autoreleasepool(|_| {
            let pasteboard = NSPasteboard::generalPasteboard();
            let change_count = pasteboard.changeCount() as i64;

            let classes = NSArray::from_slice(&[NSURL::class()]);
            let file_urls_only = NSNumber::new_bool(true);
            let file_urls_only_obj: &AnyObject = &file_urls_only;
            let options = NSDictionary::from_slices(
                &[unsafe { NSPasteboardURLReadingFileURLsOnlyKey }],
                &[file_urls_only_obj],
            );

            let Some(objects) =
                (unsafe { pasteboard.readObjectsForClasses_options(&classes, Some(&options)) })
            else {
                return Ok(OsClipboardFiles {
                    change_count,
                    paths: Vec::new(),
                });
            };

            let raw_paths = objects
                .to_vec()
                .into_iter()
                .filter_map(|obj| {
                    let url = obj.downcast_ref::<NSURL>()?;
                    resolve_file_url_path(url)
                })
                .collect();

            Ok(OsClipboardFiles {
                change_count,
                paths: normalize_read_paths(raw_paths),
            })
        })
    }

    /// OS クリップボードの現在の changeCount を軽量に取得する
    pub fn get_change_count() -> Result<i64, String> {
        autoreleasepool(|_| {
            let pasteboard = NSPasteboard::generalPasteboard();
            Ok(pasteboard.changeCount() as i64)
        })
    }

    /// OS クリップボードの内容をクリアし、クリア後の changeCount を返す
    pub fn clear_clipboard() -> Result<i64, String> {
        autoreleasepool(|_| {
            let pasteboard = NSPasteboard::generalPasteboard();
            pasteboard.clearContents();
            Ok(pasteboard.changeCount() as i64)
        })
    }

    #[cfg(test)]
    pub(super) fn roundtrip_file_url_path(path: &str) -> Option<String> {
        autoreleasepool(|_| {
            let ns_path = NSString::from_str(path);
            let url = NSURL::fileURLWithPath(&ns_path);
            resolve_file_url_path(&url)
        })
    }
}

#[cfg(not(target_os = "macos"))]
mod fallback_impl {
    use super::OsClipboardFiles;

    pub fn write_files(_paths: Vec<String>) -> Result<i64, String> {
        Err("OS クリップボードのファイル書き込みは macOS のみ対応しています".to_string())
    }

    pub fn read_files() -> Result<OsClipboardFiles, String> {
        Ok(OsClipboardFiles {
            change_count: 0,
            paths: Vec::new(),
        })
    }

    pub fn get_change_count() -> Result<i64, String> {
        Ok(0)
    }

    pub fn clear_clipboard() -> Result<i64, String> {
        Ok(0)
    }
}

/// 指定されたファイル／フォルダの絶対パス一覧を OS クリップボードへ書き込み、書き込み後の changeCount を返す
#[tauri::command]
pub fn write_files_to_clipboard(paths: Vec<String>) -> Result<i64, String> {
    #[cfg(target_os = "macos")]
    {
        macos_impl::write_files(paths)
    }
    #[cfg(not(target_os = "macos"))]
    {
        fallback_impl::write_files(paths)
    }
}

/// 現在の changeCount と OS クリップボードに含まれるファイル／フォルダの POSIX 絶対パス一覧を返す
#[tauri::command]
pub fn read_files_from_clipboard() -> Result<OsClipboardFiles, String> {
    #[cfg(target_os = "macos")]
    {
        macos_impl::read_files()
    }
    #[cfg(not(target_os = "macos"))]
    {
        fallback_impl::read_files()
    }
}

/// 現在の OS クリップボードの changeCount のみを返す
#[tauri::command]
pub fn get_clipboard_change_count() -> Result<i64, String> {
    #[cfg(target_os = "macos")]
    {
        macos_impl::get_change_count()
    }
    #[cfg(not(target_os = "macos"))]
    {
        fallback_impl::get_change_count()
    }
}

/// OS クリップボードの内容をクリアし、クリア後の changeCount を返す
#[tauri::command]
pub fn clear_os_clipboard() -> Result<i64, String> {
    #[cfg(target_os = "macos")]
    {
        macos_impl::clear_clipboard()
    }
    #[cfg(not(target_os = "macos"))]
    {
        fallback_impl::clear_clipboard()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_and_dedup_paths_keeps_order_and_japanese_spaces() {
        let input = vec![
            "/tmp/テスト フォルダ/議事録 (案).txt".to_string(),
            "/tmp/a&b#c.md".to_string(),
            "/tmp/テスト フォルダ/議事録 (案).txt".to_string(),
            "".to_string(),
        ];

        let Ok(result) = validate_and_dedup_paths(input) else {
            panic!("有効な絶対パス一覧の検証に失敗しました");
        };

        assert_eq!(
            result,
            vec![
                PathBuf::from("/tmp/テスト フォルダ/議事録 (案).txt"),
                PathBuf::from("/tmp/a&b#c.md"),
            ]
        );
    }

    #[test]
    fn validate_and_dedup_paths_rejects_relative_and_empty_inputs() {
        let relative = validate_and_dedup_paths(vec!["relative/file.txt".to_string()]);
        assert!(relative.is_err());

        let empty = validate_and_dedup_paths(vec!["".to_string()]);
        assert!(empty.is_err());
    }

    #[test]
    fn normalize_read_paths_filters_unresolved_and_dedups() {
        let input = vec![
            "/.file/id=6571367.12345".to_string(),
            "relative/path.txt".to_string(),
            "".to_string(),
            "/Users/test/ドキュメント/資料 01.pdf".to_string(),
            "/Users/test/ドキュメント/資料 01.pdf".to_string(),
            "/Users/test/photo+100%.png".to_string(),
        ];

        let result = normalize_read_paths(input);
        assert_eq!(
            result,
            vec![
                "/Users/test/ドキュメント/資料 01.pdf".to_string(),
                "/Users/test/photo+100%.png".to_string(),
            ]
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn nsurl_roundtrip_preserves_unicode_spaces_and_symbols() {
        let original = "/tmp/日本語 テスト/資料 #1 (100%) & メモ.txt";
        let resolved = macos_impl::roundtrip_file_url_path(original);
        assert_eq!(resolved.as_deref(), Some(original));

        // 濁点・半濁点を含むパスは macOS の Foundation 仕様により NFD に変換され得るが、パーセントエンコードは残らない
        let voiced = "/tmp/テスト フォルダ/サンプル.txt";
        let Some(voiced_resolved) = macos_impl::roundtrip_file_url_path(voiced) else {
            panic!("濁点・半濁点を含むファイル URL の解決に失敗しました");
        };
        assert!(!voiced_resolved.contains("%20"));
        assert!(!voiced_resolved.contains("%E3"));
        assert!(voiced_resolved.starts_with("/tmp/"));
        assert!(voiced_resolved.ends_with(".txt"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn get_clipboard_change_count_succeeds_without_mutating_pasteboard() {
        let count = get_clipboard_change_count();
        assert!(count.is_ok());
    }
}
