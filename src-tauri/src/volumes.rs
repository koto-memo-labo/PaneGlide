use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::path::{Component, Path, PathBuf};

/// ボリューム構成変更時にフロントエンドへ送信するイベント名
pub const VOLUMES_CHANGED_EVENT: &str = "volumes-changed";

/// 外部ストレージの種別（TypeScript側 VolumeKind と一致）
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VolumeKind {
    External,
    DiskImage,
    Network,
}

/// 外部ストレージ1件分の情報（TypeScript側 VolumeInfo と一致）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VolumeInfo {
    pub name: String,
    pub path: String,
    pub kind: VolumeKind,
    pub is_ejectable: bool,
    pub volume_uuid: Option<String>,
}

/// NSURL リソースキーから抽出した未加工のボリューム属性
#[derive(Debug, Clone)]
pub(crate) struct RawVolumeAttrs {
    pub path: PathBuf,
    pub volume_name: Option<String>,
    pub is_removable: Option<bool>,
    pub is_ejectable: Option<bool>,
    pub is_internal: Option<bool>,
    pub is_local: Option<bool>,
    pub is_root_file_system: Option<bool>,
    pub is_browsable: Option<bool>,
    pub volume_uuid: Option<String>,
    pub same_dev_as_root: bool,
}

/// パスの冗長な区切り・`.`・`..` を字句正規化する（絶対パス専用）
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

