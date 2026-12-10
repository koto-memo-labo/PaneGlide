use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::UNIX_EPOCH;

/// ファイルおよびフォルダの1エントリを表す構造体
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub modified: Option<u64>,
    pub is_dir: bool,
    pub is_hidden: bool,
}

/// ディレクトリ一覧取得の結果を表す構造体
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DirectoryListing {
    pub current_path: String,
    pub parent_path: Option<String>,
    pub entries: Vec<FileEntry>,
}

/// サイドバーのクイックアクセス項目を表す構造体
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuickAccessItem {
    pub id: String,
    pub name: String,
    pub path: String,
}

/// フォルダツリー用のサブディレクトリ項目を表す構造体
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubdirectoryEntry {
    pub name: String,
    pub path: String,
    pub has_subdirectories: bool,
}

/// 子フォルダ有無の事前判定で走査する最大エントリ数
const MAX_SUBDIR_PROBE_ENTRIES: usize = 1000;

/// 指定ディレクトリ直下に非隠しサブフォルダが1件以上あるか軽量判定する（上限到達時は安全側で true）
fn has_non_hidden_subdirectory_with_limit(dir: &Path, max_entries: usize) -> bool {
    let Ok(read_dir) = fs::read_dir(dir) else {
        return false;
    };

    let mut inspected: usize = 0;
    for entry_result in read_dir {
        if inspected >= max_entries {
            return true;
        }
        inspected += 1;

        let Ok(entry) = entry_result else {
            continue;
        };

        let name = entry.file_name();
        if name.to_string_lossy().starts_with('.') {
            continue;
        }

        match entry.file_type() {
            Ok(ft) if ft.is_dir() => return true,
            Ok(ft) if ft.is_file() => continue,
            _ => {
                let entry_path = entry.path();
                if fs::metadata(&entry_path).is_ok_and(|meta| meta.is_dir()) {
                    return true;
                }
            }
        }
    }

    false
}

/// 指定ディレクトリ直下に非隠しサブフォルダが1件以上あるか判定する
fn has_non_hidden_subdirectory(dir: &Path) -> bool {
    has_non_hidden_subdirectory_with_limit(dir, MAX_SUBDIR_PROBE_ENTRIES)
}

/// 入力されたパス文字列を正規化（チルダ展開含む）して PathBuf に変換する
pub(crate) fn expand_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("パスが空です".to_string());
    }

    if trimmed == "~" {
        let home = std::env::var("HOME")
            .map_err(|_| "ホームディレクトリの環境変数 HOME を取得できませんでした".to_string())?;
        return Ok(PathBuf::from(home));
    }

    if let Some(rest) = trimmed.strip_prefix("~/") {
        let home = std::env::var("HOME")
            .map_err(|_| "ホームディレクトリの環境変数 HOME を取得できませんでした".to_string())?;
        let mut path = PathBuf::from(home);
        if !rest.is_empty() {
            path.push(rest);
        }
        return Ok(path);
    }

    Ok(PathBuf::from(trimmed))
}

/// ユーザーのホームディレクトリパスを取得する
#[tauri::command]
pub fn get_home_dir() -> Result<String, String> {
    let home = std::env::var("HOME")
        .map_err(|_| "ホームディレクトリの環境変数 HOME を取得できませんでした".to_string())?;
    let home_path = PathBuf::from(home);

    if !home_path.exists() || !home_path.is_dir() {
        return Err("ホームディレクトリが見つかりません".to_string());
    }

    Ok(home_path.to_string_lossy().into_owned())
}

/// サイドバーに表示するクイックアクセス項目一覧を取得する
#[tauri::command]
pub fn get_quick_access() -> Result<Vec<QuickAccessItem>, String> {
    let home = std::env::var("HOME")
        .map_err(|_| "ホームディレクトリの環境変数 HOME を取得できませんでした".to_string())?;
    let home_path = PathBuf::from(home);

    let candidates = [
        ("home", "ホーム", home_path.clone()),
        ("desktop", "デスクトップ", home_path.join("Desktop")),
        ("downloads", "ダウンロード", home_path.join("Downloads")),
        ("documents", "書類", home_path.join("Documents")),
        ("applications", "アプリケーション", PathBuf::from("/Applications")),
    ];

    let mut items = Vec::new();
    for (id, name, candidate) in candidates {
        if candidate.exists() && candidate.is_dir() {
            let resolved = fs::canonicalize(&candidate).unwrap_or(candidate);
            items.push(QuickAccessItem {
                id: id.to_string(),
                name: name.to_string(),
                path: resolved.to_string_lossy().into_owned(),
            });
        }
    }

    Ok(items)
}

