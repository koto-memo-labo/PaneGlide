use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use tauri::Emitter;

/// ファイルシステム変更検知時にフロントエンドへ送信するイベント名
pub const FS_CHANGED_EVENT: &str = "fs-changed";

/// 連続イベントをまとめるデバウンス時間
const DEBOUNCE_DURATION: Duration = Duration::from_millis(280);

/// フロントエンドへ送信するファイルシステム変更イベントのペイロード（TypeScript側 FsChangedPayload と一致）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FsChangedPayload {
    pub changed_dirs: Vec<String>,
    pub removed_dirs: Vec<String>,
}

/// 論理的なディレクトリ監視ターゲット情報
#[derive(Debug, Clone)]
struct WatchedTarget {
    /// フロントエンドから指定された正規化済み表示パス
    display_path: String,
    /// 実監視・照合に用いる正規化済み PathBuf（canonicalize 解決済み）
    canonical_path: PathBuf,
    /// macOS FSEvents 等で自身の削除・移動を検知するための親ディレクトリ
    parent_path: Option<PathBuf>,
}

/// ウォッチャースレッドと Tauri コマンド間で共有する内部状態
struct WatcherShared {
    /// canonical パス -> 論理ターゲット情報
    targets: HashMap<PathBuf, WatchedTarget>,
    /// 実際に OS ウォッチャーへ登録しているパス集合（本体＋補助親パス）
    os_watched_paths: HashSet<PathBuf>,
    /// 次回フラッシュ予定のダーティ監視ターゲット（canonical パス）
    dirty_targets: HashSet<PathBuf>,
    /// 最後にイベントを受信した時刻
    last_event_at: Option<Instant>,
    /// スレッド終了要求フラグ
    shutdown: bool,
}

impl WatcherShared {
    fn new() -> Self {
        Self {
            targets: HashMap::new(),
            os_watched_paths: HashSet::new(),
            dirty_targets: HashSet::new(),
            last_event_at: None,
            shutdown: false,
        }
    }
}

/// 送信コールバック型（テスト差し替え用）
type EmitFn = Arc<dyn Fn(FsChangedPayload) + Send + Sync>;

/// ファイルシステム監視の状態を Tauri State として管理する構造体
pub struct FileWatcherState {
    shared: Arc<(Mutex<WatcherShared>, Condvar)>,
    watcher: Mutex<Option<RecommendedWatcher>>,
    emit_fn: Arc<Mutex<Option<EmitFn>>>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl FileWatcherState {
    /// 監視状態とデバウンス用ワーカースレッドを初期化する
    pub fn new() -> Self {
        let shared = Arc::new((Mutex::new(WatcherShared::new()), Condvar::new()));
        let emit_fn: Arc<Mutex<Option<EmitFn>>> = Arc::new(Mutex::new(None));

        let worker_shared = Arc::clone(&shared);
        let worker_emit = Arc::clone(&emit_fn);
        let handle = thread::spawn(move || {
            debounce_worker_loop(&worker_shared, &worker_emit);
        });

        Self {
            shared,
            watcher: Mutex::new(None),
            emit_fn,
            worker: Mutex::new(Some(handle)),
        }
    }

    /// テスト用コールバックを差し替えてインスタンスを生成する
    #[cfg(test)]
    fn with_emit_callback(callback: EmitFn) -> Self {
        let shared = Arc::new((Mutex::new(WatcherShared::new()), Condvar::new()));
        let emit_fn: Arc<Mutex<Option<EmitFn>>> = Arc::new(Mutex::new(Some(callback)));

        let worker_shared = Arc::clone(&shared);
        let worker_emit = Arc::clone(&emit_fn);
        let handle = thread::spawn(move || {
            debounce_worker_loop(&worker_shared, &worker_emit);
        });

        Self {
            shared,
            watcher: Mutex::new(None),
            emit_fn,
            worker: Mutex::new(Some(handle)),
        }
    }
}

impl Drop for FileWatcherState {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.watcher.lock() {
            *guard = None;
        }
        let (lock, cvar) = &*self.shared;
        if let Ok(mut shared) = lock.lock() {
            shared.shutdown = true;
            cvar.notify_all();
        }
        if let Ok(mut worker_guard) = self.worker.lock()
            && let Some(handle) = worker_guard.take()
        {
            let _ = handle.join();
        }
    }
}