/// 空でないトリム済み文字列を Option<String> に正規化する
fn normalize_non_empty_string(raw: Option<String>) -> Option<String> {
    raw.and_then(|value| {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}

/// 未加工のボリューム属性から VolumeInfo を構築する（除外対象の場合は None）
pub(crate) fn build_volume_info(attrs: RawVolumeAttrs) -> Option<VolumeInfo> {
    let normalized_path = lexically_normalize_path(&attrs.path);
    if !normalized_path.is_absolute() {
        return None;
    }

    // 起動ディスク（`/` および同一マウント・ルート FS）は一覧から除外する
    if normalized_path == Path::new("/")
        || matches!(attrs.is_root_file_system, Some(true))
        || attrs.same_dev_as_root
    {
        return None;
    }

    // ユーザー閲覧対象外のシステムボリュームは除外する
    if matches!(attrs.is_browsable, Some(false)) {
        return None;
    }

    // `/Volumes/` 配下でないローカル内蔵ボリューム（例: Preboot / VM / Data 等）は除外する
    if !normalized_path.starts_with("/Volumes")
        && matches!(attrs.is_local, Some(true))
        && matches!(attrs.is_internal, Some(true))
    {
        return None;
    }

    let kind = if matches!(attrs.is_local, Some(false)) {
        VolumeKind::Network
    } else if attrs.is_internal.is_none()
        && (matches!(attrs.is_ejectable, Some(true)) || matches!(attrs.is_removable, Some(true)))
    {
        VolumeKind::DiskImage
    } else {
        VolumeKind::External
    };

    let is_ejectable = match kind {
        VolumeKind::Network => true,
        VolumeKind::External | VolumeKind::DiskImage => {
            matches!(attrs.is_ejectable, Some(true)) || matches!(attrs.is_removable, Some(true))
        }
    };

    let path_str = normalized_path.to_str()?.to_string();
    let name = normalize_non_empty_string(attrs.volume_name)
        .or_else(|| {
            normalized_path
                .file_name()
                .and_then(|os| os.to_str())
                .map(|s| s.to_string())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| path_str.clone());

    let volume_uuid = normalize_non_empty_string(attrs.volume_uuid);

    Some(VolumeInfo {
        name,
        path: path_str,
        kind,
        is_ejectable,
        volume_uuid,
    })
}

/// 文字列を大文字小文字を区別しない自然順で比較する
fn natural_cmp_ignore_case(a: &str, b: &str) -> Ordering {
    let a_bytes = a.as_bytes();
    let b_bytes = b.as_bytes();
    let mut i = 0;
    let mut j = 0;

    while i < a_bytes.len() && j < b_bytes.len() {
        let a_is_digit = a_bytes[i].is_ascii_digit();
        let b_is_digit = b_bytes[j].is_ascii_digit();

        if a_is_digit && b_is_digit {
            let a_start = i;
            while i < a_bytes.len() && a_bytes[i].is_ascii_digit() {
                i += 1;
            }
            let b_start = j;
            while j < b_bytes.len() && b_bytes[j].is_ascii_digit() {
                j += 1;
            }

            let a_num = &a[a_start..i];
            let b_num = &b[b_start..j];
            let a_trimmed = a_num.trim_start_matches('0');
            let b_trimmed = b_num.trim_start_matches('0');

            match a_trimmed.len().cmp(&b_trimmed.len()) {
                Ordering::Equal => match a_trimmed.cmp(b_trimmed) {
                    Ordering::Equal => match a_num.len().cmp(&b_num.len()) {
                        Ordering::Equal => {}
                        non_eq => return non_eq,
                    },
                    non_eq => return non_eq,
                },
                non_eq => return non_eq,
            }
            continue;
        }

        let Some(ch_a) = a[i..].chars().next() else {
            break;
        };
        let Some(ch_b) = b[j..].chars().next() else {
            break;
        };

        let cmp = ch_a.to_lowercase().cmp(ch_b.to_lowercase());
        if cmp != Ordering::Equal {
            return cmp;
        }

        i += ch_a.len_utf8();
        j += ch_b.len_utf8();
    }

    a_bytes.len().cmp(&b_bytes.len()).then_with(|| a.cmp(b))
}

/// ボリューム一覧を種別順・名前の自然順・パス昇順で安定ソートする
pub(crate) fn sort_volumes(volumes: &mut [VolumeInfo]) {
    volumes.sort_by(|a, b| {
        a.kind
            .cmp(&b.kind)
            .then_with(|| natural_cmp_ignore_case(&a.name, &b.name))
            .then_with(|| a.path.cmp(&b.path))
    });
}

/// 取り出し対象のパスを検証し、正規化済み PathBuf を返す
pub(crate) fn validate_eject_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("取り出すボリュームのパスが指定されていません".to_string());
    }

    let raw_buf = PathBuf::from(trimmed);
    if !raw_buf.is_absolute() {
        return Err(format!("絶対パスを指定してください: {trimmed}"));
    }

    let normalized = lexically_normalize_path(&raw_buf);
    if normalized == Path::new("/") {
        return Err("起動ディスクは取り出せません".to_string());
    }

    let exists = normalized.try_exists().map_err(|err| {
        format!(
            "ボリュームの存在確認に失敗しました ({}): {err}",
            normalized.display()
        )
    })?;
    if !exists {
        return Err(format!(
            "指定されたボリュームが見つかりません（すでに取り出されている可能性があります）: {}",
            normalized.display()
        ));
    }

    Ok(normalized)
}

/// macOS のイジェクト失敗エラーを日本語の分かりやすいメッセージへ整形する
pub(crate) fn format_eject_error(
    path: &Path,
    code: isize,
    domain: &str,
    description: &str,
    failure_reason: Option<&str>,
) -> String {
    let volume_label = path
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| path.to_str().unwrap_or("選択したボリューム"));

    let combined_lower = format!(
        "{} {}",
        description.to_lowercase(),
        failure_reason.unwrap_or("").to_lowercase()
    );

    if (domain == "NSPOSIXErrorDomain" && code == 16)
        || combined_lower.contains("busy")
        || combined_lower.contains("in use")
        || combined_lower.contains("使用中")
    {
        return format!(
            "「{volume_label}」は他のアプリケーションまたはプロセスで使用中のため取り出せません。開いているファイルやターミナルを閉じてから再度お試しください。"
        );
    }

    if (domain == "NSPOSIXErrorDomain" && (code == 1 || code == 13))
        || combined_lower.contains("permission")
        || combined_lower.contains("権限")
    {
        return format!(
            "「{volume_label}」を取り出す権限がありません。アクセス権を確認してください。"
        );
    }

    if (domain == "NSPOSIXErrorDomain" && code == 2)
        || combined_lower.contains("not found")
        || combined_lower.contains("no such")
    {
        return format!(
            "「{volume_label}」が見つかりません。すでに取り出されている可能性があります。"
        );
    }

    let detail = failure_reason
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .unwrap_or_else(|| description.trim());

    if detail.is_empty() {
        format!("「{volume_label}」の取り出しに失敗しました（エラーコード: {code}）。")
    } else {
        format!("「{volume_label}」の取り出しに失敗しました: {detail}")
    }
}