/// 指定ディレクトリ直下の隠しフォルダを除くサブフォルダ一覧を取得する（同期実装）
fn list_subdirectories_impl(path: String) -> Result<Vec<SubdirectoryEntry>, String> {
    let target = expand_path(&path)?;

    if !target.exists() {
        return Err(format!("指定されたパスが存在しません: {}", target.display()));
    }
    if !target.is_dir() {
        return Err(format!(
            "指定されたパスはフォルダではありません: {}",
            target.display()
        ));
    }

    let resolved = fs::canonicalize(&target).unwrap_or(target);
    let read_dir = fs::read_dir(&resolved)
        .map_err(|err| format!("フォルダを開けませんでした ({}): {}", resolved.display(), err))?;

    let mut subdirs = Vec::new();
    for entry_result in read_dir {
        let entry = match entry_result {
            Ok(item) => item,
            Err(_) => continue,
        };

        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }

        let entry_path = entry.path();
        let metadata = match entry.metadata() {
            Ok(meta) => Some(meta),
            Err(_) => fs::symlink_metadata(&entry_path).ok(),
        };

        let is_dir = metadata.map(|meta| meta.is_dir()).unwrap_or(false);
        if !is_dir {
            continue;
        }

        let has_subdirectories = has_non_hidden_subdirectory(&entry_path);
        subdirs.push(SubdirectoryEntry {
            name,
            path: entry_path.to_string_lossy().into_owned(),
            has_subdirectories,
        });
    }

    subdirs.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.name.cmp(&b.name))
    });

    Ok(subdirs)
}

/// 指定ディレクトリ直下の隠しフォルダを除くサブフォルダ一覧を取得する
#[tauri::command]
pub async fn list_subdirectories(path: String) -> Result<Vec<SubdirectoryEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || list_subdirectories_impl(path))
        .await
        .map_err(|err| format!("サブフォルダ一覧の取得に失敗しました: {err}"))?
}

/// 指定ディレクトリのファイル・フォルダ一覧を取得する（同期実装）
fn list_directory_impl(path: String) -> Result<DirectoryListing, String> {
    let target = expand_path(&path)?;

    if !target.exists() {
        return Err(format!("指定されたパスが存在しません: {}", target.display()));
    }
    if !target.is_dir() {
        return Err(format!(
            "指定されたパスはフォルダではありません: {}",
            target.display()
        ));
    }

    let resolved = fs::canonicalize(&target).unwrap_or(target);
    let current_path = resolved.to_string_lossy().into_owned();
    let parent_path = resolved
        .parent()
        .map(|parent| parent.to_string_lossy().into_owned());

    let read_dir = fs::read_dir(&resolved)
        .map_err(|err| format!("フォルダを開けませんでした ({}): {}", resolved.display(), err))?;

    let mut entries = Vec::new();

    for entry_result in read_dir {
        let entry = match entry_result {
            Ok(item) => item,
            Err(_) => continue,
        };

        let entry_path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let is_hidden = name.starts_with('.');

        // 壊れたシンボリックリンクなどでも一覧表示が止まらないようフォールバックする
        let metadata = match entry.metadata() {
            Ok(meta) => Some(meta),
            Err(_) => fs::symlink_metadata(&entry_path).ok(),
        };

        let (is_dir, size, modified) = match metadata {
            Some(meta) => {
                let dir_flag = meta.is_dir();
                let file_size = if dir_flag { 0 } else { meta.len() };
                let modified_sec = meta
                    .modified()
                    .ok()
                    .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                    .map(|duration| duration.as_secs());
                (dir_flag, file_size, modified_sec)
            }
            None => (false, 0, None),
        };

        entries.push(FileEntry {
            name,
            path: entry_path.to_string_lossy().into_owned(),
            size,
            modified,
            is_dir,
            is_hidden,
        });
    }

    Ok(DirectoryListing {
        current_path,
        parent_path,
        entries,
    })
}

