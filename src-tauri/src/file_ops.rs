use crate::commands::expand_path;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::ErrorKind;
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

/// 一括ゴミ箱移動で 1 回の `delete_all` にまとめる上限件数
const TRASH_BATCH_CHUNK_SIZE: usize = 200;

/// 用途に応じてゴミ箱移動のコンテキストを構築する（macOS は無音時に NsFileManager 方式を使用）
fn build_trash_context(silent: bool) -> trash::TrashContext {
    let mut context = trash::TrashContext::default();
    #[cfg(target_os = "macos")]
    {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        let method = if silent {
            DeleteMethod::NsFileManager
        } else {
            DeleteMethod::Finder
        };
        context.set_delete_method(method);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = silent;
    }
    context
}

/// 単一のファイルまたはフォルダをゴミ箱へ移動する
fn trash_delete(target: &Path, silent: bool) -> Result<(), trash::Error> {
    build_trash_context(silent).delete(target)
}

/// 複数のファイルまたはフォルダを一括でゴミ箱へ移動する
fn trash_delete_all(targets: &[PathBuf], silent: bool) -> Result<(), trash::Error> {
    build_trash_context(silent).delete_all(targets)
}

/// コピー・移動コマンドの処理結果を表す列挙型
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum TransferOutcome {
    Completed {
        dest_path: String,
    },
    SkippedSameDir {
        dest_path: String,
    },
    Conflict {
        name: String,
        dest_path: String,
        source_is_dir: bool,
        dest_is_dir: bool,
    },
}

/// 一括ゴミ箱移動で失敗した 1 件の詳細を表す構造体
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BatchTrashFailure {
    pub path: String,
    pub error: String,
}

/// 一括ゴミ箱移動の処理結果を表す構造体
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BatchTrashResult {
    pub trashed_paths: Vec<String>,
    pub failed: Vec<BatchTrashFailure>,
}

/// 実体またはシンボリックリンク（リンク切れ含む）が存在するか判定する
fn path_exists_or_symlink(path: &Path) -> bool {
    path.exists() || fs::symlink_metadata(path).is_ok()
}

/// エントリ名の妥当性を検証し、トリム済み文字列を返す
fn validate_entry_name(raw: &str) -> Result<&str, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("名前が空です".to_string());
    }
    if trimmed == "." || trimmed == ".." {
        return Err("無効な名前です".to_string());
    }
    if trimmed.contains('/') || trimmed.contains('\0') {
        return Err("名前に '/' またはヌル文字は使用できません".to_string());
    }
    Ok(trimmed)
}

/// コピー先・移動先ディレクトリがコピー元・移動元自身またはその配下であるか判定する
fn is_same_or_descendant(source: &Path, dest_dir: &Path) -> bool {
    let source_canon = fs::canonicalize(source).unwrap_or_else(|_| source.to_path_buf());
    let dest_canon = fs::canonicalize(dest_dir).unwrap_or_else(|_| dest_dir.to_path_buf());
    dest_canon == source_canon || dest_canon.starts_with(&source_canon)
}

/// 複製時の別名生成用にベース名と拡張子（ドット付き）を分割する
fn split_name_for_copy(name: &str, is_dir: bool) -> (&str, &str) {
    if is_dir {
        return (name, "");
    }
    match name.rfind('.') {
        Some(index) if index > 0 && index < name.len() - 1 => (&name[..index], &name[index..]),
        _ => (name, ""),
    }
}

/// 2つのディレクトリが同一の実体を指しているか判定する
fn is_same_directory(dir_a: &Path, dir_b: &Path) -> bool {
    let canon_a = fs::canonicalize(dir_a).unwrap_or_else(|_| dir_a.to_path_buf());
    let canon_b = fs::canonicalize(dir_b).unwrap_or_else(|_| dir_b.to_path_buf());
    canon_a == canon_b
}

/// 同一フォルダ内コピー時の別名パスを生成する
fn resolve_same_dir_copy_destination(
    file_name: &std::ffi::OsStr,
    dest_dir: &Path,
    is_dir: bool,
) -> Result<PathBuf, String> {
    let name_str = file_name.to_string_lossy();
    let (stem, ext) = split_name_for_copy(&name_str, is_dir);

    let first_candidate = dest_dir.join(format!("{stem} - コピー{ext}"));
    if !path_exists_or_symlink(&first_candidate) {
        return Ok(first_candidate);
    }

    for index in 2u32..=10_000 {
        let candidate = dest_dir.join(format!("{stem} - コピー ({index}){ext}"));
        if !path_exists_or_symlink(&candidate) {
            return Ok(candidate);
        }
    }

    Err("コピー先の別名を生成できませんでした".to_string())
}

/// 移動元と移動先ディレクトリが異なるデバイス（別ボリューム）上にあるか判定する
fn are_on_different_devices(source: &Path, dest_dir: &Path) -> bool {
    #[cfg(unix)]
    {
        match (fs::symlink_metadata(source), fs::metadata(dest_dir)) {
            (Ok(src_meta), Ok(dst_meta)) => src_meta.dev() != dst_meta.dev(),
            _ => false,
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (source, dest_dir);
        false
    }
}

/// fs::rename のエラーが別ボリューム間移動（EXDEV）によるものか判定する
fn is_cross_device_error(err: &std::io::Error) -> bool {
    err.kind() == std::io::ErrorKind::CrossesDevices || err.raw_os_error() == Some(18)
}

/// ゴミ箱移動の失敗理由を外部ストレージ・読み取り専用等も含め日本語で分かりやすく整形する
fn format_trash_error(target: &Path, raw_err: &str) -> String {
    let target_name = target
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| target.to_str().unwrap_or("対象項目"));
    let lower = raw_err.to_lowercase();

    if lower.contains("read-only")
        || lower.contains("erofs")
        || lower.contains("locked")
        || lower.contains("(-36)")
        || raw_err.contains("書き込み不可")
    {
        return format!(
            "「{target_name}」は読み取り専用ボリューム上にあるかロックされているため、ゴミ箱へ移動できません。"
        );
    }

    if lower.contains("network")
        || lower.contains("not supported")
        || lower.contains("unsupported")
        || lower.contains("does not support")
        || lower.contains("no trash")
        || lower.contains("(-120)")
        || lower.contains("(-8072)")
    {
        return format!(
            "「{target_name}」が置かれているネットワークドライブまたはボリュームはゴミ箱移動に対応していません。"
        );
    }

    if lower.contains("permission")
        || lower.contains("eacces")
        || lower.contains("eperm")
        || lower.contains("(-5000)")
        || raw_err.contains("権限")
    {
        return format!(
            "「{target_name}」をゴミ箱へ移動する権限がありません。アクセス権を確認してください。"
        );
    }

    if lower.contains("busy") || lower.contains("in use") || raw_err.contains("使用中") {
        return format!(
            "「{target_name}」は他のアプリケーションで使用中のため、ゴミ箱へ移動できません。"
        );
    }

    format!("ゴミ箱への移動に失敗しました ({target_name}): {raw_err}")
}

