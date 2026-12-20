use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::PathBuf;

/// 外部アプリへのドラッグアウト終了時にフロントエンドへ送信するイベント名
pub const EXTERNAL_DRAG_ENDED_EVENT: &str = "external-drag-ended";

/// 外部ドラッグアウト終了イベントのペイロード（TypeScript側 ExternalDragEndedPayload と一致）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExternalDragEndedPayload {
    pub operation: String,
}

/// ドラッグアウト対象の絶対パス一覧を検証し、順序を保持して重複除去・存在確認する
fn validate_drag_paths(paths: Vec<String>) -> Result<Vec<PathBuf>, String> {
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
            let exists = path_buf.try_exists().map_err(|err| {
                format!(
                    "ドラッグ対象パスの確認に失敗しました ({}): {err}",
                    path_buf.display()
                )
            })?;
            if !exists {
                return Err(format!(
                    "ドラッグ対象のファイルまたはフォルダが見つかりません: {}",
                    path_buf.display()
                ));
            }
            validated.push(path_buf);
        }
    }

    if validated.is_empty() {
        return Err("ドラッグするファイルパスが指定されていません".to_string());
    }

    Ok(validated)
}

#[cfg(target_os = "macos")]
mod macos_impl {
    use super::{EXTERNAL_DRAG_ENDED_EVENT, ExternalDragEndedPayload};
    #[cfg(test)]
    use objc2::ClassType;
    use objc2::rc::{Retained, autoreleasepool};
    #[cfg(test)]
    use objc2::runtime::AnyClass;
    use objc2::runtime::{AnyObject, ProtocolObject};
    use objc2::{
        AnyThread, DeclaredClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
    };
    #[allow(deprecated)]
    use objc2_app_kit::NSFilenamesPboardType;
    #[cfg(test)]
    use objc2_app_kit::{NSPasteboardTypeString, NSPasteboardURLReadingFileURLsOnlyKey};
    use objc2_app_kit::{
        NSApplication, NSDragOperation, NSDraggingContext, NSDraggingFormation, NSDraggingItem,
        NSDraggingSession, NSDraggingSource, NSEvent, NSEventType, NSImage, NSPasteboard,
        NSPasteboardItem, NSPasteboardType, NSPasteboardTypeFileURL, NSPasteboardWriting, NSView,
        NSWindow, NSWorkspace,
    };
    #[cfg(test)]
    use objc2_foundation::{NSDictionary, NSNumber};
    use objc2_foundation::{
        NSArray, NSObject, NSObjectProtocol, NSPoint, NSProcessInfo, NSRect, NSSize, NSString,
        NSURL,
    };
    use std::cell::{Cell, RefCell};
    use std::path::{Path, PathBuf};
    use tauri::Emitter;

    const DRAG_ICON_SIZE: f64 = 48.0;
    const MAX_UNIQUE_ICONS: usize = 24;

    thread_local! {
        // セッション完了まで NSDraggingSource が解放されないようメインスレッド上で保持する
        static ACTIVE_DRAG_SOURCE: RefCell<Option<Retained<PaneGlideDragSource>>> =
            const { RefCell::new(None) };
    }

    /// ドラッグアウト中に一時解除したウィンドウおよびビューのドラッグ受け入れ設定を保持する
    struct SavedDraggedTypes {
        ns_window: Option<Retained<NSWindow>>,
        views: Vec<(Retained<NSView>, Retained<NSArray<NSPasteboardType>>)>,
    }

    impl SavedDraggedTypes {
        /// 退避していたドラッグ受け入れ設定をメインスレッド上で復元する
        fn restore(self, _mtm: MainThreadMarker) {
            for (view, types) in self.views {
                view.registerForDraggedTypes(&types);
            }
            if let Some(ns_window) = self.ns_window {
                // tao のウィンドウ初期化時（NSFilenamesPboardType 単一登録）と完全に一致させて復元する
                #[allow(deprecated)]
                let window_types = NSArray::arrayWithObject(unsafe { NSFilenamesPboardType });
                ns_window.registerForDraggedTypes(&window_types);
            }
        }
    }