/// パスの冗長な区切り・`.`・`..` を純粋に字句正規化する（絶対パス専用）
fn lexically_normalize_path(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::RootDir => normalized.push(component.as_os_str()),
            Component::Prefix(prefix) => normalized.push(prefix.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                let can_pop = normalized
                    .components()
                    .next_back()
                    .is_some_and(|last| matches!(last, Component::Normal(_)));
                if can_pop {
                    normalized.pop();
                }
            }
            Component::Normal(part) => normalized.push(part),
        }
    }
    if normalized.as_os_str().is_empty() {
        PathBuf::from("/")
    } else {
        normalized
    }
}

/// 表示用パス文字列へ正規化する（末尾スラッシュ除去・ルート `/` 保持）
fn format_display_path(path: &Path) -> String {
    let normalized = lexically_normalize_path(path);
    normalized.to_string_lossy().into_owned()
}

/// 実在解決（canonicalize）と字句正規化を組み合わせて照合用 PathBuf を得る
fn resolve_canonical_path(path: &Path) -> PathBuf {
    let lexical = lexically_normalize_path(path);
    match fs::canonicalize(&lexical) {
        Ok(canonical) => lexically_normalize_path(&canonical),
        Err(_) => {
            if let Some(parent) = lexical.parent()
                && let Some(name) = lexical.file_name()
                && let Ok(canon_parent) = fs::canonicalize(parent)
            {
                return lexically_normalize_path(&canon_parent.join(name));
            }
            lexical
        }
    }
}

/// 入力パス文字列一覧を検証・正規化・重複排除して論理ターゲット一覧を構築する
fn normalize_watch_targets(paths: Vec<String>) -> Result<Vec<WatchedTarget>, String> {
    let mut seen_canonical = HashSet::new();
    let mut targets = Vec::new();

    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let raw_buf = PathBuf::from(trimmed);
        if !raw_buf.is_absolute() {
            return Err(format!("絶対パスを指定してください: {trimmed}"));
        }

        let display_path = format_display_path(&raw_buf);
        let canonical_path = resolve_canonical_path(&raw_buf);
        if !seen_canonical.insert(canonical_path.clone()) {
            continue;
        }

        let parent_path = canonical_path
            .parent()
            .map(lexically_normalize_path)
            .filter(|parent| parent != &canonical_path);

        targets.push(WatchedTarget {
            display_path,
            canonical_path,
            parent_path,
        });
    }

    Ok(targets)
}

/// 論理ターゲット一覧から OS ウォッチャーに実際に登録すべきパス集合（本体＋親）を求める
fn collect_required_os_paths(targets: &HashMap<PathBuf, WatchedTarget>) -> HashSet<PathBuf> {
    let mut required = HashSet::new();
    for target in targets.values() {
        required.insert(target.canonical_path.clone());
        if let Some(parent) = &target.parent_path {
            required.insert(parent.clone());
        }
    }
    required
}

/// 現在の OS 監視パス集合と必要集合の差分（unwatch 対象、本体 watch 対象、補助親 watch 対象）を算出する
fn compute_os_watch_diff(
    current: &HashSet<PathBuf>,
    targets: &HashMap<PathBuf, WatchedTarget>,
) -> (Vec<PathBuf>, Vec<PathBuf>, Vec<PathBuf>) {
    let required = collect_required_os_paths(targets);
    let to_unwatch: Vec<PathBuf> = current.difference(&required).cloned().collect();

    let mut primary_to_watch = Vec::new();
    let mut aux_to_watch = Vec::new();
    for path in required.difference(current) {
        if targets.contains_key(path) {
            primary_to_watch.push(path.clone());
        } else {
            aux_to_watch.push(path.clone());
        }
    }

    (to_unwatch, primary_to_watch, aux_to_watch)
}

/// notify イベントから再確認が必要になった監視ターゲットを判定する
fn collect_affected_targets(event: &Event, targets: &HashMap<PathBuf, WatchedTarget>) -> Vec<PathBuf> {
    if matches!(event.kind, EventKind::Access(_)) || targets.is_empty() {
        return Vec::new();
    }

    if event.need_rescan() {
        return targets.keys().cloned().collect();
    }

    let mut affected = HashSet::new();
    for raw_path in &event.paths {
        let normalized_event_path = resolve_canonical_path(raw_path);

        // 1. 監視対象ディレクトリ自身の変更・移動・削除
        if targets.contains_key(&normalized_event_path) {
            affected.insert(normalized_event_path.clone());
        }

        // 2. 監視対象ディレクトリ直下のファイル／フォルダの作成・更新・リネーム・削除
        if let Some(parent) = normalized_event_path.parent() {
            let normalized_parent = lexically_normalize_path(parent);
            if targets.contains_key(&normalized_parent) {
                affected.insert(normalized_parent);
            }
        }
    }

    affected.into_iter().collect()
}