/// 指定ディレクトリのファイル・フォルダ一覧を取得する
#[tauri::command]
pub async fn list_directory(path: String) -> Result<DirectoryListing, String> {
    tauri::async_runtime::spawn_blocking(move || list_directory_impl(path))
        .await
        .map_err(|err| format!("フォルダ一覧の取得に失敗しました: {err}"))?
}

/// WebView フレーム高さと非遮蔽コンテンツ領域（contentLayoutRect）から外部ドロップ Y 座標の上端オフセット（論理 pt）を算出する
fn compute_drag_drop_y_offset(view_height: f64, layout_origin_y: f64, layout_height: f64) -> f64 {
    if !view_height.is_finite() || !layout_origin_y.is_finite() || !layout_height.is_finite() {
        return 0.0;
    }
    (view_height - (layout_origin_y + layout_height)).max(0.0)
}

#[cfg(target_os = "macos")]
fn read_drag_drop_y_offset_on_main_thread(window: &tauri::WebviewWindow) -> Result<f64, String> {
    use objc2::rc::autoreleasepool;
    use objc2_app_kit::NSWindow;

    autoreleasepool(|_| {
        let raw_window = window
            .ns_window()
            .map_err(|err| format!("ネイティブウィンドウの取得に失敗しました: {err}"))?;
        if raw_window.is_null() {
            return Err("ネイティブウィンドウのポインタが無効です".to_string());
        }
        let ns_window = unsafe { &*(raw_window.cast::<NSWindow>()) };

        // 透明タイトルバー（Overlay 等）では Web ビューポートが上端まで広がるため補正しない
        if ns_window.titlebarAppearsTransparent() {
            return Ok(0.0);
        }

        let Some(content_view) = ns_window.contentView() else {
            return Ok(0.0);
        };

        let view_frame = content_view.frame();
        let layout_rect = ns_window.contentLayoutRect();
        Ok(compute_drag_drop_y_offset(
            view_frame.size.height,
            layout_rect.origin.y,
            layout_rect.size.height,
        ))
    })
}

/// 外部ファイルドロップ座標（wry の FullSizeContentView 由来オフセット）の Y 方向補正量（論理 pt）を返す
#[tauri::command]
pub async fn get_drag_drop_y_offset(window: tauri::WebviewWindow) -> Result<f64, String> {
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        let window_for_main = window.clone();
        window
            .run_on_main_thread(move || {
                let result = read_drag_drop_y_offset_on_main_thread(&window_for_main);
                let _ = tx.send(result);
            })
            .map_err(|err| {
                format!("メインスレッドでのウィンドウオフセット取得委譲に失敗しました: {err}")
            })?;

        let result = tauri::async_runtime::spawn_blocking(move || rx.recv())
            .await
            .map_err(|err| format!("ウィンドウオフセット取得タスクの待機に失敗しました: {err}"))?
            .map_err(|err| format!("ウィンドウオフセット取得結果の受信に失敗しました: {err}"))?;

        result
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        Ok(0.0)
    }
}

#[cfg(target_os = "macos")]
fn focus_window_on_main_thread(window: &tauri::WebviewWindow) -> Result<(), String> {
    use objc2::MainThreadMarker;
    use objc2::rc::autoreleasepool;
    use objc2_app_kit::{NSApplication, NSWindow};

    autoreleasepool(|_| {
        let mtm = MainThreadMarker::new()
            .ok_or_else(|| "メインスレッド以外からウィンドウ前面化が呼ばれました".to_string())?;
        let app = NSApplication::sharedApplication(mtm);
        #[allow(deprecated)]
        app.activateIgnoringOtherApps(true);

        let raw_window = window
            .ns_window()
            .map_err(|err| format!("ネイティブウィンドウの取得に失敗しました: {err}"))?;
        if raw_window.is_null() {
            return Err("ネイティブウィンドウのポインタが無効です".to_string());
        }
        let ns_window = unsafe { &*(raw_window.cast::<NSWindow>()) };
        ns_window.makeKeyAndOrderFront(None);
        Ok(())
    })
}