    /// ビュー階層を再帰走査して登録済みドラッグ型を退避しつつ一時解除する
    fn collect_and_unregister_view_drag_types(
        view: Retained<NSView>,
        saved: &mut Vec<(Retained<NSView>, Retained<NSArray<NSPasteboardType>>)>,
    ) {
        let types = view.registeredDraggedTypes();
        if !types.is_empty() {
            saved.push((view.clone(), types));
            view.unregisterDraggedTypes();
        }
        for subview in view.subviews().to_vec() {
            collect_and_unregister_view_drag_types(subview, saved);
        }
    }

    /// 自ウィンドウおよび配下ビュー（WKWebView 含む）の外部ドロップ受け入れを一時解除する
    fn suspend_window_drag_destinations(
        ns_window: &NSWindow,
        content_view: &Retained<NSView>,
    ) -> SavedDraggedTypes {
        let mut views = Vec::new();
        collect_and_unregister_view_drag_types(content_view.clone(), &mut views);
        let retained_window = content_view.window();
        ns_window.unregisterDraggedTypes();
        SavedDraggedTypes {
            ns_window: retained_window,
            views,
        }
    }

    /// NSDraggingContext に応じた許可操作マスクを返す（外部アプリは Copy / Generic のみ許可、自アプリ内は禁止）
    pub(super) fn source_operation_mask_for_context(
        context: NSDraggingContext,
    ) -> NSDragOperation {
        if context == NSDraggingContext::OutsideApplication {
            NSDragOperation::Copy | NSDragOperation::Generic
        } else {
            NSDragOperation::None
        }
    }