/// ダーティとなった監視ターゲットの存在確認を行い、変更済み・消失済みに分類する
fn classify_dirty_targets(
    dirty: &HashSet<PathBuf>,
    targets: &HashMap<PathBuf, WatchedTarget>,
) -> FsChangedPayload {
    let mut changed_set = BTreeSet::new();
    let mut removed_set = BTreeSet::new();

    for canonical_path in dirty {
        let Some(target) = targets.get(canonical_path) else {
            continue;
        };

        let is_existing_dir = fs::metadata(&target.canonical_path)
            .map(|meta| meta.is_dir())
            .unwrap_or(false);

        if is_existing_dir {
            changed_set.insert(target.display_path.clone());
        } else {
            removed_set.insert(target.display_path.clone());
        }
    }

    FsChangedPayload {
        changed_dirs: changed_set.into_iter().collect(),
        removed_dirs: removed_set.into_iter().collect(),
    }
}

/// notify イベントまたはエラー受信時に共有状態を更新してワーカーへ通知する
fn handle_notify_result(
    result: notify::Result<Event>,
    shared: &Arc<(Mutex<WatcherShared>, Condvar)>,
) {
    let (lock, cvar) = &**shared;
    let Ok(mut state) = lock.lock() else {
        return;
    };
    if state.shutdown || state.targets.is_empty() {
        return;
    }

    let affected = match result {
        Ok(event) => collect_affected_targets(&event, &state.targets),
        Err(_) => state.targets.keys().cloned().collect(),
    };

    if affected.is_empty() {
        return;
    }

    state.dirty_targets.extend(affected);
    state.last_event_at = Some(Instant::now());
    cvar.notify_all();
}

/// デバウンス後にまとめて存在確認とイベント送信を行うワーカーループ
fn debounce_worker_loop(
    shared: &Arc<(Mutex<WatcherShared>, Condvar)>,
    emit_fn_holder: &Arc<Mutex<Option<EmitFn>>>,
) {
    let (lock, cvar) = &**shared;

    loop {
        let payload = {
            let Ok(mut state) = lock.lock() else {
                return;
            };

            loop {
                if state.shutdown {
                    return;
                }

                if state.dirty_targets.is_empty() {
                    state = match cvar.wait(state) {
                        Ok(guard) => guard,
                        Err(_) => return,
                    };
                    continue;
                }

                let now = Instant::now();
                let deadline = state
                    .last_event_at
                    .map(|last| last + DEBOUNCE_DURATION)
                    .unwrap_or(now);

                if now < deadline {
                    let wait_dur = deadline.saturating_duration_since(now);
                    state = match cvar.wait_timeout(state, wait_dur) {
                        Ok((guard, _)) => guard,
                        Err(_) => return,
                    };
                    continue;
                }

                let dirty = std::mem::take(&mut state.dirty_targets);
                state.last_event_at = None;
                break classify_dirty_targets(&dirty, &state.targets);
            }
        };

        if payload.changed_dirs.is_empty() && payload.removed_dirs.is_empty() {
            continue;
        }

        let emitter = emit_fn_holder
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().cloned());
        if let Some(emit) = emitter {
            emit(payload);
        }
    }
}

/// 必要に応じて RecommendedWatcher を初期化し、Tauri AppHandle 向け送信コールバックを設定する
fn ensure_watcher_initialized(
    state: &FileWatcherState,
    app: Option<&tauri::AppHandle>,
) -> Result<(), String> {
    if let Some(app_handle) = app
        && let Ok(mut emit_guard) = state.emit_fn.lock()
        && emit_guard.is_none()
    {
        let handle = app_handle.clone();
        *emit_guard = Some(Arc::new(move |payload| {
            let _ = handle.emit(FS_CHANGED_EVENT, payload);
        }));
    }

    let mut watcher_guard = state
        .watcher
        .lock()
        .map_err(|_| "ファイル監視状態のロック取得に失敗しました".to_string())?;

    if watcher_guard.is_none() {
        let shared = Arc::clone(&state.shared);
        let watcher = RecommendedWatcher::new(
            move |res| handle_notify_result(res, &shared),
            Config::default(),
        )
        .map_err(|err| format!("ファイルウォッチャーの初期化に失敗しました: {err}"))?;
        *watcher_guard = Some(watcher);
    }

    Ok(())
}