/// 上書き時に既存ファイルを必ずOSのゴミ箱へ移動する（フォルダは拒否）
fn trash_existing_file_for_overwrite(destination: &Path) -> Result<(), String> {
    if destination.is_dir() {
        return Err("フォルダの上書きは安全のため許可されていません".to_string());
    }

    if path_exists_or_symlink(destination) {
        trash_delete(destination, true).map_err(|err| {
            format!(
                "既存ファイルをゴミ箱へ移動できませんでした: {}",
                format_trash_error(destination, &err.to_string())
            )
        })?;
    }

    if path_exists_or_symlink(destination) {
        return Err("既存ファイルをゴミ箱へ移動できませんでした".to_string());
    }

    Ok(())
}

/// ファイルまたはフォルダを再帰的にコピーする
fn copy_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    let meta = fs::symlink_metadata(src)
        .map_err(|err| format!("コピー元の情報を取得できませんでした: {err}"))?;

    if meta.is_dir() {
        fs::create_dir(dst)
            .map_err(|err| format!("フォルダの作成に失敗しました ({}): {err}", dst.display()))?;

        let entries = fs::read_dir(src).map_err(|err| {
            format!(
                "フォルダの読み込みに失敗しました ({}): {err}",
                src.display()
            )
        })?;

        for entry_result in entries {
            let entry = entry_result
                .map_err(|err| format!("フォルダ内項目の読み取りに失敗しました: {err}"))?;
            let child_src = entry.path();
            let child_dst = dst.join(entry.file_name());
            copy_recursive(&child_src, &child_dst)?;
        }
        return Ok(());
    }

    fs::copy(src, dst)
        .map_err(|err| format!("ファイルのコピーに失敗しました ({}): {err}", dst.display()))?;
    Ok(())
}

/// ファイルまたはフォルダを指定ディレクトリへコピーする（同期実装）
fn copy_entry_impl(
    source_path: String,
    dest_dir: String,
    overwrite: bool,
) -> Result<TransferOutcome, String> {
    let source = expand_path(&source_path)?;
    let dest_root = expand_path(&dest_dir)?;

    if !path_exists_or_symlink(&source) {
        return Err(format!("コピー元が見つかりません: {}", source.display()));
    }
    if !dest_root.exists() || !dest_root.is_dir() {
        return Err(format!(
            "コピー先フォルダが見つかりません: {}",
            dest_root.display()
        ));
    }

    let resolved_dest_dir = fs::canonicalize(&dest_root).unwrap_or(dest_root);
    let source_is_dir = source.is_dir();

    if source_is_dir && is_same_or_descendant(&source, &resolved_dest_dir) {
        return Err("自分自身または配下のフォルダへはコピーできません".to_string());
    }

    let file_name = source
        .file_name()
        .ok_or_else(|| "コピー元のファイル名を取得できませんでした".to_string())?;

    let same_dir = source
        .parent()
        .map(|parent| is_same_directory(parent, &resolved_dest_dir))
        .unwrap_or(false);

    let destination = if same_dir {
        resolve_same_dir_copy_destination(file_name, &resolved_dest_dir, source_is_dir)?
    } else {
        let candidate = resolved_dest_dir.join(file_name);
        if path_exists_or_symlink(&candidate) {
            let dest_is_dir = candidate.is_dir();
            if !overwrite {
                return Ok(TransferOutcome::Conflict {
                    name: file_name.to_string_lossy().into_owned(),
                    dest_path: candidate.to_string_lossy().into_owned(),
                    source_is_dir,
                    dest_is_dir,
                });
            }
            if source_is_dir || dest_is_dir {
                return Err("フォルダの上書きは安全のため許可されていません".to_string());
            }
            trash_existing_file_for_overwrite(&candidate)?;
        }
        candidate
    };

    copy_recursive(&source, &destination)?;

    Ok(TransferOutcome::Completed {
        dest_path: destination.to_string_lossy().into_owned(),
    })
}

/// ファイルまたはフォルダを指定ディレクトリへコピーする
#[tauri::command]
pub async fn copy_entry(
    source_path: String,
    dest_dir: String,
    overwrite: bool,
) -> Result<TransferOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || copy_entry_impl(source_path, dest_dir, overwrite))
        .await
        .map_err(|err| format!("コピー処理の実行に失敗しました: {err}"))?
}

/// ファイルまたはフォルダを指定ディレクトリへ移動する内部実装（テスト差し替え対応）
fn move_entry_with<FRename, FTrash>(
    source_path: String,
    dest_dir: String,
    overwrite: bool,
    force_cross_device: bool,
    mut rename_fn: FRename,
    mut trash_source_fn: FTrash,
) -> Result<TransferOutcome, String>
where
    FRename: FnMut(&Path, &Path) -> std::io::Result<()>,
    FTrash: FnMut(&Path) -> Result<(), String>,
{
    let source = expand_path(&source_path)?;
    let dest_root = expand_path(&dest_dir)?;

    if !path_exists_or_symlink(&source) {
        return Err(format!("移動元が見つかりません: {}", source.display()));
    }
    if !dest_root.exists() || !dest_root.is_dir() {
        return Err(format!(
            "移動先フォルダが見つかりません: {}",
            dest_root.display()
        ));
    }

    let resolved_dest_dir = fs::canonicalize(&dest_root).unwrap_or(dest_root);

    if source
        .parent()
        .map(|parent| is_same_directory(parent, &resolved_dest_dir))
        .unwrap_or(false)
    {
        return Ok(TransferOutcome::SkippedSameDir {
            dest_path: source.to_string_lossy().into_owned(),
        });
    }

    let source_is_dir = source.is_dir();
    if source_is_dir && is_same_or_descendant(&source, &resolved_dest_dir) {
        return Err("自分自身または配下のフォルダへは移動できません".to_string());
    }

    let file_name = source
        .file_name()
        .ok_or_else(|| "移動元のファイル名を取得できませんでした".to_string())?;
    let destination = resolved_dest_dir.join(file_name);

    if path_exists_or_symlink(&destination) {
        let dest_is_dir = destination.is_dir();
        if !overwrite {
            return Ok(TransferOutcome::Conflict {
                name: file_name.to_string_lossy().into_owned(),
                dest_path: destination.to_string_lossy().into_owned(),
                source_is_dir,
                dest_is_dir,
            });
        }
        if source_is_dir || dest_is_dir {
            return Err("フォルダの上書きは安全のため許可されていません".to_string());
        }
        trash_existing_file_for_overwrite(&destination)?;
    }

    let mut use_cross_device_fallback =
        force_cross_device || are_on_different_devices(&source, &resolved_dest_dir);

    if !use_cross_device_fallback {
        match rename_fn(&source, &destination) {
            Ok(()) => {
                return Ok(TransferOutcome::Completed {
                    dest_path: destination.to_string_lossy().into_owned(),
                });
            }
            Err(err) if is_cross_device_error(&err) => {
                use_cross_device_fallback = true;
            }
            Err(err) => {
                return Err(format!("移動に失敗しました: {err}"));
            }
        }
    }

    if use_cross_device_fallback {
        // 別ボリューム間移動は安全のため再帰コピー完了後に元項目をゴミ箱へ移動する（完全削除関数不使用）
        copy_recursive(&source, &destination)?;

        if let Err(trash_err) = trash_source_fn(&source) {
            return Err(format!(
                "移動先へのコピーは完了しましたが、移動元の削除（ゴミ箱移動）に失敗しました: {trash_err}"
            ));
        }
    }

    Ok(TransferOutcome::Completed {
        dest_path: destination.to_string_lossy().into_owned(),
    })
}