#[cfg(target_os = "macos")]
mod macos_impl {
    use super::{
        RawVolumeAttrs, VOLUMES_CHANGED_EVENT, VolumeInfo, build_volume_info, format_eject_error,
        sort_volumes,
    };
    use objc2::rc::{Retained, autoreleasepool};
    use objc2::runtime::AnyObject;
    use objc2::{DeclaredClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
    use objc2_app_kit::{
        NSWorkspace, NSWorkspaceDidMountNotification, NSWorkspaceDidRenameVolumeNotification,
        NSWorkspaceDidUnmountNotification,
    };
    use objc2_foundation::{
        NSArray, NSDictionary, NSFileManager, NSNotification, NSNumber, NSObject, NSObjectProtocol,
        NSString, NSURL, NSURLResourceKey, NSURLVolumeIsBrowsableKey, NSURLVolumeIsEjectableKey,
        NSURLVolumeIsInternalKey, NSURLVolumeIsLocalKey, NSURLVolumeIsRemovableKey,
        NSURLVolumeIsRootFileSystemKey, NSURLVolumeNameKey, NSURLVolumeUUIDStringKey,
        NSVolumeEnumerationOptions,
    };
    use std::cell::RefCell;
    use std::fs;
    use std::os::unix::fs::MetadataExt;
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Condvar, Mutex};
    use std::thread::{self, JoinHandle};
    use std::time::{Duration, Instant};
    use tauri::Emitter;

    /// 連続するマウント／アンマウント通知をまとめるデバウンス時間
    const VOLUME_DEBOUNCE_DURATION: Duration = Duration::from_millis(200);

    struct VolumeNotifyShared {
        pending: bool,
        last_event_at: Option<Instant>,
        shutdown: bool,
    }

    impl VolumeNotifyShared {
        fn new() -> Self {
            Self {
                pending: false,
                last_event_at: None,
                shutdown: false,
            }
        }
    }

    struct VolumeObserverIvars {
        shared: Arc<(Mutex<VolumeNotifyShared>, Condvar)>,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[ivars = VolumeObserverIvars]
        struct PaneGlideVolumeObserver;

        unsafe impl NSObjectProtocol for PaneGlideVolumeObserver {}

        impl PaneGlideVolumeObserver {
            #[unsafe(method(handleVolumeNotification:))]
            fn handle_volume_notification(&self, _notification: &NSNotification) {
                let (lock, cvar) = &*self.ivars().shared;
                if let Ok(mut state) = lock.lock() {
                    if !state.shutdown {
                        state.pending = true;
                        state.last_event_at = Some(Instant::now());
                        cvar.notify_all();
                    }
                }
            }
        }
    );

    impl PaneGlideVolumeObserver {
        fn new(
            mtm: MainThreadMarker,
            shared: Arc<(Mutex<VolumeNotifyShared>, Condvar)>,
        ) -> Retained<Self> {
            let this = mtm
                .alloc::<Self>()
                .set_ivars(VolumeObserverIvars { shared });
            unsafe { msg_send![super(this), init] }
        }
    }

    thread_local! {
        // アプリ終了までオブザーバーの寿命をメインスレッド上で安全に保持する
        static ACTIVE_VOLUME_OBSERVER: RefCell<Option<Retained<PaneGlideVolumeObserver>>> =
            const { RefCell::new(None) };
    }

    /// メインスレッド上で NSWorkspace のボリューム通知購読を開始する
    fn start_observer_on_main_thread(
        shared: Arc<(Mutex<VolumeNotifyShared>, Condvar)>,
    ) -> Result<(), String> {
        let Some(mtm) = MainThreadMarker::new() else {
            return Err("メインスレッド外でボリューム監視の初期化が呼ばれました".to_string());
        };

        autoreleasepool(|_| {
            let workspace = NSWorkspace::sharedWorkspace();
            let center = workspace.notificationCenter();

            if let Some(prev) = ACTIVE_VOLUME_OBSERVER.with(|slot| slot.borrow_mut().take()) {
                let prev_obj: &AnyObject = &prev;
                unsafe {
                    center.removeObserver(prev_obj);
                }
            }

            let observer = PaneGlideVolumeObserver::new(mtm, shared);
            let observer_obj: &AnyObject = &observer;
            let selector = sel!(handleVolumeNotification:);

            unsafe {
                center.addObserver_selector_name_object(
                    observer_obj,
                    selector,
                    Some(NSWorkspaceDidMountNotification),
                    None,
                );
                center.addObserver_selector_name_object(
                    observer_obj,
                    selector,
                    Some(NSWorkspaceDidUnmountNotification),
                    None,
                );
                center.addObserver_selector_name_object(
                    observer_obj,
                    selector,
                    Some(NSWorkspaceDidRenameVolumeNotification),
                    None,
                );
            }

            ACTIVE_VOLUME_OBSERVER.with(|slot| {
                *slot.borrow_mut() = Some(observer);
            });
            Ok(())
        })
    }