/// 監視対象ディレクトリ集合を差分更新する内部実装
fn set_watched_dirs_impl(
    paths: Vec<String>,
    state: &FileWatcherState,
    app: Option<&tauri::AppHandle>,
) -> Result<(), String> {
    let next_targets_vec = normalize_watch_targets(paths)?;
    let mut next_targets = HashMap::new();
    for target in next_targets_vec {
        next_targets.insert(target.canonical_path.clone(), target);
    }

    if next_targets.is_empty() {
        let mut watcher_guard = state
            .watcher
            .lock()
            .map_err(|_| "ファイル監視状態のロック取得に失敗しました".to_string())?;
        let (lock, _) = &*state.shared;
        let mut shared = lock
            .lock()
            .map_err(|_| "ファイル監視共有データのロック取得に失敗しました".to_string())?;

        if let Some(watcher) = watcher_guard.as_mut() {
            for old_path in shared.os_watched_paths.drain() {
                let _ = watcher.unwatch(&old_path);
            }
        } else {
            shared.os_watched_paths.clear();
        }
        shared.targets.clear();
        shared.dirty_targets.clear();
        shared.last_event_at = None;
        return Ok(());
    }

    ensure_watcher_initialized(state, app)?;

    let mut watcher_guard = state
        .watcher
        .lock()
        .map_err(|_| "ファイル監視状態のロック取得に失敗しました".to_string())?;
    let watcher = watcher_guard
        .as_mut()
        .ok_or_else(|| "ファイルウォッチャーが初期化されていません".to_string())?;

    let (lock, _) = &*state.shared;
    let mut shared = lock
        .lock()
        .map_err(|_| "ファイル監視共有データのロック取得に失敗しました".to_string())?;

    let (to_unwatch, primary_to_watch, aux_to_watch) =
        compute_os_watch_diff(&shared.os_watched_paths, &next_targets);

    for old_path in to_unwatch {
        let _ = watcher.unwatch(&old_path);
        shared.os_watched_paths.remove(&old_path);
    }

    for primary_path in primary_to_watch {
        if primary_path.exists() && primary_path.is_dir() {
            watcher
                .watch(&primary_path, RecursiveMode::NonRecursive)
                .map_err(|err| {
                    format!(
                        "ディレクトリの監視開始に失敗しました ({}): {err}",
                        primary_path.display()
                    )
                })?;
            shared.os_watched_paths.insert(primary_path);
        }
    }

    // 親ディレクトリの補助監視はベストエフォート（権限不足等でも本体監視を継続）
    for aux_path in aux_to_watch {
        if aux_path.exists()
            && aux_path.is_dir()
            && watcher.watch(&aux_path, RecursiveMode::NonRecursive).is_ok()
        {
            shared.os_watched_paths.insert(aux_path);
        }
    }

    shared.targets = next_targets;
    let shared_ref = &mut *shared;
    shared_ref
        .dirty_targets
        .retain(|path| shared_ref.targets.contains_key(path));
    if shared.dirty_targets.is_empty() {
        shared.last_event_at = None;
    }

    Ok(())
}