/// ファイルまたはフォルダを指定ディレクトリへ移動する（同期実装）
fn move_entry_impl(
    source_path: String,
    dest_dir: String,
    overwrite: bool,
) -> Result<TransferOutcome, String> {
    move_entry_with(
        source_path,
        dest_dir,
        overwrite,
        false,
        |src, dst| fs::rename(src, dst),
        |src| trash_delete(src, true).map_err(|err| format_trash_error(src, &err.to_string())),
    )
}

/// ファイルまたはフォルダを指定ディレクトリへ移動する
#[tauri::command]
pub async fn move_entry(
    source_path: String,
    dest_dir: String,
    overwrite: bool,
) -> Result<TransferOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || move_entry_impl(source_path, dest_dir, overwrite))
        .await
        .map_err(|err| format!("移動処理の実行に失敗しました: {err}"))?
}

/// ファイルまたはフォルダの名称を変更する
#[tauri::command]
pub fn rename_entry(path: String, new_name: String) -> Result<String, String> {
    let source = expand_path(&path)?;

    if !path_exists_or_symlink(&source) {
        return Err(format!("対象が見つかりません: {}", source.display()));
    }

    let trimmed = validate_entry_name(&new_name)?;
    let current_name = source
        .file_name()
        .ok_or_else(|| "現在の名前を取得できませんでした".to_string())?
        .to_string_lossy();

    if current_name == trimmed {
        return Ok(source.to_string_lossy().into_owned());
    }

    let parent = source
        .parent()
        .ok_or_else(|| "親フォルダを取得できませんでした".to_string())?;
    let destination = parent.join(trimmed);

    // macOS の大文字・小文字非区別ファイルシステムでケースのみ変更する場合は許可する
    let is_case_only_change = current_name.to_lowercase() == trimmed.to_lowercase();
    if !is_case_only_change && path_exists_or_symlink(&destination) {
        return Err(format!("同名の項目が既に存在します: {trimmed}"));
    }

    fs::rename(&source, &destination)
        .map_err(|err| format!("名前の変更に失敗しました: {err}"))?;

    Ok(destination.to_string_lossy().into_owned())
}

/// 指定ディレクトリ配下に新しいフォルダを作成する
#[tauri::command]
pub fn create_folder(parent_dir: String, name: Option<String>) -> Result<String, String> {
    let parent = expand_path(&parent_dir)?;

    if !parent.exists() || !parent.is_dir() {
        return Err(format!(
            "作成先フォルダが見つかりません: {}",
            parent.display()
        ));
    }

    let resolved_parent = fs::canonicalize(&parent).unwrap_or(parent);

    let target = match name {
        Some(raw) => {
            let trimmed = validate_entry_name(&raw)?;
            let candidate = resolved_parent.join(trimmed);
            if path_exists_or_symlink(&candidate) {
                return Err(format!("同名の項目が既に存在します: {trimmed}"));
            }
            candidate
        }
        None => {
            let base = "新しいフォルダ";
            let first_candidate = resolved_parent.join(base);
            if !path_exists_or_symlink(&first_candidate) {
                first_candidate
            } else {
                let mut found: Option<PathBuf> = None;
                for index in 2u32..=10_000 {
                    let candidate = resolved_parent.join(format!("{base} ({index})"));
                    if !path_exists_or_symlink(&candidate) {
                        found = Some(candidate);
                        break;
                    }
                }
                found.ok_or_else(|| "新規フォルダ名を決定できませんでした".to_string())?
            }
        }
    };

    fs::create_dir(&target)
        .map_err(|err| format!("フォルダの作成に失敗しました: {err}"))?;

    Ok(target.to_string_lossy().into_owned())
}

/// 指定ディレクトリ配下に新しい空のテキストファイルを作成する
#[tauri::command]
pub fn create_text_file(parent_dir: String, name: Option<String>) -> Result<String, String> {
    let parent = expand_path(&parent_dir)?;

    if !parent.exists() || !parent.is_dir() {
        return Err(format!(
            "作成先フォルダが見つかりません: {}",
            parent.display()
        ));
    }

    let resolved_parent = fs::canonicalize(&parent).unwrap_or(parent);

    match name {
        Some(raw) => {
            let trimmed = validate_entry_name(&raw)?;
            let candidate = resolved_parent.join(trimmed);
            if path_exists_or_symlink(&candidate) {
                return Err(format!("同名の項目が既に存在します: {trimmed}"));
            }
            OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&candidate)
                .map_err(|err| {
                    if err.kind() == ErrorKind::AlreadyExists {
                        format!("同名の項目が既に存在します: {trimmed}")
                    } else {
                        format!("テキストファイルの作成に失敗しました: {err}")
                    }
                })?;
            Ok(candidate.to_string_lossy().into_owned())
        }
        None => {
            const BASE_NAME: &str = "新しいテキスト";
            const EXTENSION: &str = "txt";

            for index in 1u32..=10_000 {
                let file_name = if index == 1 {
                    format!("{BASE_NAME}.{EXTENSION}")
                } else {
                    format!("{BASE_NAME} ({index}).{EXTENSION}")
                };
                let candidate = resolved_parent.join(file_name);
                if path_exists_or_symlink(&candidate) {
                    continue;
                }
                match OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&candidate)
                {
                    Ok(_) => return Ok(candidate.to_string_lossy().into_owned()),
                    Err(err) if err.kind() == ErrorKind::AlreadyExists => continue,
                    Err(err) => {
                        return Err(format!("テキストファイルの作成に失敗しました: {err}"));
                    }
                }
            }

            Err("新規テキストファイル名を決定できませんでした".to_string())
        }
    }
}

/// ファイルまたはフォルダをOSのゴミ箱へ移動する（同期実装・完全削除しない）
fn move_to_trash_impl(path: String) -> Result<(), String> {
    let target = expand_path(&path)?;

    if !path_exists_or_symlink(&target) {
        return Err(format!("対象が見つかりません: {}", target.display()));
    }

    trash_delete(&target, false).map_err(|err| format_trash_error(&target, &err.to_string()))
}

/// ファイルまたはフォルダをOSのゴミ箱へ移動する（完全削除しない）
#[tauri::command]
pub async fn move_to_trash(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || move_to_trash_impl(path))
        .await
        .map_err(|err| format!("ゴミ箱移動処理の実行に失敗しました: {err}"))?
}