    /// メインスレッド上で NSWorkspace のボリューム通知購読を解除する
    fn stop_observer_on_main_thread() {
        if MainThreadMarker::new().is_none() {
            return;
        }
        autoreleasepool(|_| {
            if let Some(observer) = ACTIVE_VOLUME_OBSERVER.with(|slot| slot.borrow_mut().take()) {
                let workspace = NSWorkspace::sharedWorkspace();
                let center = workspace.notificationCenter();
                let observer_obj: &AnyObject = &observer;
                unsafe {
                    center.removeObserver(observer_obj);
                }
            }
        });
    }

    /// デバウンス後にフロントエンドへボリューム変更イベントを送信するワーカーループ
    fn volume_debounce_worker_loop(
        shared: Arc<(Mutex<VolumeNotifyShared>, Condvar)>,
        app_handle: tauri::AppHandle,
    ) {
        let (lock, cvar) = &*shared;

        loop {
            {
                let Ok(mut state) = lock.lock() else {
                    return;
                };

                loop {
                    if state.shutdown {
                        return;
                    }

                    if !state.pending {
                        state = match cvar.wait(state) {
                            Ok(guard) => guard,
                            Err(_) => return,
                        };
                        continue;
                    }

                    let now = Instant::now();
                    let deadline = state
                        .last_event_at
                        .map(|last| last + VOLUME_DEBOUNCE_DURATION)
                        .unwrap_or(now);

                    if now < deadline {
                        let wait_dur = deadline.saturating_duration_since(now);
                        state = match cvar.wait_timeout(state, wait_dur) {
                            Ok((guard, _)) => guard,
                            Err(_) => return,
                        };
                        continue;
                    }

                    state.pending = false;
                    state.last_event_at = None;
                    break;
                }
            }

            let _ = app_handle.emit(VOLUMES_CHANGED_EVENT, ());
        }
    }

    /// ボリューム通知の監視状態とデバウンスワーカースレッドを管理する構造体
    pub struct VolumeWatcherState {
        shared: Arc<(Mutex<VolumeNotifyShared>, Condvar)>,
        app_handle: tauri::AppHandle,
        worker: Mutex<Option<JoinHandle<()>>>,
    }

    impl VolumeWatcherState {
        /// アプリ起動時に NSWorkspace 通知購読とデバウンススレッドを開始する
        pub fn start(app: &tauri::AppHandle) -> Result<Self, String> {
            let shared = Arc::new((Mutex::new(VolumeNotifyShared::new()), Condvar::new()));
            let worker_shared = Arc::clone(&shared);
            let worker_app = app.clone();
            let handle = thread::spawn(move || {
                volume_debounce_worker_loop(worker_shared, worker_app);
            });

            let observer_shared = Arc::clone(&shared);
            let (tx, rx) = std::sync::mpsc::channel();
            if let Err(err) = app.run_on_main_thread(move || {
                let res = start_observer_on_main_thread(observer_shared);
                let _ = tx.send(res);
            }) {
                let (lock, cvar) = &*shared;
                if let Ok(mut state) = lock.lock() {
                    state.shutdown = true;
                    cvar.notify_all();
                }
                let _ = handle.join();
                return Err(format!(
                    "ボリューム監視のメインスレッド初期化に失敗しました: {err}"
                ));
            }

            match rx.recv() {
                Ok(Ok(())) => {}
                Ok(Err(err)) => {
                    let (lock, cvar) = &*shared;
                    if let Ok(mut state) = lock.lock() {
                        state.shutdown = true;
                        cvar.notify_all();
                    }
                    let _ = handle.join();
                    return Err(err);
                }
                Err(err) => {
                    let (lock, cvar) = &*shared;
                    if let Ok(mut state) = lock.lock() {
                        state.shutdown = true;
                        cvar.notify_all();
                    }
                    let _ = handle.join();
                    return Err(format!("ボリューム監視の初期化結果受信に失敗しました: {err}"));
                }
            }

            Ok(Self {
                shared,
                app_handle: app.clone(),
                worker: Mutex::new(Some(handle)),
            })
        }
    }