    /// ドラッグ終了時に OS から通知された NSDragOperation をフロントエンド通知用文字列へ変換する
    pub(super) fn drag_ended_operation_name(operation: NSDragOperation) -> &'static str {
        if operation.contains(NSDragOperation::Copy)
            || operation.contains(NSDragOperation::Generic)
        {
            "copy"
        } else {
            "none"
        }
    }

    struct DragSourceIvars {
        window: tauri::WebviewWindow,
        ended: Cell<bool>,
        saved_dragged_types: RefCell<Option<SavedDraggedTypes>>,
    }

    impl DragSourceIvars {
        /// 退避中のドラッグ受け入れ設定が未復元であればメインスレッド上で安全に復元する
        fn restore_dragged_types(&self) {
            if let Some(mtm) = MainThreadMarker::new() {
                if let Some(saved) = self.saved_dragged_types.borrow_mut().take() {
                    saved.restore(mtm);
                }
            }
        }
    }

    impl Drop for DragSourceIvars {
        fn drop(&mut self) {
            self.restore_dragged_types();
        }
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[ivars = DragSourceIvars]
        struct PaneGlideDragSource;

        unsafe impl NSObjectProtocol for PaneGlideDragSource {}

        unsafe impl NSDraggingSource for PaneGlideDragSource {
            #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
            fn source_operation_mask(
                &self,
                _session: &NSDraggingSession,
                context: NSDraggingContext,
            ) -> NSDragOperation {
                source_operation_mask_for_context(context)
            }

            #[unsafe(method(ignoreModifierKeysForDraggingSession:))]
            fn ignore_modifier_keys(&self, _session: &NSDraggingSession) -> bool {
                // 修飾キーが押されても外部アプリへの操作を常にコピー扱いに固定する
                true
            }

            #[unsafe(method(draggingSession:endedAtPoint:operation:))]
            fn session_ended(
                &self,
                _session: &NSDraggingSession,
                _screen_point: NSPoint,
                operation: NSDragOperation,
            ) {
                self.ivars().ended.replace(true);
                self.ivars().restore_dragged_types();
                let _ = ACTIVE_DRAG_SOURCE.with(|slot| slot.borrow_mut().take());

                let op_str = drag_ended_operation_name(operation);
                let payload = ExternalDragEndedPayload {
                    operation: op_str.to_string(),
                };
                let _ = self
                    .ivars()
                    .window
                    .emit(EXTERNAL_DRAG_ENDED_EVENT, payload);
            }
        }
    );

    impl PaneGlideDragSource {
        fn new(
            mtm: MainThreadMarker,
            window: tauri::WebviewWindow,
            saved_dragged_types: SavedDraggedTypes,
        ) -> Retained<Self> {
            let this = mtm.alloc::<Self>().set_ivars(DragSourceIvars {
                window,
                ended: Cell::new(false),
                saved_dragged_types: RefCell::new(Some(saved_dragged_types)),
            });
            unsafe { msg_send![super(this), init] }
        }
    }

    /// ドラッグ開始に利用可能な NSEvent を取得し、取れない場合は現在カーソル位置から合成する
    fn resolve_drag_event(
        mtm: MainThreadMarker,
        ns_window: &NSWindow,
        cursor_in_window: NSPoint,
    ) -> Result<Retained<NSEvent>, String> {
        let app = NSApplication::sharedApplication(mtm);
        let current = app.currentEvent().or_else(|| ns_window.currentEvent());
        let target_window_number = ns_window.windowNumber();

        if let Some(event) = current {
            let event_type = event.r#type();
            if (event_type == NSEventType::LeftMouseDown
                || event_type == NSEventType::LeftMouseDragged)
                && event.windowNumber() == target_window_number
            {
                return Ok(event);
            }
        }

        let flags = NSEvent::modifierFlags_class();
        let timestamp = NSProcessInfo::processInfo().systemUptime();
        NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
            NSEventType::LeftMouseDragged,
            cursor_in_window,
            flags,
            timestamp,
            target_window_number,
            None,
            0,
            1,
            1.0,
        )
        .ok_or_else(|| "ドラッグ開始用マウスイベントの生成に失敗しました".to_string())
    }

    /// POSIX 絶対パスから `file:///...` 形式の絶対パス URL 文字列を生成する
    fn build_file_url_string(path: &Path) -> Result<Retained<NSString>, String> {
        let path_str = path
            .to_str()
            .ok_or_else(|| "UTF-8 として扱えないパスが指定されました".to_string())?;
        let ns_path = NSString::from_str(path_str);
        let url = NSURL::fileURLWithPath(&ns_path);
        url.absoluteString().ok_or_else(|| {
            format!(
                "ドラッグ対象のファイル URL 生成に失敗しました: {}",
                path.display()
            )
        })
    }

    /// `public.file-url` に `file:///...` 形式の URL 文字列を明示設定した NSPasteboardItem を生成する
    fn build_file_url_pasteboard_item(path: &Path) -> Result<Retained<NSPasteboardItem>, String> {
        let url_string = build_file_url_string(path)?;
        let pb_item = NSPasteboardItem::new();
        let file_url_type = unsafe { NSPasteboardTypeFileURL };
        if !pb_item.setString_forType(&url_string, file_url_type) {
            return Err(format!(
                "ドラッグ用ペーストボード項目の設定に失敗しました: {}",
                path.display()
            ));
        }
        Ok(pb_item)
    }

    /// 既存アイテムを保持したまま `NSFilenamesPboardType`（POSIX パス配列）をペーストボードへ補完する
    fn append_legacy_filenames_to_pasteboard(
        pasteboard: &NSPasteboard,
        validated_paths: &[PathBuf],
    ) -> Result<(), String> {
        let mut ns_paths: Vec<Retained<NSString>> = Vec::with_capacity(validated_paths.len());
        for path_buf in validated_paths {
            let path_str = path_buf
                .to_str()
                .ok_or_else(|| "UTF-8 として扱えないパスが指定されました".to_string())?;
            ns_paths.push(NSString::from_str(path_str));
        }

        let paths_array = NSArray::from_retained_slice(&ns_paths);
        #[allow(deprecated)]
        let filenames_type = unsafe { NSFilenamesPboardType };
        let legacy_types = NSArray::arrayWithObject(filenames_type);
        let paths_plist: &AnyObject = &paths_array;

        let written = unsafe {
            pasteboard.addTypes_owner(&legacy_types, None);
            pasteboard.setPropertyList_forType(paths_plist, filenames_type)
        };
        if !written {
            return Err("NSFilenamesPboardType の補完書き込みに失敗しました".to_string());
        }
        Ok(())
    }

    /// メインスレッド上で macOS ネイティブドラッグセッションを開始する
    pub fn begin_drag_on_main_thread(
        window: tauri::WebviewWindow,
        validated_paths: Vec<PathBuf>,
    ) -> Result<bool, String> {
        autoreleasepool(|_| {
            let Some(mtm) = MainThreadMarker::new() else {
                return Err("メインスレッド外でドラッグ開始処理が呼ばれました".to_string());
            };

            // 前回セッションが残っていた場合は先に復元してから新しいドラッグを開始する
            if let Some(prev_source) = ACTIVE_DRAG_SOURCE.with(|slot| slot.borrow_mut().take()) {
                prev_source.ivars().restore_dragged_types();
            }

            // IPC 遅延の間に既に左ボタンが離されていた場合はセッションを開始せず復帰する
            if (NSEvent::pressedMouseButtons() & 1) == 0 {
                return Ok(false);
            }

            let raw_window = window
                .ns_window()
                .map_err(|err| format!("ネイティブウィンドウの取得に失敗しました: {err}"))?;
            if raw_window.is_null() {
                return Err("ネイティブウィンドウのポインタが無効です".to_string());
            }
            let ns_window = unsafe { &*(raw_window.cast::<NSWindow>()) };

            let Some(content_view) = ns_window.contentView() else {
                return Err("ウィンドウのコンテントビューを取得できませんでした".to_string());
            };

            // 現在カーソル位置をドラッグ開始対象 NSView のローカル座標へ変換し、アイコン中心に配置する
            let screen_point = NSEvent::mouseLocation();
            let window_point = ns_window.convertPointFromScreen(screen_point);
            let view_point = content_view.convertPoint_fromView(window_point, None);
            let item_frame = NSRect::new(
                NSPoint::new(
                    view_point.x - DRAG_ICON_SIZE / 2.0,
                    view_point.y - DRAG_ICON_SIZE / 2.0,
                ),
                NSSize::new(DRAG_ICON_SIZE, DRAG_ICON_SIZE),
            );

            let drag_event = resolve_drag_event(mtm, ns_window, window_point)?;
            let workspace = NSWorkspace::sharedWorkspace();
            let icon_size = NSSize::new(DRAG_ICON_SIZE, DRAG_ICON_SIZE);

            let mut items: Vec<Retained<NSDraggingItem>> =
                Vec::with_capacity(validated_paths.len());
            let mut fallback_icon: Option<Retained<NSImage>> = None;

            for (index, path_buf) in validated_paths.iter().enumerate() {
                let path_str = path_buf
                    .to_str()
                    .ok_or_else(|| "UTF-8 として扱えないパスが指定されました".to_string())?;
                let ns_path = NSString::from_str(path_str);
                let pb_item = build_file_url_pasteboard_item(path_buf)?;
                let writer: Retained<ProtocolObject<dyn NSPasteboardWriting>> =
                    ProtocolObject::from_retained(pb_item);
                let item =
                    NSDraggingItem::initWithPasteboardWriter(NSDraggingItem::alloc(), &writer);

                let icon_image = if index < MAX_UNIQUE_ICONS || fallback_icon.is_none() {
                    let img = workspace.iconForFile(&ns_path);
                    img.setSize(icon_size);
                    if fallback_icon.is_none() {
                        fallback_icon = Some(img.clone());
                    }
                    img
                } else if let Some(cached) = &fallback_icon {
                    cached.clone()
                } else {
                    workspace.iconForFile(&ns_path)
                };

                let image_obj: &AnyObject = &icon_image;
                unsafe {
                    item.setDraggingFrame_contents(item_frame, Some(image_obj));
                }
                items.push(item);
            }

            let ns_items = NSArray::from_retained_slice(&items);
            // ドラッグアウト中の自己ドロップを OS レベルで確実に抑止するため、自ウィンドウの受け入れを一時解除する
            let saved_dragged_types = suspend_window_drag_destinations(ns_window, &content_view);
            let source = PaneGlideDragSource::new(mtm, window, saved_dragged_types);
            ACTIVE_DRAG_SOURCE.with(|slot| {
                *slot.borrow_mut() = Some(source.clone());
            });

            let source_proto: &ProtocolObject<dyn NSDraggingSource> =
                ProtocolObject::from_ref(&*source);
            let session = content_view.beginDraggingSessionWithItems_event_source(
                &ns_items,
                &drag_event,
                source_proto,
            );
            session.setDraggingFormation(NSDraggingFormation::Pile);
            session.setAnimatesToStartingPositionsOnCancelOrFail(false);

            // 開始直後に同期終了していた場合は受け入れを復元して false を返し、イベント先着との競合を防ぐ
            if source.ivars().ended.get() {
                source.ivars().restore_dragged_types();
                let _ = ACTIVE_DRAG_SOURCE.with(|slot| slot.borrow_mut().take());
                return Ok(false);
            }

            // 開始済みセッションや自己ドロップ抑止の整合性を壊さないよう、旧型補完はベストエフォートで行う
            let dragging_pb = session.draggingPasteboard();
            let _ = append_legacy_filenames_to_pasteboard(&dragging_pb, &validated_paths);

            Ok(true)
        })
    }

    #[cfg(test)]
    pub(super) fn drag_source_class() -> &'static AnyClass {
        PaneGlideDragSource::class()
    }

    #[cfg(test)]
    pub(super) fn roundtrip_file_url_path(path: &str) -> Option<String> {
        autoreleasepool(|_| {
            let ns_path = NSString::from_str(path);
            let url = NSURL::fileURLWithPath(&ns_path);
            url.path().map(|p| p.to_string())
        })
    }

    #[cfg(test)]
    pub(super) struct DragPasteboardSnapshot {
        pub item_file_urls: Vec<String>,
        pub read_url_paths: Vec<String>,
        pub legacy_filenames: Vec<String>,
        pub has_file_url_type: bool,
        pub has_legacy_filenames_type: bool,
        pub has_plain_string_type: bool,
    }

    #[cfg(test)]
    struct UniquePasteboardGuard {
        pasteboard: Retained<NSPasteboard>,
    }

    #[cfg(test)]
    impl Drop for UniquePasteboardGuard {
        fn drop(&mut self) {
            unsafe {
                let _: () = msg_send![&*self.pasteboard, releaseGlobally];
            }
        }
    }

    #[cfg(test)]
    pub(super) fn build_and_inspect_drag_pasteboard(
        paths: &[PathBuf],
    ) -> Result<DragPasteboardSnapshot, String> {
        autoreleasepool(|_| {
            let guard = UniquePasteboardGuard {
                pasteboard: NSPasteboard::pasteboardWithUniqueName(),
            };
            let pb = &guard.pasteboard;

            let mut writers: Vec<Retained<ProtocolObject<dyn NSPasteboardWriting>>> =
                Vec::with_capacity(paths.len());
            for path in paths {
                let pb_item = build_file_url_pasteboard_item(path)?;
                writers.push(ProtocolObject::from_retained(pb_item));
            }

            let objects = NSArray::from_retained_slice(&writers);
            pb.clearContents();
            if !pb.writeObjects(&objects) {
                return Err("テスト用ペーストボードへの書き込みに失敗しました".to_string());
            }

            append_legacy_filenames_to_pasteboard(pb, paths)?;

            let file_url_type = unsafe { NSPasteboardTypeFileURL };
            #[allow(deprecated)]
            let filenames_type = unsafe { NSFilenamesPboardType };
            let string_type = unsafe { NSPasteboardTypeString };

            let pb_types: Vec<String> = pb
                .types()
                .map(|arr| arr.to_vec().into_iter().map(|t| t.to_string()).collect())
                .unwrap_or_default();

            let item_file_urls: Vec<String> = pb
                .pasteboardItems()
                .map(|items| {
                    items
                        .to_vec()
                        .into_iter()
                        .filter_map(|item| item.stringForType(file_url_type).map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();

            let classes = NSArray::from_slice(&[NSURL::class()]);
            let file_urls_only = NSNumber::new_bool(true);
            let file_urls_only_obj: &AnyObject = &file_urls_only;
            let options = NSDictionary::from_slices(
                &[unsafe { NSPasteboardURLReadingFileURLsOnlyKey }],
                &[file_urls_only_obj],
            );
            let read_url_paths: Vec<String> =
                unsafe { pb.readObjectsForClasses_options(&classes, Some(&options)) }
                    .map(|objs| {
                        objs.to_vec()
                            .into_iter()
                            .filter_map(|obj| {
                                let url = obj.downcast_ref::<NSURL>()?;
                                url.path().map(|p| p.to_string())
                            })
                            .collect()
                    })
                    .unwrap_or_default();

            let legacy_filenames: Vec<String> = pb
                .propertyListForType(filenames_type)
                .and_then(|plist| plist.downcast::<NSArray>().ok())
                .map(|arr| {
                    arr.to_vec()
                        .into_iter()
                        .filter_map(|obj| obj.downcast_ref::<NSString>().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();

            Ok(DragPasteboardSnapshot {
                item_file_urls,
                read_url_paths,
                legacy_filenames,
                has_file_url_type: pb_types.iter().any(|t| t == &file_url_type.to_string()),
                has_legacy_filenames_type: pb_types
                    .iter()
                    .any(|t| t == &filenames_type.to_string()),
                has_plain_string_type: pb_types.iter().any(|t| t == &string_type.to_string()),
            })
        })
    }
}

/// 指定されたファイル／フォルダの絶対パス一覧で外部アプリへのネイティブドラッグを開始する
#[tauri::command]
pub async fn start_external_drag(
    window: tauri::WebviewWindow,
    paths: Vec<String>,
) -> Result<bool, String> {
    let validated_paths = validate_drag_paths(paths)?;

    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        let window_for_main = window.clone();
        window
            .run_on_main_thread(move || {
                let result = macos_impl::begin_drag_on_main_thread(window_for_main, validated_paths);
                let _ = tx.send(result);
            })
            .map_err(|err| format!("メインスレッドへのドラッグ処理委譲に失敗しました: {err}"))?;

        let result = tauri::async_runtime::spawn_blocking(move || rx.recv())
            .await
            .map_err(|err| format!("ドラッグ開始タスクの待機に失敗しました: {err}"))?
            .map_err(|err| format!("ドラッグ開始結果の受信に失敗しました: {err}"))?;

        result
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, validated_paths);
        Err("外部アプリへのドラッグアウトは macOS のみ対応しています".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, File};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn setup_unique_dummy_dir(suffix: &str) -> Result<PathBuf, String> {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir_name = format!("{suffix}_{}_{}", std::process::id(), nanos);
        let base = std::env::temp_dir()
            .join("paneglide_drag_out_test")
            .join(dir_name);
        fs::create_dir_all(&base)
            .map_err(|err| format!("テスト用ディレクトリの作成に失敗しました: {err}"))?;
        Ok(base)
    }

    #[test]
    fn validate_drag_paths_keeps_order_dedups_and_supports_unicode_spaces() -> Result<(), String> {
        let base = setup_unique_dummy_dir("valid")?;
        let folder = base.join("テスト フォルダ");
        fs::create_dir_all(&folder).map_err(|err| err.to_string())?;
        let file_a = folder.join("議事録 (案) #1.txt");
        let file_b = base.join("a&b+c%.md");
        File::create(&file_a).map_err(|err| err.to_string())?;
        File::create(&file_b).map_err(|err| err.to_string())?;

        let path_a = file_a.to_string_lossy().into_owned();
        let path_b = file_b.to_string_lossy().into_owned();
        let folder_path = folder.to_string_lossy().into_owned();

        let result = validate_drag_paths(vec![
            "".to_string(),
            path_a.clone(),
            folder_path.clone(),
            path_a,
            path_b,
        ])?;

        assert_eq!(result, vec![file_a, folder, file_b]);
        Ok(())
    }

    #[test]
    fn validate_drag_paths_rejects_empty_relative_and_missing_paths() -> Result<(), String> {
        assert!(validate_drag_paths(vec![]).is_err());
        assert!(validate_drag_paths(vec!["".to_string()]).is_err());
        assert!(validate_drag_paths(vec!["relative/file.txt".to_string()]).is_err());

        let base = setup_unique_dummy_dir("missing")?;
        let missing = base.join("not_found.txt").to_string_lossy().into_owned();
        assert!(validate_drag_paths(vec![missing]).is_err());

        Ok(())
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn nsurl_file_url_preserves_japanese_spaces_and_symbols() {
        let original = "/tmp/日本語 テスト/資料 #1 (100%) & メモ.txt";
        let resolved = macos_impl::roundtrip_file_url_path(original);
        assert_eq!(resolved.as_deref(), Some(original));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn drag_source_class_registers_selectors_and_allows_copy_or_generic_outside_app() {
        use objc2::sel;
        use objc2_app_kit::{NSDragOperation, NSDraggingContext};

        let outside_mask = macos_impl::source_operation_mask_for_context(
            NSDraggingContext::OutsideApplication,
        );
        assert_eq!(
            outside_mask,
            NSDragOperation::Copy | NSDragOperation::Generic
        );
        assert!(!outside_mask.contains(NSDragOperation::Move));
        assert!(!outside_mask.contains(NSDragOperation::Delete));
        assert!(!outside_mask.contains(NSDragOperation::Link));

        assert_eq!(
            macos_impl::source_operation_mask_for_context(
                NSDraggingContext::WithinApplication
            ),
            NSDragOperation::None
        );

        assert_eq!(
            macos_impl::drag_ended_operation_name(NSDragOperation::Copy),
            "copy"
        );
        assert_eq!(
            macos_impl::drag_ended_operation_name(NSDragOperation::Generic),
            "copy"
        );
        assert_eq!(
            macos_impl::drag_ended_operation_name(
                NSDragOperation::Copy | NSDragOperation::Generic
            ),
            "copy"
        );
        assert_eq!(
            macos_impl::drag_ended_operation_name(NSDragOperation::None),
            "none"
        );
        assert_eq!(
            macos_impl::drag_ended_operation_name(NSDragOperation::Move),
            "none"
        );

        let cls = macos_impl::drag_source_class();
        assert!(cls.responds_to(sel!(draggingSession:sourceOperationMaskForDraggingContext:)));
        assert!(cls.responds_to(sel!(ignoreModifierKeysForDraggingSession:)));
        assert!(cls.responds_to(sel!(draggingSession:endedAtPoint:operation:)));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn drag_pasteboard_provides_path_file_urls_and_legacy_filenames_without_plain_text()
    -> Result<(), String> {
        let base = setup_unique_dummy_dir("pasteboard")?;
        let screenshot = base.join("スクリーンショット 2026-06-05 22.17.34.png");
        let memo = base.join("資料 #1 (100%) & メモ.txt");
        File::create(&screenshot).map_err(|err| err.to_string())?;
        File::create(&memo).map_err(|err| err.to_string())?;

        let expected_paths = vec![
            screenshot.to_string_lossy().into_owned(),
            memo.to_string_lossy().into_owned(),
        ];
        let snapshot = macos_impl::build_and_inspect_drag_pasteboard(&[screenshot, memo])?;

        assert!(snapshot.has_file_url_type);
        assert!(snapshot.has_legacy_filenames_type);
        assert!(!snapshot.has_plain_string_type);

        assert_eq!(snapshot.item_file_urls.len(), 2);
        for url in &snapshot.item_file_urls {
            assert!(url.starts_with("file:///"), "unexpected file URL: {url}");
            assert!(
                !url.starts_with("file:///.file/id="),
                "unexpected file reference URL: {url}"
            );
        }
        assert!(snapshot.item_file_urls[0].contains("%20"));
        assert!(snapshot.item_file_urls[1].contains("%23"));

        assert_eq!(snapshot.read_url_paths, expected_paths);
        assert_eq!(snapshot.legacy_filenames, expected_paths);
        Ok(())
    }
}