/// 監視対象ディレクトリ一覧を設定・差分更新する Tauri コマンド
#[tauri::command]
pub fn set_watched_dirs(
    paths: Vec<String>,
    state: tauri::State<'_, FileWatcherState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    set_watched_dirs_impl(paths, &state, Some(&app))
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{CreateKind, ModifyKind, RemoveKind};
    use std::fs::File;
    use std::sync::mpsc;
    use std::time::UNIX_EPOCH;

    fn setup_unique_dummy_dir(suffix: &str) -> Result<PathBuf, String> {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let base = std::env::temp_dir()
            .join("paneglide_phase10_test")
            .join(format!("{}_{}_{}", suffix, std::process::id(), nanos));
        fs::create_dir_all(&base)
            .map_err(|err| format!("テスト用ディレクトリの作成に失敗しました: {err}"))?;
        Ok(base)
    }

    #[test]
    fn normalize_watch_targets_dedupes_and_rejects_relative_paths() -> Result<(), String> {
        let base = setup_unique_dummy_dir("normalize")?;
        let dir_a = base.join("alpha");
        fs::create_dir_all(&dir_a).map_err(|err| err.to_string())?;

        let raw_with_trailing = format!("{}///", dir_a.display());
        let raw_with_dot = format!("{}/./", dir_a.display());
        let targets = normalize_watch_targets(vec![
            "".to_string(),
            raw_with_trailing,
            raw_with_dot,
            "/".to_string(),
        ])?;

        assert_eq!(targets.len(), 2);
        assert_eq!(targets[0].display_path, dir_a.to_string_lossy().into_owned());
        assert_eq!(targets[1].display_path, "/");
        assert!(targets[1].parent_path.is_none());

        let relative_err = normalize_watch_targets(vec!["relative/path".to_string()]);
        assert!(relative_err.is_err());

        Ok(())
    }

    #[test]
    fn compute_os_watch_diff_calculates_incremental_changes() -> Result<(), String> {
        let base = setup_unique_dummy_dir("diff")?;
        let dir_a = base.join("dir_a");
        let dir_b = base.join("dir_b");
        fs::create_dir_all(&dir_a).map_err(|err| err.to_string())?;
        fs::create_dir_all(&dir_b).map_err(|err| err.to_string())?;

        let canon_base = resolve_canonical_path(&base);
        let canon_a = resolve_canonical_path(&dir_a);
        let canon_b = resolve_canonical_path(&dir_b);

        let initial_targets_vec =
            normalize_watch_targets(vec![dir_a.to_string_lossy().into_owned()])?;
        let mut initial_map = HashMap::new();
        for item in initial_targets_vec {
            initial_map.insert(item.canonical_path.clone(), item);
        }

        let current = HashSet::new();
        let (unwatch1, primary1, aux1) = compute_os_watch_diff(&current, &initial_map);
        assert!(unwatch1.is_empty());
        assert_eq!(primary1, vec![canon_a.clone()]);
        assert_eq!(aux1, vec![canon_base.clone()]);

        // dir_a -> dir_b へ切替時、共通の親 canon_base は維持され dir_a のみ unwatch される
        let next_targets_vec =
            normalize_watch_targets(vec![dir_b.to_string_lossy().into_owned()])?;
        let mut next_map = HashMap::new();
        for item in next_targets_vec {
            next_map.insert(item.canonical_path.clone(), item);
        }

        let current_after_1 = collect_required_os_paths(&initial_map);
        let (unwatch2, primary2, aux2) = compute_os_watch_diff(&current_after_1, &next_map);
        assert_eq!(unwatch2, vec![canon_a]);
        assert_eq!(primary2, vec![canon_b]);
        assert!(aux2.is_empty());

        Ok(())
    }

    #[test]
    fn collect_affected_targets_matches_direct_children_and_self_only() -> Result<(), String> {
        let base = setup_unique_dummy_dir("matching")?;
        let watched = base.join("watched");
        let sibling = base.join("sibling");
        let grandchild_parent = watched.join("sub");
        fs::create_dir_all(&grandchild_parent).map_err(|err| err.to_string())?;
        fs::create_dir_all(&sibling).map_err(|err| err.to_string())?;

        let targets_vec = normalize_watch_targets(vec![watched.to_string_lossy().into_owned()])?;
        let mut targets = HashMap::new();
        for item in targets_vec {
            targets.insert(item.canonical_path.clone(), item);
        }
        let canon_watched = resolve_canonical_path(&watched);

        // 直下ファイルの変更は一致
        let direct_event = Event::new(EventKind::Create(CreateKind::File))
            .add_path(watched.join("new.txt"));
        assert_eq!(
            collect_affected_targets(&direct_event, &targets),
            vec![canon_watched.clone()]
        );

        // 監視対象自身の削除・移動は一致
        let self_event = Event::new(EventKind::Remove(RemoveKind::Folder)).add_path(watched.clone());
        assert_eq!(
            collect_affected_targets(&self_event, &targets),
            vec![canon_watched.clone()]
        );

        // 兄弟パス（親補助監視によるイベント）は無視
        let sibling_event = Event::new(EventKind::Create(CreateKind::File))
            .add_path(sibling.join("other.txt"));
        assert!(collect_affected_targets(&sibling_event, &targets).is_empty());

        // 孫階層の変更は無視（NonRecursive 方針）
        let grandchild_event = Event::new(EventKind::Modify(ModifyKind::Any))
            .add_path(grandchild_parent.join("deep.txt"));
        assert!(collect_affected_targets(&grandchild_event, &targets).is_empty());

        // Access イベントは無視
        let access_event = Event::new(EventKind::Access(notify::event::AccessKind::Any))
            .add_path(watched.join("new.txt"));
        assert!(collect_affected_targets(&access_event, &targets).is_empty());

        // Rescan フラグ時は監視対象全体を再確認
        let rescan_event = Event::new(EventKind::Any).set_flag(notify::event::Flag::Rescan);
        assert_eq!(
            collect_affected_targets(&rescan_event, &targets),
            vec![canon_watched]
        );

        Ok(())
    }

    #[test]
    fn classify_dirty_targets_separates_existing_and_removed_dirs() -> Result<(), String> {
        let base = setup_unique_dummy_dir("classify")?;
        let alive = base.join("alive");
        let missing = base.join("missing");
        fs::create_dir_all(&alive).map_err(|err| err.to_string())?;
        fs::create_dir_all(&missing).map_err(|err| err.to_string())?;

        let targets_vec = normalize_watch_targets(vec![
            alive.to_string_lossy().into_owned(),
            missing.to_string_lossy().into_owned(),
        ])?;
        let mut targets = HashMap::new();
        for item in targets_vec {
            targets.insert(item.canonical_path.clone(), item);
        }

        // 完全削除関数を使わず移動で消失を再現
        let moved_away = base.join("moved_away");
        fs::rename(&missing, &moved_away).map_err(|err| err.to_string())?;

        let dirty: HashSet<PathBuf> = targets.keys().cloned().collect();
        let payload = classify_dirty_targets(&dirty, &targets);

        assert_eq!(payload.changed_dirs, vec![alive.to_string_lossy().into_owned()]);
        assert_eq!(payload.removed_dirs, vec![missing.to_string_lossy().into_owned()]);

        Ok(())
    }

    #[test]
    fn real_watcher_debounces_changes_and_detects_moved_watched_dir() -> Result<(), String> {
        let base = setup_unique_dummy_dir("integration")?;
        let target = base.join("watched_folder");
        fs::create_dir_all(&target).map_err(|err| err.to_string())?;
        let target_str = target.to_string_lossy().into_owned();

        let (tx, rx) = mpsc::channel::<FsChangedPayload>();
        let state = FileWatcherState::with_emit_callback(Arc::new(move |payload| {
            let _ = tx.send(payload);
        }));

        set_watched_dirs_impl(vec![target_str.clone()], &state, None)?;

        // FSEvents の初期化が落ち着くまでごく短時間待機
        thread::sleep(Duration::from_millis(150));

        // 連続作成が 1 回（または少数回）のデバウンスイベントにまとまり changed_dirs に含まれること
        File::create(target.join("a.txt")).map_err(|err| err.to_string())?;
        File::create(target.join("b.txt")).map_err(|err| err.to_string())?;

        let changed_payload = rx
            .recv_timeout(Duration::from_secs(4))
            .map_err(|err| format!("changed_dirs イベントの受信に失敗しました: {err}"))?;
        assert!(
            changed_payload.changed_dirs.contains(&target_str),
            "期待した changed_dirs が含まれていません: {changed_payload:?}"
        );

        // 残余イベントを空にする
        while rx.try_recv().is_ok() {}

        // 監視対象ディレクトリ自身を移動（消失）した際に removed_dirs が通知されること
        let relocated = base.join("relocated_folder");
        fs::rename(&target, &relocated).map_err(|err| err.to_string())?;

        let deadline = Instant::now() + Duration::from_secs(4);
        let mut detected_removed = false;
        while Instant::now() < deadline {
            let remain = deadline.saturating_duration_since(Instant::now());
            match rx.recv_timeout(remain) {
                Ok(payload) => {
                    if payload.removed_dirs.contains(&target_str) {
                        detected_removed = true;
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        assert!(
            detected_removed,
            "監視ディレクトリの移動時に removed_dirs が通知されませんでした"
        );

        set_watched_dirs_impl(Vec::new(), &state, None)?;
        Ok(())
    }
}