    impl Drop for VolumeWatcherState {
        fn drop(&mut self) {
            let _ = self.app_handle.run_on_main_thread(|| {
                stop_observer_on_main_thread();
            });
            let (lock, cvar) = &*self.shared;
            if let Ok(mut state) = lock.lock() {
                state.shutdown = true;
                cvar.notify_all();
            }
            if let Ok(mut guard) = self.worker.lock()
                && let Some(handle) = guard.take()
            {
                let _ = handle.join();
            }
        }
    }

    /// NSDictionary から指定キーの文字列値を読み取る
    fn get_string_resource(
        dict: &NSDictionary<NSURLResourceKey, AnyObject>,
        key: &NSURLResourceKey,
    ) -> Option<String> {
        let obj = dict.objectForKey(key)?;
        let ns_str = obj.downcast_ref::<NSString>()?;
        Some(ns_str.to_string())
    }

    /// NSDictionary から指定キーの真偽値を読み取る
    fn get_bool_resource(
        dict: &NSDictionary<NSURLResourceKey, AnyObject>,
        key: &NSURLResourceKey,
    ) -> Option<bool> {
        let obj = dict.objectForKey(key)?;
        let ns_num = obj.downcast_ref::<NSNumber>()?;
        Some(ns_num.boolValue())
    }

    /// マウント中の外部ストレージ一覧を同期的に取得する
    pub fn list_volumes_sync() -> Result<Vec<VolumeInfo>, String> {
        let root_dev = fs::metadata("/").ok().map(|meta| meta.dev());

        autoreleasepool(|_| {
            let manager = NSFileManager::defaultManager();
            let keys: [&NSURLResourceKey; 8] = unsafe {
                [
                    NSURLVolumeNameKey,
                    NSURLVolumeIsRemovableKey,
                    NSURLVolumeIsEjectableKey,
                    NSURLVolumeIsInternalKey,
                    NSURLVolumeIsLocalKey,
                    NSURLVolumeUUIDStringKey,
                    NSURLVolumeIsRootFileSystemKey,
                    NSURLVolumeIsBrowsableKey,
                ]
            };
            let key_array = NSArray::from_slice(&keys);

            let Some(urls) = manager.mountedVolumeURLsIncludingResourceValuesForKeys_options(
                Some(&key_array),
                NSVolumeEnumerationOptions::SkipHiddenVolumes,
            ) else {
                return Ok(Vec::new());
            };

            let mut volumes = Vec::new();
            for url in urls.to_vec() {
                let resolved_url = url.filePathURL();
                let target_url = resolved_url.as_deref().unwrap_or(&url);
                let Some(ns_path) = target_url.path() else {
                    continue;
                };
                let path_buf = PathBuf::from(ns_path.to_string());

                let resource_dict = target_url.resourceValuesForKeys_error(&key_array).ok();
                let (
                    volume_name,
                    is_removable,
                    is_ejectable,
                    is_internal,
                    is_local,
                    is_root_file_system,
                    is_browsable,
                    volume_uuid,
                ) = match resource_dict.as_deref() {
                    Some(dict) => unsafe {
                        (
                            get_string_resource(dict, NSURLVolumeNameKey),
                            get_bool_resource(dict, NSURLVolumeIsRemovableKey),
                            get_bool_resource(dict, NSURLVolumeIsEjectableKey),
                            get_bool_resource(dict, NSURLVolumeIsInternalKey),
                            get_bool_resource(dict, NSURLVolumeIsLocalKey),
                            get_bool_resource(dict, NSURLVolumeIsRootFileSystemKey),
                            get_bool_resource(dict, NSURLVolumeIsBrowsableKey),
                            get_string_resource(dict, NSURLVolumeUUIDStringKey),
                        )
                    },
                    None => (None, None, None, None, None, None, None, None),
                };

                let same_dev_as_root = match (root_dev, fs::metadata(&path_buf).ok()) {
                    (Some(r_dev), Some(meta)) => meta.dev() == r_dev,
                    _ => false,
                };

                let attrs = RawVolumeAttrs {
                    path: path_buf,
                    volume_name,
                    is_removable,
                    is_ejectable,
                    is_internal,
                    is_local,
                    is_root_file_system,
                    is_browsable,
                    volume_uuid,
                    same_dev_as_root,
                };

                if let Some(info) = build_volume_info(attrs) {
                    volumes.push(info);
                }
            }

            sort_volumes(&mut volumes);
            Ok(volumes)
        })
    }

