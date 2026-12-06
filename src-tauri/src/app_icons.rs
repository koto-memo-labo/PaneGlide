use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;

#[cfg(target_os = "macos")]
const APP_ICON_PIXEL_SIZE: isize = 96;

/// 指定パス一覧から実在する .app バンドルディレクトリのみを重複なく抽出する
fn collect_valid_app_bundle_paths(paths: Vec<String>) -> Vec<(String, PathBuf)> {
    let mut seen = HashSet::new();
    let mut valid_targets = Vec::new();

    for raw in paths {
        if raw.is_empty() || !seen.insert(raw.clone()) {
            continue;
        }

        let path_buf = PathBuf::from(&raw);
        if !path_buf.is_absolute() {
            continue;
        }

        let is_app_ext = path_buf
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("app"));
        let has_non_empty_stem = path_buf
            .file_stem()
            .and_then(|stem| stem.to_str())
            .is_some_and(|stem| !stem.is_empty());

        if !is_app_ext || !has_non_empty_stem {
            continue;
        }

        if fs::metadata(&path_buf).is_ok_and(|meta| meta.is_dir()) {
            valid_targets.push((raw, path_buf));
        }
    }

    valid_targets
}

#[cfg(target_os = "macos")]
mod macos_impl {
    use super::APP_ICON_PIXEL_SIZE;
    use objc2::AnyThread;
    use objc2::rc::{Retained, autoreleasepool};
    use objc2_app_kit::{
        NSBitmapImageFileType, NSBitmapImageRep, NSCalibratedRGBColorSpace, NSCompositingOperation,
        NSGraphicsContext, NSImageInterpolation, NSWorkspace,
    };
    use objc2_foundation::{NSDictionary, NSPoint, NSRect, NSSize, NSString};
    use std::collections::HashMap;
    use std::path::{Path, PathBuf};

    /// NSGraphicsContext のグラフィックス状態を確実に復元する RAII ガード
    struct GraphicsStateGuard;

    impl Drop for GraphicsStateGuard {
        fn drop(&mut self) {
            NSGraphicsContext::restoreGraphicsState_class();
        }
    }

    /// 単一の .app バンドルから 96x96 PNG バイト列を生成する（失敗時は None）
    fn render_single_app_icon_png(workspace: &NSWorkspace, path: &Path) -> Option<Vec<u8>> {
        let path_str = path.to_str()?;
        let ns_path = NSString::from_str(path_str);
        let image = workspace.iconForFile(&ns_path);

        let bitmap_rep = unsafe {
            NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
                NSBitmapImageRep::alloc(),
                std::ptr::null_mut(),
                APP_ICON_PIXEL_SIZE,
                APP_ICON_PIXEL_SIZE,
                8,
                4,
                true,
                false,
                NSCalibratedRGBColorSpace,
                0,
                0,
            )
        }?;

        let context = NSGraphicsContext::graphicsContextWithBitmapImageRep(&bitmap_rep)?;
        NSGraphicsContext::saveGraphicsState_class();
        let _guard = GraphicsStateGuard;
        NSGraphicsContext::setCurrentContext(Some(&context));
        context.setImageInterpolation(NSImageInterpolation::High);

        let size_f = APP_ICON_PIXEL_SIZE as f64;
        let dst_rect = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(size_f, size_f));
        let src_rect = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(0.0, 0.0));
        image.drawInRect_fromRect_operation_fraction(
            dst_rect,
            src_rect,
            NSCompositingOperation::Copy,
            1.0,
        );
        drop(_guard);

        let empty_props: Retained<NSDictionary<NSString, objc2::runtime::AnyObject>> =
            NSDictionary::new();
        let png_data = unsafe {
            bitmap_rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &empty_props)
        }?;

        let len = png_data.len();
        if len == 0 {
            return None;
        }
        Some(png_data.to_vec())
    }

    /// 対象 .app パス一覧のアイコンを PNG data URL マップへ変換する
    pub(super) fn render_app_icons_to_data_urls(
        targets: Vec<(String, PathBuf)>,
    ) -> HashMap<String, String> {
        let mut icons = HashMap::with_capacity(targets.len());

        autoreleasepool(|_| {
            let workspace = NSWorkspace::sharedWorkspace();
            for (raw_path, path_buf) in targets {
                autoreleasepool(|_| {
                    if let Some(png_bytes) = render_single_app_icon_png(&workspace, &path_buf) {
                        let encoded = crate::preview::encode_base64(&png_bytes);
                        icons.insert(raw_path, format!("data:image/png;base64,{encoded}"));
                    }
                });
            }
        });

        icons
    }
}

#[cfg(not(target_os = "macos"))]
mod fallback_impl {
    use std::collections::HashMap;
    use std::path::PathBuf;