/// 有効なパス一覧をチャンク分割して一括ゴミ箱移動し、チャンク失敗時のみ個別フォールバックで切り分ける
fn execute_trash_batch_with<FBatch, FSingle>(
    valid_items: Vec<(String, PathBuf)>,
    chunk_size: usize,
    mut batch_delete: FBatch,
    mut single_delete: FSingle,
    result: &mut BatchTrashResult,
) where
    FBatch: FnMut(&[PathBuf]) -> Result<(), String>,
    FSingle: FnMut(&Path) -> Result<(), String>,
{
    let effective_chunk_size = chunk_size.max(1);
    for chunk in valid_items.chunks(effective_chunk_size) {
        let chunk_paths: Vec<PathBuf> = chunk.iter().map(|(_, target)| target.clone()).collect();
        if batch_delete(&chunk_paths).is_ok() {
            for (original_path, _) in chunk {
                result.trashed_paths.push(original_path.clone());
            }
            continue;
        }

        // チャンク一括移動に失敗した場合のみ個別処理へフォールバックし、成功分と失敗分を正確に切り分ける
        for (original_path, target) in chunk {
            if !path_exists_or_symlink(target) {
                result.trashed_paths.push(original_path.clone());
                continue;
            }
            match single_delete(target) {
                Ok(()) => result.trashed_paths.push(original_path.clone()),
                Err(error) => result.failed.push(BatchTrashFailure {
                    path: original_path.clone(),
                    error,
                }),
            }
        }
    }
}

/// 複数のファイルまたはフォルダを一括でOSのゴミ箱へ移動する（同期実装・完全削除しない）
fn move_to_trash_batch_impl(paths: Vec<String>, silent: bool) -> BatchTrashResult {
    let mut result = BatchTrashResult {
        trashed_paths: Vec::new(),
        failed: Vec::new(),
    };
    let mut seen_targets: HashSet<PathBuf> = HashSet::new();
    let mut valid_items: Vec<(String, PathBuf)> = Vec::new();

    for raw_path in paths {
        if raw_path.trim().is_empty() {
            continue;
        }

        let target = match expand_path(&raw_path) {
            Ok(path) => path,
            Err(error) => {
                result.failed.push(BatchTrashFailure {
                    path: raw_path,
                    error,
                });
                continue;
            }
        };

        let dedup_key = fs::canonicalize(&target).unwrap_or_else(|_| target.clone());
        if !seen_targets.insert(dedup_key) {
            continue;
        }

        if !path_exists_or_symlink(&target) {
            result.failed.push(BatchTrashFailure {
                path: raw_path,
                error: format!("対象が見つかりません: {}", target.display()),
            });
            continue;
        }

        valid_items.push((raw_path, target));
    }

    if valid_items.is_empty() {
        return result;
    }

    execute_trash_batch_with(
        valid_items,
        TRASH_BATCH_CHUNK_SIZE,
        |chunk_paths| {
            trash_delete_all(chunk_paths, silent)
                .map_err(|err| format!("ゴミ箱への一括移動に失敗しました: {err}"))
        },
        |target| {
            trash_delete(target, silent).map_err(|err| format_trash_error(target, &err.to_string()))
        },
        &mut result,
    );

    result
}

