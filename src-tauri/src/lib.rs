mod app_icons;
mod clipboard;
mod commands;
mod drag_out;
mod file_ops;
mod macos_space;
mod preview;
mod volumes;
mod watcher;

use tauri::Manager;

/// macOS の標準タイトルバーおよびウィンドウ背景をシステム外観（ライト／ダーク）へ動的追従させる
#[cfg(target_os = "macos")]
fn configure_macos_window_appearance(window: &tauri::WebviewWindow) -> Result<(), String> {
    use objc2::rc::autoreleasepool;
    use objc2_app_kit::{NSAppearanceCustomization, NSColor, NSWindow};

    autoreleasepool(|_| {
        let raw_window = window
            .ns_window()
            .map_err(|err| format!("ネイティブウィンドウの取得に失敗しました: {err}"))?;
        if raw_window.is_null() {
            return Err("ネイティブウィンドウのポインタが無効です".to_string());
        }

        let ns_window = unsafe { &*(raw_window.cast::<NSWindow>()) };
        ns_window.setAppearance(None);
        let bg_color = NSColor::windowBackgroundColor();
        ns_window.setBackgroundColor(Some(&bg_color));
        Ok(())
    })
}

/// Tauriアプリケーションを起動する
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(watcher::FileWatcherState::new())
        .setup(|app| {
            #[cfg(target_os = "macos")]
            if let Some(main_window) = app.get_webview_window("main") {
                if let Err(err) = configure_macos_window_appearance(&main_window) {
                    eprintln!("ウィンドウ外観の設定に失敗しました: {err}");
                }
                if let Err(err) = macos_space::configure_window_move_to_active_space(&main_window) {
                    eprintln!("ウィンドウの仮想デスクトップ追従設定に失敗しました: {err}");
                }
            }

            #[cfg(target_os = "macos")]
            match macos_space::MacosSpaceWatcherState::start(app.handle()) {
                Ok(state) => {
                    app.manage(state);
                }
                Err(err) => {
                    eprintln!("仮想デスクトップ追従監視の開始に失敗しました: {err}");
                }
            }

            match volumes::VolumeWatcherState::start(app.handle()) {
                Ok(state) => {
                    app.manage(state);
                }
                Err(err) => {
                    eprintln!("ボリューム監視の開始に失敗しました: {err}");
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_home_dir,
            commands::get_quick_access,
            commands::list_directory,
            commands::list_subdirectories,
            commands::get_drag_drop_y_offset,
            commands::focus_window,
            commands::open_file,
            commands::open_in_terminal,
            commands::open_in_finder,
            commands::play_system_beep,
            file_ops::copy_entry,
            file_ops::move_entry,
            file_ops::rename_entry,
            file_ops::create_folder,
            file_ops::create_text_file,
            file_ops::move_to_trash,
            file_ops::move_to_trash_batch,
            preview::read_file_preview,
            app_icons::get_app_icons,
            clipboard::write_files_to_clipboard,
            clipboard::read_files_from_clipboard,
            clipboard::get_clipboard_change_count,
            clipboard::clear_os_clipboard,
            drag_out::start_external_drag,
            watcher::set_watched_dirs,
            volumes::list_volumes,
            volumes::eject_volume
        ])
        .build(tauri::generate_context!());

    let app = match result {
        Ok(app) => app,
        Err(err) => {
            eprintln!("アプリケーション起動エラー: {err}");
            return;
        }
    };

    app.run(|app_handle, event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event
            && let Err(err) = macos_space::handle_dock_reopen(app_handle)
        {
            eprintln!("Dock 再アクティブ化時のウィンドウ移動に失敗しました: {err}");
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app_handle, event);
    });
}