    /// 指定されたマウントパスのボリュームを安全に取り出す
    pub fn eject_volume_sync(path: &Path) -> Result<(), String> {
        let path_str = path
            .to_str()
            .ok_or_else(|| "UTF-8 として扱えないボリュームパスが指定されました".to_string())?;

        autoreleasepool(|_| {
            let ns_path = NSString::from_str(path_str);
            let url = NSURL::fileURLWithPath(&ns_path);
            let workspace = NSWorkspace::sharedWorkspace();

            workspace
                .unmountAndEjectDeviceAtURL_error(&url)
                .map_err(|ns_err| {
                    let code = ns_err.code();
                    let domain = ns_err.domain().to_string();
                    let description = ns_err.localizedDescription().to_string();
                    let failure_reason = ns_err
                        .localizedFailureReason()
                        .map(|reason| reason.to_string());
                    format_eject_error(
                        path,
                        code,
                        &domain,
                        &description,
                        failure_reason.as_deref(),
                    )
                })
        })
    }
}

#[cfg(not(target_os = "macos"))]
mod fallback_impl {
    use super::VolumeInfo;
    use std::path::Path;

    pub struct VolumeWatcherState;

    impl VolumeWatcherState {
        pub fn start(_app: &tauri::AppHandle) -> Result<Self, String> {
            Ok(Self)
        }
    }

    pub fn list_volumes_sync() -> Result<Vec<VolumeInfo>, String> {
        Ok(Vec::new())
    }

    pub fn eject_volume_sync(_path: &Path) -> Result<(), String> {
        Err("外部ストレージの取り出しは macOS のみ対応しています".to_string())
    }
}

#[cfg(target_os = "macos")]
pub use macos_impl::VolumeWatcherState;
#[cfg(not(target_os = "macos"))]
pub use fallback_impl::VolumeWatcherState;

/// マウント中の外部ストレージ一覧を取得する Tauri コマンド
#[tauri::command]
pub async fn list_volumes() -> Result<Vec<VolumeInfo>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        #[cfg(target_os = "macos")]
        {
            macos_impl::list_volumes_sync()
        }
        #[cfg(not(target_os = "macos"))]
        {
            fallback_impl::list_volumes_sync()
        }
    })
    .await
    .map_err(|err| format!("ボリューム一覧の取得タスクに失敗しました: {err}"))?
}