/// アプリおよびウィンドウを最前面へ移動してフォーカスを取得する
#[tauri::command]
pub async fn focus_window(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        let window_for_main = window.clone();
        window
            .run_on_main_thread(move || {
                let result = focus_window_on_main_thread(&window_for_main);
                let _ = tx.send(result);
            })
            .map_err(|err| {
                format!("メインスレッドでのウィンドウ前面化委譲に失敗しました: {err}")
            })?;

        let result = tauri::async_runtime::spawn_blocking(move || rx.recv())
            .await
            .map_err(|err| format!("ウィンドウ前面化タスクの待機に失敗しました: {err}"))?
            .map_err(|err| format!("ウィンドウ前面化結果の受信に失敗しました: {err}"))?;

        result
    }

    #[cfg(not(target_os = "macos"))]
    {
        window
            .set_focus()
            .map_err(|err| format!("ウィンドウの前面化に失敗しました: {err}"))
    }
}

/// OS標準アプリで開く対象パスを検証し、正規化済み PathBuf を返す
fn validate_open_target(raw_path: &str) -> Result<PathBuf, String> {
    let target = expand_path(raw_path)?;

    if !target.exists() {
        return Err(format!("対象が見つかりません: {}", target.display()));
    }

    Ok(target)
}

/// OS標準アプリでファイル・アプリケーションバンドル・フォルダを開く
#[tauri::command]
pub fn open_file(path: String) -> Result<(), String> {
    let target = validate_open_target(&path)?;

    let status = Command::new("open")
        .arg(&target)
        .status()
        .map_err(|err| format!("ファイルを開けませんでした: {err}"))?;

    if !status.success() {
        return Err(format!(
            "アプリケーションの起動に失敗しました: {}",
            target.display()
        ));
    }

    Ok(())
}

/// ターミナルで開く対象フォルダのパスを検証し、正規化済み PathBuf を返す
fn validate_terminal_directory(raw_path: &str) -> Result<PathBuf, String> {
    let target = expand_path(raw_path)?;

    if !target.exists() {
        return Err(format!("フォルダが見つかりません: {}", target.display()));
    }
    if !target.is_dir() {
        return Err(format!(
            "指定されたパスはフォルダではありません: {}",
            target.display()
        ));
    }

    Ok(target)
}

/// 指定フォルダを macOS 標準のターミナル（Terminal.app）で開く
#[tauri::command]
pub fn open_in_terminal(path: String) -> Result<(), String> {
    let target = validate_terminal_directory(&path)?;

    #[cfg(target_os = "macos")]
    {
        let status = Command::new("open")
            .arg("-a")
            .arg("Terminal")
            .arg(&target)
            .status()
            .map_err(|err| format!("ターミナルを起動できませんでした: {err}"))?;

        if !status.success() {
            return Err(format!(
                "ターミナルの起動に失敗しました: {}",
                target.display()
            ));
        }

        Ok(())
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = target;
        Err("この OS ではターミナルで開く機能に対応していません".to_string())
    }
}

/// Finder で開く・表示する対象パスを検証し、正規化済み PathBuf を返す
fn validate_finder_target(raw_path: &str, reveal: bool) -> Result<PathBuf, String> {
    let target = expand_path(raw_path)?;

    if !target.exists() {
        if reveal {
            return Err(format!("対象が見つかりません: {}", target.display()));
        }
        return Err(format!("フォルダが見つかりません: {}", target.display()));
    }
    if !reveal && !target.is_dir() {
        return Err(format!(
            "指定されたパスはフォルダではありません: {}",
            target.display()
        ));
    }

    Ok(target)
}