/// 複数のファイルまたはフォルダを一括でOSのゴミ箱へ移動する（完全削除しない）
#[tauri::command]
pub async fn move_to_trash_batch(
    paths: Vec<String>,
    silent: Option<bool>,
) -> Result<BatchTrashResult, String> {
    let is_silent = silent.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || move_to_trash_batch_impl(paths, is_silent))
        .await
        .map_err(|err| format!("一括ゴミ箱移動処理の実行に失敗しました: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn setup_unique_dummy_dir(suffix: &str) -> Result<PathBuf, String> {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir_name = format!("{suffix}_{}_{}", std::process::id(), nanos);
        let base = std::env::temp_dir()
            .join("paneglide_phase2_test")
            .join(dir_name);
        fs::create_dir_all(&base)
            .map_err(|err| format!("テスト用ディレクトリの作成に失敗しました: {err}"))?;
        Ok(base)
    }

    #[test]
    fn copy_entry_supports_files_dirs_same_dir_duplicate_and_reports_conflicts() -> Result<(), String>
    {
        let base = setup_unique_dummy_dir("copy")?;
        let src_dir = base.join("src");
        let dst_dir = base.join("dst");
        fs::create_dir_all(&src_dir).map_err(|err| err.to_string())?;
        fs::create_dir_all(&dst_dir).map_err(|err| err.to_string())?;

        // 単体ファイルを別フォルダへコピー
        let file_a = src_dir.join("memo.txt");
        fs::write(&file_a, b"hello").map_err(|err| err.to_string())?;
        let copied_file = copy_entry_impl(
            file_a.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            false,
        )?;
        match copied_file {
            TransferOutcome::Completed { dest_path } => {
                assert!(PathBuf::from(&dest_path).exists());
            }
            other => return Err(format!("予期しないコピー結果: {other:?}")),
        }

        // 別フォルダへの同名コピー（overwrite=false）は Conflict を返す
        let conflict = copy_entry_impl(
            file_a.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            false,
        )?;
        assert!(matches!(
            conflict,
            TransferOutcome::Conflict {
                ref name,
                source_is_dir: false,
                dest_is_dir: false,
                ..
            } if name == "memo.txt"
        ));

        // 同一フォルダ内へのコピーは自動別名で複製
        let dup1 = copy_entry_impl(
            file_a.to_string_lossy().into_owned(),
            src_dir.to_string_lossy().into_owned(),
            false,
        )?;
        assert!(matches!(
            dup1,
            TransferOutcome::Completed { ref dest_path } if dest_path.ends_with("memo - コピー.txt")
        ));

        let dup2 = copy_entry_impl(
            file_a.to_string_lossy().into_owned(),
            src_dir.to_string_lossy().into_owned(),
            false,
        )?;
        assert!(matches!(
            dup2,
            TransferOutcome::Completed { ref dest_path } if dest_path.ends_with("memo - コピー (2).txt")
        ));

        // サブフォルダごと再帰コピー
        let nested_src = src_dir.join("folder_a");
        fs::create_dir_all(nested_src.join("inner")).map_err(|err| err.to_string())?;
        File::create(nested_src.join("inner").join("item.dat"))
            .map_err(|err| err.to_string())?;
        let copied_dir = copy_entry_impl(
            nested_src.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            false,
        )?;
        match copied_dir {
            TransferOutcome::Completed { dest_path } => {
                assert!(PathBuf::from(&dest_path).join("inner").join("item.dat").exists());
            }
            other => return Err(format!("予期しないフォルダコピー結果: {other:?}")),
        }

        // 自分自身の配下へのコピーは拒否
        let self_copy = copy_entry_impl(
            nested_src.to_string_lossy().into_owned(),
            nested_src.join("inner").to_string_lossy().into_owned(),
            false,
        );
        assert!(self_copy.is_err());

        Ok(())
    }

    #[test]
    fn move_entry_moves_and_reports_conflicts_and_descendant_move() -> Result<(), String> {
        let base = setup_unique_dummy_dir("move")?;
        let src_dir = base.join("src");
        let dst_dir = base.join("dst");
        fs::create_dir_all(&src_dir).map_err(|err| err.to_string())?;
        fs::create_dir_all(&dst_dir).map_err(|err| err.to_string())?;

        let file_a = src_dir.join("target.txt");
        File::create(&file_a).map_err(|err| err.to_string())?;

        // 同一ディレクトリへの移動は SkippedSameDir を返す
        let same_res = move_entry_impl(
            file_a.to_string_lossy().into_owned(),
            src_dir.to_string_lossy().into_owned(),
            false,
        )?;
        match same_res {
            TransferOutcome::SkippedSameDir { dest_path } => {
                assert_eq!(
                    fs::canonicalize(&dest_path).map_err(|err| err.to_string())?,
                    fs::canonicalize(&file_a).map_err(|err| err.to_string())?
                );
            }
            other => return Err(format!("予期しない同一フォルダ移動結果: {other:?}")),
        }

        // 別ディレクトリへ移動
        let moved_res = move_entry_impl(
            file_a.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            false,
        )?;
        match moved_res {
            TransferOutcome::Completed { dest_path } => {
                assert!(!file_a.exists());
                assert!(PathBuf::from(&dest_path).exists());
            }
            other => return Err(format!("予期しない移動結果: {other:?}")),
        }

        // 移動先に同名が存在する場合（overwrite=false）は Conflict を返す
        let dup_file = src_dir.join("target.txt");
        File::create(&dup_file).map_err(|err| err.to_string())?;
        let conflict = move_entry_impl(
            dup_file.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            false,
        )?;
        assert!(matches!(
            conflict,
            TransferOutcome::Conflict {
                ref name,
                source_is_dir: false,
                dest_is_dir: false,
                ..
            } if name == "target.txt"
        ));

        // フォルダを自分自身配下へ移動しようとするとエラー
        let parent_folder = src_dir.join("parent");
        let child_folder = parent_folder.join("child");
        fs::create_dir_all(&child_folder).map_err(|err| err.to_string())?;
        let invalid_move = move_entry_impl(
            parent_folder.to_string_lossy().into_owned(),
            child_folder.to_string_lossy().into_owned(),
            false,
        );
        assert!(invalid_move.is_err());

        Ok(())
    }

    #[test]
    fn copy_and_move_overwrite_uses_trash_for_files_and_rejects_folders() -> Result<(), String> {
        let base = setup_unique_dummy_dir("overwrite")?;
        let src_dir = base.join("src");
        let dst_dir = base.join("dst");
        fs::create_dir_all(&src_dir).map_err(|err| err.to_string())?;
        fs::create_dir_all(&dst_dir).map_err(|err| err.to_string())?;

        // ファイル同士のコピー上書き
        let src_copy = src_dir.join("sample.txt");
        let dst_copy = dst_dir.join("sample.txt");
        fs::write(&src_copy, b"new-copy-content").map_err(|err| err.to_string())?;
        fs::write(&dst_copy, b"old-copy-content").map_err(|err| err.to_string())?;

        let copy_res = copy_entry_impl(
            src_copy.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            true,
        )?;
        assert!(matches!(copy_res, TransferOutcome::Completed { .. }));
        assert!(src_copy.exists());
        assert_eq!(
            fs::read(&dst_copy).map_err(|err| err.to_string())?,
            b"new-copy-content"
        );

        // ファイル同士の移動上書き
        let src_move = src_dir.join("move.txt");
        let dst_move = dst_dir.join("move.txt");
        fs::write(&src_move, b"new-move-content").map_err(|err| err.to_string())?;
        fs::write(&dst_move, b"old-move-content").map_err(|err| err.to_string())?;

        let move_res = move_entry_impl(
            src_move.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            true,
        )?;
        assert!(matches!(move_res, TransferOutcome::Completed { .. }));
        assert!(!src_move.exists());
        assert_eq!(
            fs::read(&dst_move).map_err(|err| err.to_string())?,
            b"new-move-content"
        );

        // フォルダ対フォルダの衝突: overwrite=false は Conflict、overwrite=true は拒否
        let src_folder = src_dir.join("shared_dir");
        let dst_folder = dst_dir.join("shared_dir");
        fs::create_dir_all(&src_folder).map_err(|err| err.to_string())?;
        fs::create_dir_all(&dst_folder).map_err(|err| err.to_string())?;
        fs::write(dst_folder.join("keep.txt"), b"keep").map_err(|err| err.to_string())?;

        let dir_conflict = copy_entry_impl(
            src_folder.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            false,
        )?;
        assert!(matches!(
            dir_conflict,
            TransferOutcome::Conflict {
                source_is_dir: true,
                dest_is_dir: true,
                ..
            }
        ));
        assert!(copy_entry_impl(
            src_folder.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            true,
        )
        .is_err());
        assert!(dst_folder.join("keep.txt").exists());

        // ファイル対フォルダの衝突: overwrite=false は Conflict、overwrite=true は拒否
        let src_file_vs_dir = src_dir.join("vs_dir");
        let dst_dir_vs_file = dst_dir.join("vs_dir");
        fs::write(&src_file_vs_dir, b"file").map_err(|err| err.to_string())?;
        fs::create_dir_all(&dst_dir_vs_file).map_err(|err| err.to_string())?;

        let file_vs_dir = move_entry_impl(
            src_file_vs_dir.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            false,
        )?;
        assert!(matches!(
            file_vs_dir,
            TransferOutcome::Conflict {
                source_is_dir: false,
                dest_is_dir: true,
                ..
            }
        ));
        assert!(move_entry_impl(
            src_file_vs_dir.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            true,
        )
        .is_err());
        assert!(src_file_vs_dir.exists());
        assert!(dst_dir_vs_file.is_dir());

        // フォルダ対ファイルの衝突: overwrite=false は Conflict、overwrite=true は拒否
        let src_dir_vs_file = src_dir.join("vs_file");
        let dst_file_vs_dir = dst_dir.join("vs_file");
        fs::create_dir_all(&src_dir_vs_file).map_err(|err| err.to_string())?;
        fs::write(&dst_file_vs_dir, b"keep-file").map_err(|err| err.to_string())?;

        let dir_vs_file = copy_entry_impl(
            src_dir_vs_file.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            false,
        )?;
        assert!(matches!(
            dir_vs_file,
            TransferOutcome::Conflict {
                source_is_dir: true,
                dest_is_dir: false,
                ..
            }
        ));
        assert!(copy_entry_impl(
            src_dir_vs_file.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            true,
        )
        .is_err());
        assert!(dst_file_vs_dir.is_file());

        Ok(())
    }

    #[test]
    fn rename_entry_validates_and_renames() -> Result<(), String> {
        let base = setup_unique_dummy_dir("rename")?;
        let file_a = base.join("alpha.txt");
        let file_b = base.join("beta.txt");
        File::create(&file_a).map_err(|err| err.to_string())?;
        File::create(&file_b).map_err(|err| err.to_string())?;

        // 正常リネーム
        let renamed = rename_entry(
            file_a.to_string_lossy().into_owned(),
            "gamma.txt".to_string(),
        )?;
        assert!(PathBuf::from(&renamed).exists());
        assert!(!file_a.exists());

        // 不正名エラー
        assert!(rename_entry(renamed.clone(), "   ".to_string()).is_err());
        assert!(rename_entry(renamed.clone(), "sub/name.txt".to_string()).is_err());

        // 同名衝突エラー
        assert!(rename_entry(renamed, "beta.txt".to_string()).is_err());

        Ok(())
    }

    #[test]
    fn create_folder_generates_sequential_names_and_checks_conflicts() -> Result<(), String> {
        let base = setup_unique_dummy_dir("mkdir")?;
        let base_str = base.to_string_lossy().into_owned();

        let first = create_folder(base_str.clone(), None)?;
        assert!(first.ends_with("新しいフォルダ"));
        assert!(PathBuf::from(&first).is_dir());

        let second = create_folder(base_str.clone(), None)?;
        assert!(second.ends_with("新しいフォルダ (2)"));
        assert!(PathBuf::from(&second).is_dir());

        let custom = create_folder(base_str.clone(), Some("資料".to_string()))?;
        assert!(custom.ends_with("資料"));
        assert!(create_folder(base_str, Some("資料".to_string())).is_err());

        Ok(())
    }

    #[test]
    fn create_text_file_generates_sequential_names_and_validates_parent() -> Result<(), String> {
        let base = setup_unique_dummy_dir("mktxt")?;
        let base_str = base.to_string_lossy().into_owned();

        let first = create_text_file(base_str.clone(), None)?;
        let first_path = PathBuf::from(&first);
        assert_eq!(
            first_path.file_name().and_then(|n| n.to_str()),
            Some("新しいテキスト.txt")
        );
        assert!(first_path.is_file());
        let first_meta = fs::metadata(&first_path).map_err(|err| err.to_string())?;
        assert_eq!(first_meta.len(), 0);

        // 既存ファイルへ内容を書き込み、連番作成時に上書きされないことも併せて確認する
        fs::write(&first_path, b"keep").map_err(|err| err.to_string())?;

        let second = create_text_file(base_str.clone(), None)?;
        let second_path = PathBuf::from(&second);
        assert_eq!(
            second_path.file_name().and_then(|n| n.to_str()),
            Some("新しいテキスト (2).txt")
        );
        assert!(second_path.is_file());

        let third = create_text_file(base_str.clone(), None)?;
        let third_path = PathBuf::from(&third);
        assert_eq!(
            third_path.file_name().and_then(|n| n.to_str()),
            Some("新しいテキスト (3).txt")
        );
        assert!(third_path.is_file());
        assert_eq!(
            fs::read(&first_path).map_err(|err| err.to_string())?,
            b"keep"
        );

        let custom = create_text_file(base_str.clone(), Some("メモ.txt".to_string()))?;
        assert!(custom.ends_with("メモ.txt"));
        assert!(create_text_file(base_str, Some("メモ.txt".to_string())).is_err());

        let missing_dir = base.join("does_not_exist").to_string_lossy().into_owned();
        assert!(create_text_file(missing_dir, None).is_err());
        assert!(create_text_file(first, None).is_err());

        Ok(())
    }

    #[test]
    fn move_to_trash_removes_dummy_file_via_os_trash() -> Result<(), String> {
        let base = setup_unique_dummy_dir("trash")?;
        let dummy_file = base.join("disposable_dummy.txt");
        fs::write(&dummy_file, b"trash test").map_err(|err| err.to_string())?;
        assert!(dummy_file.exists());

        move_to_trash_impl(dummy_file.to_string_lossy().into_owned())?;
        assert!(!dummy_file.exists());

        Ok(())
    }

    #[test]
    fn move_to_trash_batch_trashes_multiple_entries_and_handles_missing_and_duplicates()
    -> Result<(), String> {
        let base = setup_unique_dummy_dir("trash_batch")?;
        let file_1 = base.join("item1.txt");
        let file_2 = base.join("item2.txt");
        let folder_1 = base.join("folder1");
        let missing = base.join("does_not_exist.txt");

        fs::write(&file_1, b"one").map_err(|err| err.to_string())?;
        fs::write(&file_2, b"two").map_err(|err| err.to_string())?;
        fs::create_dir_all(&folder_1).map_err(|err| err.to_string())?;
        fs::write(folder_1.join("nested.txt"), b"nested").map_err(|err| err.to_string())?;

        let file_1_str = file_1.to_string_lossy().into_owned();
        let file_2_str = file_2.to_string_lossy().into_owned();
        let folder_1_str = folder_1.to_string_lossy().into_owned();
        let missing_str = missing.to_string_lossy().into_owned();

        let result = move_to_trash_batch_impl(
            vec![
                "".to_string(),
                file_1_str.clone(),
                file_1_str.clone(),
                file_2_str.clone(),
                folder_1_str.clone(),
                missing_str.clone(),
            ],
            false,
        );

        assert_eq!(result.trashed_paths, vec![file_1_str, file_2_str, folder_1_str]);
        assert_eq!(result.failed.len(), 1);
        assert_eq!(result.failed[0].path, missing_str);
        assert!(!file_1.exists());
        assert!(!file_2.exists());
        assert!(!folder_1.exists());

        Ok(())
    }

    #[test]
    fn move_to_trash_batch_silent_mode_trashes_multiple_entries_without_error()
    -> Result<(), String> {
        let base = setup_unique_dummy_dir("trash_batch_silent")?;
        let file_1 = base.join("silent1.txt");
        let folder_1 = base.join("silent_folder");
        let missing = base.join("missing_silent.txt");

        fs::write(&file_1, b"silent-one").map_err(|err| err.to_string())?;
        fs::create_dir_all(&folder_1).map_err(|err| err.to_string())?;
        fs::write(folder_1.join("nested.txt"), b"nested").map_err(|err| err.to_string())?;

        let file_1_str = file_1.to_string_lossy().into_owned();
        let folder_1_str = folder_1.to_string_lossy().into_owned();
        let missing_str = missing.to_string_lossy().into_owned();

        let result = move_to_trash_batch_impl(
            vec![
                file_1_str.clone(),
                file_1_str.clone(),
                folder_1_str.clone(),
                missing_str.clone(),
            ],
            true,
        );

        assert_eq!(result.trashed_paths, vec![file_1_str, folder_1_str]);
        assert_eq!(result.failed.len(), 1);
        assert_eq!(result.failed[0].path, missing_str);
        assert!(!file_1.exists());
        assert!(!folder_1.exists());

        Ok(())
    }

    #[test]
    fn trash_delete_silent_removes_dummy_file_via_os_trash() -> Result<(), String> {
        let base = setup_unique_dummy_dir("trash_silent")?;
        let dummy_file = base.join("silent_dummy.txt");
        fs::write(&dummy_file, b"silent trash test").map_err(|err| err.to_string())?;
        assert!(dummy_file.exists());

        trash_delete(&dummy_file, true).map_err(|err| err.to_string())?;
        assert!(!dummy_file.exists());

        Ok(())
    }

    #[test]
    fn execute_trash_batch_with_chunks_and_falls_back_per_item() -> Result<(), String> {
        let base = setup_unique_dummy_dir("trash_batch_fallback")?;
        let mut valid_items = Vec::new();
        for index in 1..=5 {
            let file_path = base.join(format!("dummy_{index}.txt"));
            fs::write(&file_path, b"dummy").map_err(|err| err.to_string())?;
            valid_items.push((file_path.to_string_lossy().into_owned(), file_path));
        }

        let fail_target = valid_items[2].1.clone();
        let mut chunk_sizes = Vec::new();
        let mut single_called = Vec::new();
        let mut result = BatchTrashResult {
            trashed_paths: Vec::new(),
            failed: Vec::new(),
        };

        execute_trash_batch_with(
            valid_items.clone(),
            2,
            |chunk| {
                chunk_sizes.push(chunk.len());
                if chunk.iter().any(|path| path == &fail_target) {
                    Err("チャンク一括失敗のシミュレーション".to_string())
                } else {
                    Ok(())
                }
            },
            |target| {
                single_called.push(target.to_path_buf());
                if target == fail_target {
                    Err("個別削除失敗のシミュレーション".to_string())
                } else {
                    Ok(())
                }
            },
            &mut result,
        );

        assert_eq!(chunk_sizes, vec![2, 2, 1]);
        assert_eq!(
            single_called,
            vec![valid_items[2].1.clone(), valid_items[3].1.clone()]
        );
        assert_eq!(
            result.trashed_paths,
            vec![
                valid_items[0].0.clone(),
                valid_items[1].0.clone(),
                valid_items[3].0.clone(),
                valid_items[4].0.clone(),
            ]
        );
        assert_eq!(result.failed.len(), 1);
        assert_eq!(result.failed[0].path, valid_items[2].0);
        assert!(result.failed[0].error.contains("個別削除失敗"));

        Ok(())
    }

    #[test]
    fn move_entry_cross_device_fallback_copies_file_and_dir_then_trashes_source() -> Result<(), String>
    {
        let base = setup_unique_dummy_dir("cross_device_move")?;
        let src_dir = base.join("vol_a");
        let dst_dir = base.join("vol_b");
        fs::create_dir_all(&src_dir).map_err(|err| err.to_string())?;
        fs::create_dir_all(&dst_dir).map_err(|err| err.to_string())?;

        // 単体ファイル: EXDEV 発生時に再帰コピー＋元ゴミ箱退避へフォールバックすること
        let src_file = src_dir.join("note.txt");
        fs::write(&src_file, b"cross-device-file").map_err(|err| err.to_string())?;
        let mut rename_called = false;
        let moved_file = move_entry_with(
            src_file.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            false,
            false,
            |_src, _dst| {
                rename_called = true;
                Err(std::io::Error::from_raw_os_error(18))
            },
            |src| trash_delete(src, true).map_err(|err| format_trash_error(src, &err.to_string())),
        )?;
        assert!(rename_called);
        match moved_file {
            TransferOutcome::Completed { dest_path } => {
                assert!(!src_file.exists());
                assert_eq!(
                    fs::read(&dest_path).map_err(|err| err.to_string())?,
                    b"cross-device-file"
                );
            }
            other => return Err(format!("予期しないクロスデバイス移動結果: {other:?}")),
        }

        // ネストしたフォルダ: force_cross_device=true で再帰コピー後に元フォルダがゴミ箱退避されること
        let src_folder = src_dir.join("bundle");
        fs::create_dir_all(src_folder.join("nested")).map_err(|err| err.to_string())?;
        fs::write(src_folder.join("nested").join("data.bin"), b"payload")
            .map_err(|err| err.to_string())?;

        let moved_folder = move_entry_with(
            src_folder.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            false,
            true,
            |_src, _dst| Err(std::io::Error::other("called unexpectedly")),
            |src| trash_delete(src, true).map_err(|err| format_trash_error(src, &err.to_string())),
        )?;
        match moved_folder {
            TransferOutcome::Completed { dest_path } => {
                assert!(!src_folder.exists());
                assert_eq!(
                    fs::read(PathBuf::from(&dest_path).join("nested").join("data.bin"))
                        .map_err(|err| err.to_string())?,
                    b"payload"
                );
            }
            other => return Err(format!("予期しないクロスデバイスフォルダ移動結果: {other:?}")),
        }

        Ok(())
    }

    #[test]
    fn move_entry_cross_device_overwrite_and_folder_conflict() -> Result<(), String> {
        let base = setup_unique_dummy_dir("cross_device_conflict")?;
        let src_dir = base.join("vol_a");
        let dst_dir = base.join("vol_b");
        fs::create_dir_all(&src_dir).map_err(|err| err.to_string())?;
        fs::create_dir_all(&dst_dir).map_err(|err| err.to_string())?;

        let src_file = src_dir.join("shared.txt");
        let dst_file = dst_dir.join("shared.txt");
        fs::write(&src_file, b"new-cross").map_err(|err| err.to_string())?;
        fs::write(&dst_file, b"old-cross").map_err(|err| err.to_string())?;

        // overwrite=false は Conflict を返し、両ファイルが無傷
        let conflict = move_entry_with(
            src_file.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            false,
            true,
            |_src, _dst| Ok(()),
            |src| trash_delete(src, true).map_err(|err| err.to_string()),
        )?;
        assert!(matches!(
            conflict,
            TransferOutcome::Conflict {
                ref name,
                source_is_dir: false,
                dest_is_dir: false,
                ..
            } if name == "shared.txt"
        ));
        assert!(src_file.exists());
        assert_eq!(fs::read(&dst_file).map_err(|err| err.to_string())?, b"old-cross");

        // overwrite=true で既存ファイルをゴミ箱退避したうえで上書き完了
        let overwritten = move_entry_with(
            src_file.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            true,
            true,
            |_src, _dst| Ok(()),
            |src| trash_delete(src, true).map_err(|err| err.to_string()),
        )?;
        assert!(matches!(overwritten, TransferOutcome::Completed { .. }));
        assert!(!src_file.exists());
        assert_eq!(fs::read(&dst_file).map_err(|err| err.to_string())?, b"new-cross");

        // フォルダ対フォルダの衝突は overwrite=true でも拒否される
        let src_folder = src_dir.join("dir_conflict");
        let dst_folder = dst_dir.join("dir_conflict");
        fs::create_dir_all(&src_folder).map_err(|err| err.to_string())?;
        fs::create_dir_all(&dst_folder).map_err(|err| err.to_string())?;
        fs::write(dst_folder.join("keep.txt"), b"keep").map_err(|err| err.to_string())?;

        let folder_err = move_entry_with(
            src_folder.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            true,
            true,
            |_src, _dst| Ok(()),
            |src| trash_delete(src, true).map_err(|err| err.to_string()),
        );
        assert!(folder_err.is_err());
        assert!(src_folder.exists());
        assert!(dst_folder.join("keep.txt").exists());

        Ok(())
    }

    #[test]
    fn move_entry_cross_device_reports_partial_failure_when_source_trash_fails() -> Result<(), String>
    {
        let base = setup_unique_dummy_dir("cross_device_partial")?;
        let src_dir = base.join("vol_a");
        let dst_dir = base.join("vol_b");
        fs::create_dir_all(&src_dir).map_err(|err| err.to_string())?;
        fs::create_dir_all(&dst_dir).map_err(|err| err.to_string())?;

        let src_file = src_dir.join("readonly_item.txt");
        fs::write(&src_file, b"important").map_err(|err| err.to_string())?;

        let result = move_entry_with(
            src_file.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            false,
            true,
            |_src, _dst| Ok(()),
            |src| Err(format_trash_error(src, "Read-only file system")),
        );

        let err_msg = match result {
            Ok(other) => return Err(format!("失敗を期待していましたが成功しました: {other:?}")),
            Err(err) => err,
        };
        assert!(err_msg.contains("移動先へのコピーは完了しましたが"));
        assert!(err_msg.contains("読み取り専用ボリューム"));
        assert!(dst_dir.join("readonly_item.txt").exists());
        assert!(src_file.exists());

        Ok(())
    }

    #[test]
    fn format_trash_error_returns_clear_japanese_messages() {
        let target = Path::new("/Volumes/TestVol/sample.txt");

        let readonly = format_trash_error(target, "Read-only file system (os error 30)");
        assert!(readonly.contains("sample.txt"));
        assert!(readonly.contains("読み取り専用"));

        let network = format_trash_error(target, "Volume does not support trash");
        assert!(network.contains("ネットワークドライブ"));

        let perm = format_trash_error(target, "Permission denied");
        assert!(perm.contains("権限がありません"));

        let busy = format_trash_error(target, "Resource busy");
        assert!(busy.contains("使用中"));

        let generic = format_trash_error(target, "Unexpected failure");
        assert!(generic.contains("sample.txt"));
        assert!(generic.contains("Unexpected failure"));
    }

    #[test]
    fn copy_and_move_return_exact_final_dest_path() -> Result<(), String> {
        let base = setup_unique_dummy_dir("dest_path")?;
        let src_dir = base.join("src");
        let dst_dir = base.join("dst");
        fs::create_dir_all(&src_dir).map_err(|err| err.to_string())?;
        fs::create_dir_all(&dst_dir).map_err(|err| err.to_string())?;

        let canon_src_dir = fs::canonicalize(&src_dir).unwrap_or_else(|_| src_dir.clone());
        let canon_dst_dir = fs::canonicalize(&dst_dir).unwrap_or_else(|_| dst_dir.clone());

        // 1. 通常ファイルコピー
        let sample_file = src_dir.join("sample.txt");
        fs::write(&sample_file, b"first").map_err(|err| err.to_string())?;
        let copy_res = copy_entry_impl(
            sample_file.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            false,
        )?;
        let expected_dst_sample = canon_dst_dir.join("sample.txt");
        assert_eq!(
            copy_res,
            TransferOutcome::Completed {
                dest_path: expected_dst_sample.to_string_lossy().into_owned(),
            }
        );
        assert!(expected_dst_sample.exists());

        // 2. 同一フォルダ自動連番コピー（1 回目・2 回目）
        let dup1_res = copy_entry_impl(
            sample_file.to_string_lossy().into_owned(),
            src_dir.to_string_lossy().into_owned(),
            false,
        )?;
        let expected_dup1 = canon_src_dir.join("sample - コピー.txt");
        assert_eq!(
            dup1_res,
            TransferOutcome::Completed {
                dest_path: expected_dup1.to_string_lossy().into_owned(),
            }
        );
        assert!(expected_dup1.exists());

        let dup2_res = copy_entry_impl(
            sample_file.to_string_lossy().into_owned(),
            src_dir.to_string_lossy().into_owned(),
            false,
        )?;
        let expected_dup2 = canon_src_dir.join("sample - コピー (2).txt");
        assert_eq!(
            dup2_res,
            TransferOutcome::Completed {
                dest_path: expected_dup2.to_string_lossy().into_owned(),
            }
        );
        assert!(expected_dup2.exists());

        // 3. フォルダの同一フォルダ自動連番コピー
        let src_folder = src_dir.join("folder");
        fs::create_dir_all(src_folder.join("sub")).map_err(|err| err.to_string())?;
        let folder_dup_res = copy_entry_impl(
            src_folder.to_string_lossy().into_owned(),
            src_dir.to_string_lossy().into_owned(),
            false,
        )?;
        let expected_folder_dup = canon_src_dir.join("folder - コピー");
        assert_eq!(
            folder_dup_res,
            TransferOutcome::Completed {
                dest_path: expected_folder_dup.to_string_lossy().into_owned(),
            }
        );
        assert!(expected_folder_dup.join("sub").is_dir());

        // 4. 通常移動
        let move_file = src_dir.join("move_me.txt");
        fs::write(&move_file, b"move-v1").map_err(|err| err.to_string())?;
        let move_res = move_entry_impl(
            move_file.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            false,
        )?;
        let expected_moved = canon_dst_dir.join("move_me.txt");
        assert_eq!(
            move_res,
            TransferOutcome::Completed {
                dest_path: expected_moved.to_string_lossy().into_owned(),
            }
        );
        assert!(!move_file.exists());
        assert!(expected_moved.exists());

        // 5. 上書きコピーおよび上書き移動
        fs::write(&sample_file, b"second").map_err(|err| err.to_string())?;
        let overwrite_copy_res = copy_entry_impl(
            sample_file.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            true,
        )?;
        assert_eq!(
            overwrite_copy_res,
            TransferOutcome::Completed {
                dest_path: expected_dst_sample.to_string_lossy().into_owned(),
            }
        );
        assert_eq!(
            fs::read(&expected_dst_sample).map_err(|err| err.to_string())?,
            b"second"
        );

        let overwrite_move_src = src_dir.join("move_me.txt");
        fs::write(&overwrite_move_src, b"move-v2").map_err(|err| err.to_string())?;
        let overwrite_move_res = move_entry_impl(
            overwrite_move_src.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            true,
        )?;
        assert_eq!(
            overwrite_move_res,
            TransferOutcome::Completed {
                dest_path: expected_moved.to_string_lossy().into_owned(),
            }
        );
        assert!(!overwrite_move_src.exists());
        assert_eq!(
            fs::read(&expected_moved).map_err(|err| err.to_string())?,
            b"move-v2"
        );

        // 6. クロスデバイス移動フォールバック
        let cross_file = src_dir.join("cross.txt");
        fs::write(&cross_file, b"cross-payload").map_err(|err| err.to_string())?;
        let cross_res = move_entry_with(
            cross_file.to_string_lossy().into_owned(),
            dst_dir.to_string_lossy().into_owned(),
            false,
            true,
            |_src, _dst| Err(std::io::Error::other("unexpected rename")),
            |src| trash_delete(src, true).map_err(|err| format_trash_error(src, &err.to_string())),
        )?;
        let expected_cross = canon_dst_dir.join("cross.txt");
        assert_eq!(
            cross_res,
            TransferOutcome::Completed {
                dest_path: expected_cross.to_string_lossy().into_owned(),
            }
        );
        assert!(!cross_file.exists());
        assert_eq!(
            fs::read(&expected_cross).map_err(|err| err.to_string())?,
            b"cross-payload"
        );

        Ok(())
    }
}