    /// 非 macOS 環境では空のアイコンマップを返す
    pub(super) fn render_app_icons_to_data_urls(
        _targets: Vec<(String, PathBuf)>,
    ) -> HashMap<String, String> {
        HashMap::new()
    }
}

/// 同期的に .app バンドルのネイティブアイコンマップを構築する
fn get_app_icons_sync(paths: Vec<String>) -> HashMap<String, String> {
    let targets = collect_valid_app_bundle_paths(paths);
    if targets.is_empty() {
        return HashMap::new();
    }

    #[cfg(target_os = "macos")]
    {
        macos_impl::render_app_icons_to_data_urls(targets)
    }

    #[cfg(not(target_os = "macos"))]
    {
        fallback_impl::render_app_icons_to_data_urls(targets)
    }
}

/// 指定された .app バンドルパス一覧のネイティブアイコンを PNG data URL として一括取得する
#[tauri::command]
pub async fn get_app_icons(paths: Vec<String>) -> Result<HashMap<String, String>, String> {
    tauri::async_runtime::spawn_blocking(move || get_app_icons_sync(paths))
        .await
        .map_err(|err| format!("アプリアイコン取得タスクの実行に失敗しました: {err}"))
}

#[cfg(test)]
mod tests {
    use super::{collect_valid_app_bundle_paths, get_app_icons_sync};
    use std::fs::{self, File};
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn create_temp_test_dir(label: &str) -> Result<PathBuf, String> {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir()
            .join("paneglide_app_icons_test")
            .join(format!("{label}_{}_{}", std::process::id(), nanos));
        fs::create_dir_all(&dir)
            .map_err(|err| format!("テスト用ディレクトリの作成に失敗しました: {err}"))?;
        Ok(dir)
    }

    #[test]
    fn get_app_icons_sync_returns_empty_for_empty_input() {
        let result = get_app_icons_sync(Vec::new());
        assert!(result.is_empty());
    }

    #[test]
    fn collect_valid_app_bundle_paths_skips_invalid_and_non_app_entries() -> Result<(), String> {
        let base = create_temp_test_dir("filter")?;

        let normal_dir = base.join("Documents");
        fs::create_dir_all(&normal_dir).map_err(|err| err.to_string())?;

        let dot_app_only_dir = base.join(".app");
        fs::create_dir_all(&dot_app_only_dir).map_err(|err| err.to_string())?;

        let text_file = base.join("notes.txt");
        File::create(&text_file).map_err(|err| err.to_string())?;

        let app_named_file = base.join("Fake.app");
        File::create(&app_named_file).map_err(|err| err.to_string())?;

        let valid_app = base.join("Sample.app");
        fs::create_dir_all(&valid_app).map_err(|err| err.to_string())?;

        let upper_app = base.join("Upper.APP");
        fs::create_dir_all(&upper_app).map_err(|err| err.to_string())?;

        let missing_app = base.join("Missing.app");

        let valid_app_str = valid_app.to_string_lossy().into_owned();
        let upper_app_str = upper_app.to_string_lossy().into_owned();

        let collected = collect_valid_app_bundle_paths(vec![
            String::new(),
            "relative/Sample.app".to_string(),
            normal_dir.to_string_lossy().into_owned(),
            dot_app_only_dir.to_string_lossy().into_owned(),
            text_file.to_string_lossy().into_owned(),
            app_named_file.to_string_lossy().into_owned(),
            missing_app.to_string_lossy().into_owned(),
            valid_app_str.clone(),
            valid_app_str.clone(),
            upper_app_str.clone(),
        ]);

        assert_eq!(collected.len(), 2);
        assert_eq!(collected[0].0, valid_app_str);
        assert_eq!(collected[1].0, upper_app_str);
        Ok(())
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn get_app_icons_sync_renders_valid_png_data_url_for_app_bundle() -> Result<(), String> {
        let base = create_temp_test_dir("render_png")?;
        let app_bundle = base.join("DummyApp.app");
        fs::create_dir_all(&app_bundle).map_err(|err| err.to_string())?;

        let app_str = app_bundle.to_string_lossy().into_owned();
        let missing_str = base.join("NotFound.app").to_string_lossy().into_owned();
        let icons = get_app_icons_sync(vec![app_str.clone(), missing_str.clone()]);

        assert!(!icons.contains_key(&missing_str));
        let data_url = icons
            .get(&app_str)
            .ok_or_else(|| "ダミー .app バンドルのアイコン取得結果が含まれていません".to_string())?;
        assert!(data_url.starts_with("data:image/png;base64,iVBORw0KGgo"));
        Ok(())
    }
}