/// 指定パスを macOS の Finder で開く（reveal=false）または選択状態で表示する（reveal=true）
#[tauri::command]
pub fn open_in_finder(path: String, reveal: bool) -> Result<(), String> {
    let target = validate_finder_target(&path, reveal)?;

    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("open");
        if reveal {
            cmd.arg("-R").arg(&target);
        } else {
            cmd.arg("-a").arg("Finder").arg(&target);
        }

        let status = cmd
            .status()
            .map_err(|err| format!("Finder を起動できませんでした: {err}"))?;

        if !status.success() {
            if reveal {
                return Err(format!(
                    "Finder での表示に失敗しました: {}",
                    target.display()
                ));
            }
            return Err(format!(
                "Finder での起動に失敗しました: {}",
                target.display()
            ));
        }

        Ok(())
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (target, reveal);
        Err("この OS では Finder で開く機能に対応していません".to_string())
    }
}

/// macOS のシステム警告音を再生する
#[tauri::command]
pub fn play_system_beep() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        objc2_app_kit::NSBeep();
        Ok(())
    }

    #[cfg(not(target_os = "macos"))]
    {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;

    fn setup_dummy_dir(suffix: &str) -> Result<PathBuf, String> {
        let base = std::env::temp_dir()
            .join("paneglide_phase1_test")
            .join(suffix);
        fs::create_dir_all(&base)
            .map_err(|err| format!("テスト用ディレクトリの作成に失敗しました: {err}"))?;
        Ok(base)
    }

    #[test]
    fn list_directory_returns_entries_and_metadata() -> Result<(), String> {
        let base = setup_dummy_dir("basic")?;
        let sub_dir = base.join("sample_folder");
        fs::create_dir_all(&sub_dir)
            .map_err(|err| format!("サブフォルダ作成失敗: {err}"))?;

        let normal_file = base.join("note.txt");
        File::create(&normal_file).map_err(|err| format!("通常ファイル作成失敗: {err}"))?;

        let hidden_file = base.join(".secret");
        File::create(&hidden_file).map_err(|err| format!("隠しファイル作成失敗: {err}"))?;

        let listing = list_directory_impl(base.to_string_lossy().into_owned())?;
        assert!(listing.parent_path.is_some());

        let folder_entry = listing
            .entries
            .iter()
            .find(|item| item.name == "sample_folder");
        assert!(matches!(folder_entry, Some(entry) if entry.is_dir && !entry.is_hidden));

        let file_entry = listing.entries.iter().find(|item| item.name == "note.txt");
        assert!(matches!(file_entry, Some(entry) if !entry.is_dir && !entry.is_hidden));

        let hidden_entry = listing.entries.iter().find(|item| item.name == ".secret");
        assert!(matches!(hidden_entry, Some(entry) if !entry.is_dir && entry.is_hidden));

        Ok(())
    }

    #[test]
    fn list_directory_fails_on_missing_path() {
        let missing = std::env::temp_dir()
            .join("paneglide_phase1_test")
            .join("does_not_exist_99999");
        let result = list_directory_impl(missing.to_string_lossy().into_owned());
        assert!(result.is_err());
    }

    #[test]
    fn get_quick_access_returns_existing_directories() -> Result<(), String> {
        let items = get_quick_access()?;
        assert!(items.iter().any(|item| item.id == "home"));
        for item in &items {
            let path = PathBuf::from(&item.path);
            assert!(path.exists() && path.is_dir());
        }
        Ok(())
    }

    #[test]
    fn list_subdirectories_returns_only_non_hidden_sorted_dirs() -> Result<(), String> {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let base = std::env::temp_dir()
            .join("paneglide_phase3_test")
            .join(format!("subdirs_{}_{}", std::process::id(), nanos));
        fs::create_dir_all(&base)
            .map_err(|err| format!("テスト用ディレクトリの作成に失敗しました: {err}"))?;

        fs::create_dir_all(base.join("beta")).map_err(|err| err.to_string())?;
        fs::create_dir_all(base.join("Alpha")).map_err(|err| err.to_string())?;
        fs::create_dir_all(base.join(".hidden_dir")).map_err(|err| err.to_string())?;
        File::create(base.join("file.txt")).map_err(|err| err.to_string())?;

        let subdirs = list_subdirectories_impl(base.to_string_lossy().into_owned())?;
        let names: Vec<String> = subdirs.into_iter().map(|item| item.name).collect();
        assert_eq!(names, vec!["Alpha".to_string(), "beta".to_string()]);

        Ok(())
    }

    #[test]
    fn list_subdirectories_reports_has_subdirectories_accurately() -> Result<(), String> {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let base = std::env::temp_dir()
            .join("paneglide_phase12_test")
            .join(format!("has_subdirs_{}_{}", std::process::id(), nanos));
        fs::create_dir_all(&base)
            .map_err(|err| format!("テスト用ディレクトリの作成に失敗しました: {err}"))?;

        let with_child = base.join("with_child");
        fs::create_dir_all(with_child.join("nested")).map_err(|err| err.to_string())?;

        let empty_dir = base.join("empty_dir");
        fs::create_dir_all(&empty_dir).map_err(|err| err.to_string())?;

        let files_only = base.join("files_only");
        fs::create_dir_all(&files_only).map_err(|err| err.to_string())?;
        File::create(files_only.join("readme.txt")).map_err(|err| err.to_string())?;

        let hidden_dir_only = base.join("hidden_dir_only");
        fs::create_dir_all(hidden_dir_only.join(".git")).map_err(|err| err.to_string())?;

        let subdirs = list_subdirectories_impl(base.to_string_lossy().into_owned())?;
        let by_name: std::collections::HashMap<String, bool> = subdirs
            .into_iter()
            .map(|entry| (entry.name, entry.has_subdirectories))
            .collect();

        assert_eq!(by_name.get("with_child").copied(), Some(true));
        assert_eq!(by_name.get("empty_dir").copied(), Some(false));
        assert_eq!(by_name.get("files_only").copied(), Some(false));
        assert_eq!(by_name.get("hidden_dir_only").copied(), Some(false));

        Ok(())
    }

    #[test]
    fn has_non_hidden_subdirectory_handles_missing_and_scan_limit() -> Result<(), String> {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let base = std::env::temp_dir()
            .join("paneglide_phase12_test")
            .join(format!("limit_{}_{}", std::process::id(), nanos));
        fs::create_dir_all(&base)
            .map_err(|err| format!("テスト用ディレクトリの作成に失敗しました: {err}"))?;

        let missing = base.join("does_not_exist");
        assert!(!has_non_hidden_subdirectory(&missing));

        for index in 0..5 {
            File::create(base.join(format!("file_{index}.txt"))).map_err(|err| err.to_string())?;
        }

        // 上限到達時は安全側に倒して true を返し、上限内なら false を返す
        assert!(has_non_hidden_subdirectory_with_limit(&base, 3));
        assert!(!has_non_hidden_subdirectory_with_limit(&base, 10));

        Ok(())
    }

    #[test]
    fn compute_drag_drop_y_offset_handles_normal_fullscreen_and_invalid_values() {
        assert_eq!(compute_drag_drop_y_offset(628.0, 0.0, 600.0), 28.0);
        assert_eq!(compute_drag_drop_y_offset(900.0, 0.0, 900.0), 0.0);
        assert_eq!(compute_drag_drop_y_offset(628.0, 10.0, 590.0), 28.0);
        assert_eq!(compute_drag_drop_y_offset(600.0, 0.0, 628.0), 0.0);
        assert_eq!(compute_drag_drop_y_offset(f64::NAN, 0.0, 600.0), 0.0);
        assert_eq!(compute_drag_drop_y_offset(628.0, 0.0, f64::INFINITY), 0.0);
    }

    #[test]
    fn validate_terminal_directory_accepts_dirs_and_rejects_invalid_paths() -> Result<(), String> {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let base = std::env::temp_dir()
            .join("paneglide_phase14_test")
            .join(format!("terminal_{}_{}", std::process::id(), nanos));
        fs::create_dir_all(&base)
            .map_err(|err| format!("テスト用ディレクトリの作成に失敗しました: {err}"))?;

        let sample_file = base.join("note.txt");
        File::create(&sample_file).map_err(|err| err.to_string())?;

        // 空文字・空白のみはエラー
        assert!(validate_terminal_directory("").is_err());
        assert!(validate_terminal_directory("   ").is_err());

        // 存在しないパスはエラー
        let missing = base.join("does_not_exist");
        assert!(validate_terminal_directory(&missing.to_string_lossy()).is_err());

        // ファイル指定はディレクトリでないためエラー
        assert!(validate_terminal_directory(&sample_file.to_string_lossy()).is_err());

        // 実在ディレクトリは Ok を返す
        let validated = validate_terminal_directory(&base.to_string_lossy())?;
        assert_eq!(validated, base);

        Ok(())
    }

    #[test]
    fn validate_finder_target_validates_open_and_reveal_modes() -> Result<(), String> {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let base = std::env::temp_dir()
            .join("paneglide_phase14_test")
            .join(format!("finder_{}_{}", std::process::id(), nanos));
        fs::create_dir_all(&base)
            .map_err(|err| format!("テスト用ディレクトリの作成に失敗しました: {err}"))?;

        let sample_file = base.join("sample.txt");
        File::create(&sample_file).map_err(|err| err.to_string())?;

        // 空文字・空白のみは両モードともエラー
        assert!(validate_finder_target("", false).is_err());
        assert!(validate_finder_target("   ", false).is_err());
        assert!(validate_finder_target("", true).is_err());
        assert!(validate_finder_target("   ", true).is_err());

        // 存在しないパスは両モードともエラー
        let missing = base.join("does_not_exist");
        assert!(validate_finder_target(&missing.to_string_lossy(), false).is_err());
        assert!(validate_finder_target(&missing.to_string_lossy(), true).is_err());

        // ファイル指定: reveal=false はエラー、reveal=true は許可
        let file_str = sample_file.to_string_lossy().into_owned();
        assert!(validate_finder_target(&file_str, false).is_err());
        assert_eq!(validate_finder_target(&file_str, true)?, sample_file);

        // 実在ディレクトリ指定: 両モードとも許可
        let dir_str = base.to_string_lossy().into_owned();
        assert_eq!(validate_finder_target(&dir_str, false)?, base);
        assert_eq!(validate_finder_target(&dir_str, true)?, base);

        Ok(())
    }

    #[test]
    fn validate_open_target_accepts_files_dirs_and_app_bundles() -> Result<(), String> {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let base = std::env::temp_dir()
            .join("paneglide_phase22_test")
            .join(format!("open_target_{}_{}", std::process::id(), nanos));
        fs::create_dir_all(&base)
            .map_err(|err| format!("テスト用ディレクトリの作成に失敗しました: {err}"))?;

        let sample_file = base.join("readme.txt");
        File::create(&sample_file).map_err(|err| err.to_string())?;

        let normal_dir = base.join("normal_folder");
        fs::create_dir_all(&normal_dir).map_err(|err| err.to_string())?;

        let app_bundle = base.join("Sample.app");
        fs::create_dir_all(&app_bundle).map_err(|err| err.to_string())?;

        let upper_app_bundle = base.join("Upper.APP");
        fs::create_dir_all(&upper_app_bundle).map_err(|err| err.to_string())?;

        let dot_app_only = base.join(".app");
        fs::create_dir_all(&dot_app_only).map_err(|err| err.to_string())?;

        // 空文字・空白のみはエラー
        assert!(validate_open_target("").is_err());
        assert!(validate_open_target("   ").is_err());

        // 存在しないパスはエラー
        let missing = base.join("Missing.app");
        assert!(validate_open_target(&missing.to_string_lossy()).is_err());

        // 実在ファイル・通常ディレクトリ・.app / .APP バンドル・.app 単体ディレクトリは許可
        assert_eq!(
            validate_open_target(&sample_file.to_string_lossy())?,
            sample_file
        );
        assert_eq!(
            validate_open_target(&normal_dir.to_string_lossy())?,
            normal_dir
        );
        assert_eq!(
            validate_open_target(&app_bundle.to_string_lossy())?,
            app_bundle
        );
        assert_eq!(
            validate_open_target(&upper_app_bundle.to_string_lossy())?,
            upper_app_bundle
        );
        assert_eq!(
            validate_open_target(&dot_app_only.to_string_lossy())?,
            dot_app_only
        );

        Ok(())
    }
}