/// 指定した外部ストレージを安全に取り出す Tauri コマンド
#[tauri::command]
pub async fn eject_volume(path: String) -> Result<(), String> {
    let validated_path = validate_eject_path(&path)?;

    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            macos_impl::eject_volume_sync(&validated_path)
        }
        #[cfg(not(target_os = "macos"))]
        {
            fallback_impl::eject_volume_sync(&validated_path)
        }
    })
    .await
    .map_err(|err| format!("ボリューム取り出しタスクの実行に失敗しました: {err}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn setup_unique_dummy_dir(suffix: &str) -> Result<PathBuf, String> {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let base = std::env::temp_dir()
            .join("paneglide_volumes_test")
            .join(format!("{suffix}_{}_{}", std::process::id(), nanos));
        fs::create_dir_all(&base)
            .map_err(|err| format!("テスト用ディレクトリの作成に失敗しました: {err}"))?;
        Ok(base)
    }

    #[test]
    fn build_volume_info_classifies_external_ssd_with_removable_false_as_external() {
        // 外付け SSD / HDD で is_internal = false, is_ejectable = true, is_removable = false となるケース
        let info = build_volume_info(RawVolumeAttrs {
            path: PathBuf::from("/Volumes/MySSD"),
            volume_name: Some("MySSD".to_string()),
            is_removable: Some(false),
            is_ejectable: Some(true),
            is_internal: Some(false),
            is_local: Some(true),
            is_root_file_system: Some(false),
            is_browsable: Some(true),
            volume_uuid: Some("UUID-SSD-01".to_string()),
            same_dev_as_root: false,
        });

        assert_eq!(
            info,
            Some(VolumeInfo {
                name: "MySSD".to_string(),
                path: "/Volumes/MySSD".to_string(),
                kind: VolumeKind::External,
                is_ejectable: true,
                volume_uuid: Some("UUID-SSD-01".to_string()),
            })
        );
    }

    #[test]
    fn build_volume_info_classifies_removable_usb_and_non_ejectable_external() {
        let usb = build_volume_info(RawVolumeAttrs {
            path: PathBuf::from("/Volumes/USB_DRIVE"),
            volume_name: Some("USB_DRIVE".to_string()),
            is_removable: Some(true),
            is_ejectable: Some(false),
            is_internal: Some(false),
            is_local: Some(true),
            is_root_file_system: Some(false),
            is_browsable: Some(true),
            volume_uuid: Some("   ".to_string()),
            same_dev_as_root: false,
        });
        assert_eq!(
            usb,
            Some(VolumeInfo {
                name: "USB_DRIVE".to_string(),
                path: "/Volumes/USB_DRIVE".to_string(),
                kind: VolumeKind::External,
                is_ejectable: true,
                volume_uuid: None,
            })
        );

        let fixed_partition = build_volume_info(RawVolumeAttrs {
            path: PathBuf::from("/Volumes/DataPartition"),
            volume_name: None,
            is_removable: Some(false),
            is_ejectable: Some(false),
            is_internal: Some(true),
            is_local: Some(true),
            is_root_file_system: Some(false),
            is_browsable: Some(true),
            volume_uuid: None,
            same_dev_as_root: false,
        });
        assert_eq!(
            fixed_partition,
            Some(VolumeInfo {
                name: "DataPartition".to_string(),
                path: "/Volumes/DataPartition".to_string(),
                kind: VolumeKind::External,
                is_ejectable: false,
                volume_uuid: None,
            })
        );
    }

    #[test]
    fn build_volume_info_classifies_disk_image_and_network() {
        let dmg = build_volume_info(RawVolumeAttrs {
            path: PathBuf::from("/Volumes/Installer"),
            volume_name: Some("Installer".to_string()),
            is_removable: Some(false),
            is_ejectable: Some(true),
            is_internal: None,
            is_local: Some(true),
            is_root_file_system: Some(false),
            is_browsable: Some(true),
            volume_uuid: Some("UUID-DMG-01".to_string()),
            same_dev_as_root: false,
        });
        assert_eq!(
            dmg,
            Some(VolumeInfo {
                name: "Installer".to_string(),
                path: "/Volumes/Installer".to_string(),
                kind: VolumeKind::DiskImage,
                is_ejectable: true,
                volume_uuid: Some("UUID-DMG-01".to_string()),
            })
        );

        let smb = build_volume_info(RawVolumeAttrs {
            path: PathBuf::from("/Volumes/SharedNAS"),
            volume_name: Some("SharedNAS".to_string()),
            is_removable: Some(false),
            is_ejectable: Some(false),
            is_internal: Some(false),
            is_local: Some(false),
            is_root_file_system: Some(false),
            is_browsable: Some(true),
            volume_uuid: None,
            same_dev_as_root: false,
        });
        assert_eq!(
            smb,
            Some(VolumeInfo {
                name: "SharedNAS".to_string(),
                path: "/Volumes/SharedNAS".to_string(),
                kind: VolumeKind::Network,
                is_ejectable: true,
                volume_uuid: None,
            })
        );
    }

    #[test]
    fn build_volume_info_excludes_root_non_browsable_and_internal_system_mounts() {
        let root_path = build_volume_info(RawVolumeAttrs {
            path: PathBuf::from("/"),
            volume_name: Some("Macintosh HD".to_string()),
            is_removable: Some(false),
            is_ejectable: Some(false),
            is_internal: Some(true),
            is_local: Some(true),
            is_root_file_system: Some(true),
            is_browsable: Some(true),
            volume_uuid: Some("ROOT".to_string()),
            same_dev_as_root: true,
        });
        assert!(root_path.is_none());

        let same_dev_as_root = build_volume_info(RawVolumeAttrs {
            path: PathBuf::from("/System/Volumes/Data"),
            volume_name: Some("Data".to_string()),
            is_removable: Some(false),
            is_ejectable: Some(false),
            is_internal: Some(true),
            is_local: Some(true),
            is_root_file_system: Some(false),
            is_browsable: Some(true),
            volume_uuid: None,
            same_dev_as_root: true,
        });
        assert!(same_dev_as_root.is_none());

        let non_browsable = build_volume_info(RawVolumeAttrs {
            path: PathBuf::from("/Volumes/HiddenRecovery"),
            volume_name: Some("Recovery".to_string()),
            is_removable: Some(false),
            is_ejectable: Some(false),
            is_internal: Some(true),
            is_local: Some(true),
            is_root_file_system: Some(false),
            is_browsable: Some(false),
            volume_uuid: None,
            same_dev_as_root: false,
        });
        assert!(non_browsable.is_none());

        let internal_non_volumes = build_volume_info(RawVolumeAttrs {
            path: PathBuf::from("/System/Volumes/Preboot"),
            volume_name: Some("Preboot".to_string()),
            is_removable: Some(false),
            is_ejectable: Some(false),
            is_internal: Some(true),
            is_local: Some(true),
            is_root_file_system: Some(false),
            is_browsable: Some(true),
            volume_uuid: None,
            same_dev_as_root: false,
        });
        assert!(internal_non_volumes.is_none());
    }

    #[test]
    fn sort_volumes_orders_by_kind_and_natural_name() {
        let mut list = vec![
            VolumeInfo {
                name: "NAS".to_string(),
                path: "/Volumes/NAS".to_string(),
                kind: VolumeKind::Network,
                is_ejectable: true,
                volume_uuid: None,
            },
            VolumeInfo {
                name: "Disk 10".to_string(),
                path: "/Volumes/Disk 10".to_string(),
                kind: VolumeKind::External,
                is_ejectable: true,
                volume_uuid: None,
            },
            VolumeInfo {
                name: "AppInstaller".to_string(),
                path: "/Volumes/AppInstaller".to_string(),
                kind: VolumeKind::DiskImage,
                is_ejectable: true,
                volume_uuid: None,
            },
            VolumeInfo {
                name: "disk 2".to_string(),
                path: "/Volumes/disk 2".to_string(),
                kind: VolumeKind::External,
                is_ejectable: true,
                volume_uuid: None,
            },
        ];

        sort_volumes(&mut list);

        let paths: Vec<&str> = list.iter().map(|item| item.path.as_str()).collect();
        assert_eq!(
            paths,
            vec![
                "/Volumes/disk 2",
                "/Volumes/Disk 10",
                "/Volumes/AppInstaller",
                "/Volumes/NAS",
            ]
        );
    }

    #[test]
    fn volume_kind_serializes_as_expected_camel_case() -> Result<(), String> {
        let ext = serde_json::to_string(&VolumeKind::External).map_err(|err| err.to_string())?;
        let dmg = serde_json::to_string(&VolumeKind::DiskImage).map_err(|err| err.to_string())?;
        let net = serde_json::to_string(&VolumeKind::Network).map_err(|err| err.to_string())?;
        assert_eq!(ext, "\"external\"");
        assert_eq!(dmg, "\"diskImage\"");
        assert_eq!(net, "\"network\"");
        Ok(())
    }

    #[test]
    fn validate_eject_path_rejects_invalid_and_accepts_existing_dir() -> Result<(), String> {
        assert!(validate_eject_path("").is_err());
        assert!(validate_eject_path("   ").is_err());
        assert!(validate_eject_path("Volumes/MySSD").is_err());
        assert!(validate_eject_path("/").is_err());
        assert!(validate_eject_path("/Volumes/DoesNotExist_999999").is_err());

        let dummy = setup_unique_dummy_dir("eject_valid")?;
        let validated = validate_eject_path(&format!("{}/", dummy.display()))?;
        assert_eq!(validated, dummy);
        Ok(())
    }

    #[test]
    fn format_eject_error_translates_common_cases_to_japanese() {
        let path = Path::new("/Volumes/WorkSSD");

        let busy = format_eject_error(
            path,
            16,
            "NSPOSIXErrorDomain",
            "Resource busy",
            Some("The volume couldn't be ejected because it is in use."),
        );
        assert!(busy.contains("WorkSSD"));
        assert!(busy.contains("使用中"));

        let perm = format_eject_error(path, 13, "NSPOSIXErrorDomain", "Permission denied", None);
        assert!(perm.contains("権限"));

        let missing = format_eject_error(path, 2, "NSPOSIXErrorDomain", "No such file", None);
        assert!(missing.contains("見つかりません"));

        let other = format_eject_error(
            path,
            999,
            "NSCocoaErrorDomain",
            "Unknown error",
            Some("ディスクが応答しません"),
        );
        assert!(other.contains("ディスクが応答しません"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn list_volumes_sync_excludes_root_mount() -> Result<(), String> {
        let volumes = macos_impl::list_volumes_sync()?;
        assert!(volumes.iter().all(|v| v.path != "/"));
        Ok(())
    }
}
