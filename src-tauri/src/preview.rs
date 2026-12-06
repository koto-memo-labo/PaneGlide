use crate::commands::expand_path;
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;

/// テキストプレビューの最大読み込みバイト数（200 KB）
const MAX_TEXT_PREVIEW_BYTES: usize = 200 * 1024;

/// 画像プレビューの最大読み込みバイト数（10 MB）
const MAX_IMAGE_PREVIEW_BYTES: u64 = 10 * 1024 * 1024;

/// PDF プレビューの最大読み込みバイト数（20 MB）
const MAX_PDF_PREVIEW_BYTES: u64 = 20 * 1024 * 1024;

/// RFC 4648 標準 Base64 エンコード用文字テーブル
const BASE64_TABLE: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// ファイルプレビューの取得結果を表す列挙型
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FilePreview {
    Text {
        content: String,
        truncated: bool,
        total_size: u64,
    },
    Image {
        data_url: String,
        mime_type: String,
        total_size: u64,
    },
    Pdf {
        data_base64: String,
        total_size: u64,
    },
    Unsupported {
        reason: String,
        is_dir: bool,
    },
}

/// バイト列を RFC 4648 標準 Base64 文字列にエンコードする
pub(crate) fn encode_base64(input: &[u8]) -> String {
    if input.is_empty() {
        return String::new();
    }

    let output_len = input.len().div_ceil(3) * 4;
    let mut output = String::with_capacity(output_len);

    for chunk in input.chunks(3) {
        let b0 = chunk[0];
        let b1 = chunk.get(1).copied().unwrap_or(0);
        let b2 = chunk.get(2).copied().unwrap_or(0);

        let idx0 = (b0 >> 2) as usize;
        let idx1 = (((b0 & 0x03) << 4) | (b1 >> 4)) as usize;
        let idx2 = (((b1 & 0x0f) << 2) | (b2 >> 6)) as usize;
        let idx3 = (b2 & 0x3f) as usize;

        output.push(BASE64_TABLE[idx0] as char);
        output.push(BASE64_TABLE[idx1] as char);

        if chunk.len() > 1 {
            output.push(BASE64_TABLE[idx2] as char);
        } else {
            output.push('=');
        }

        if chunk.len() > 2 {
            output.push(BASE64_TABLE[idx3] as char);
        } else {
            output.push('=');
        }
    }

    output
}

/// パスの拡張子から対応画像の MIME タイプを判定する
fn detect_image_mime(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_lowercase();
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"),
        "bmp" => Some("image/bmp"),
        "heic" => Some("image/heic"),
        "heif" => Some("image/heif"),
        "tiff" | "tif" => Some("image/tiff"),
        "avif" => Some("image/avif"),
        "ico" => Some("image/x-icon"),
        _ => None,
    }
}

/// パスの拡張子が PDF かどうかを大文字・小文字を区別せず判定する
fn is_pdf_file(path: &Path) -> bool {
    path.extension()
        .and_then(|item| item.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("pdf"))
        .unwrap_or(false)
}

/// パスの拡張子またはファイル名からテキストプレビュー対象か判定する
fn is_supported_text_file(path: &Path) -> bool {
    if let Some(ext) = path.extension().and_then(|item| item.to_str()) {
        let lower_ext = ext.to_lowercase();
        let is_text_ext = matches!(
            lower_ext.as_str(),
            "txt"
                | "md"
                | "markdown"
                | "json"
                | "ts"
                | "tsx"
                | "js"
                | "jsx"
                | "mjs"
                | "cjs"
                | "mts"
                | "cts"
                | "rs"
                | "toml"
                | "css"
                | "scss"
                | "less"
                | "html"
                | "htm"
                | "xml"
                | "yml"
                | "yaml"
                | "csv"
                | "tsv"
                | "log"
                | "sh"
                | "bash"
                | "zsh"
                | "fish"
                | "ini"
                | "conf"
                | "cfg"
                | "env"
                | "sql"
                | "py"
                | "rb"
                | "go"
                | "java"
                | "c"
                | "h"
                | "cpp"
                | "hpp"
                | "swift"
                | "kt"
                | "vue"
                | "svelte"
                | "gitignore"
                | "editorconfig"
                | "dockerfile"
                | "lock"
        );
        if is_text_ext {
            return true;
        }
    }

    if let Some(file_name) = path.file_name().and_then(|item| item.to_str()) {
        let lower_name = file_name.to_lowercase();
        return matches!(
            lower_name.as_str(),
            "readme"
                | "license"
                | "makefile"
                | "dockerfile"
                | "cargo.lock"
                | ".gitignore"
                | ".env"
                | ".editorconfig"
        );
    }

    false
}

/// 画像ファイルを読み取り、Base64 data URL プレビューを構築する
fn read_image_preview(path: &Path, mime: &str, total_size: u64) -> Result<FilePreview, String> {
    if total_size > MAX_IMAGE_PREVIEW_BYTES {
        return Ok(FilePreview::Unsupported {
            reason: "画像サイズが大きすぎるためプレビューを表示できません（上限 10 MB）"
                .to_string(),
            is_dir: false,
        });
    }

    let file = File::open(path)
        .map_err(|err| format!("画像ファイルを開けませんでした ({}): {err}", path.display()))?;
    let mut buffer = Vec::with_capacity(total_size.min(MAX_IMAGE_PREVIEW_BYTES) as usize);
    file.take(MAX_IMAGE_PREVIEW_BYTES + 1)
        .read_to_end(&mut buffer)
        .map_err(|err| format!("画像ファイルの読み込みに失敗しました ({}): {err}", path.display()))?;

    if buffer.len() as u64 > MAX_IMAGE_PREVIEW_BYTES {
        return Ok(FilePreview::Unsupported {
            reason: "画像サイズが大きすぎるためプレビューを表示できません（上限 10 MB）"
                .to_string(),
            is_dir: false,
        });
    }

    let data_url = format!("data:{mime};base64,{}", encode_base64(&buffer));
    Ok(FilePreview::Image {
        data_url,
        mime_type: mime.to_string(),
        total_size,
    })
}

/// PDF ファイルを上限付きで読み取り、Base64 プレビューを構築する
fn read_pdf_preview(path: &Path, total_size: u64) -> Result<FilePreview, String> {
    if total_size > MAX_PDF_PREVIEW_BYTES {
        return Ok(FilePreview::Unsupported {
            reason: "PDF ファイルのサイズが大きすぎるためプレビューを表示できません（上限 20 MB）。既定アプリで開いてご確認ください。"
                .to_string(),
            is_dir: false,
        });
    }

    let file = File::open(path)
        .map_err(|err| format!("PDF ファイルを開けませんでした ({}): {err}", path.display()))?;
    let mut buffer = Vec::with_capacity(total_size.min(MAX_PDF_PREVIEW_BYTES) as usize);
    file.take(MAX_PDF_PREVIEW_BYTES + 1)
        .read_to_end(&mut buffer)
        .map_err(|err| {
            format!(
                "PDF ファイルの読み込みに失敗しました ({}): {err}",
                path.display()
            )
        })?;

    if buffer.len() as u64 > MAX_PDF_PREVIEW_BYTES {
        return Ok(FilePreview::Unsupported {
            reason: "PDF ファイルのサイズが大きすぎるためプレビューを表示できません（上限 20 MB）。既定アプリで開いてご確認ください。"
                .to_string(),
            is_dir: false,
        });
    }

    Ok(FilePreview::Pdf {
        data_base64: encode_base64(&buffer),
        total_size,
    })
}

/// テキストファイルを上限付きで読み取り、UTF-8 検証済みのプレビューを構築する
fn read_text_preview(path: &Path, total_size: u64) -> Result<FilePreview, String> {
    let file = File::open(path)
        .map_err(|err| format!("ファイルを開けませんでした ({}): {err}", path.display()))?;
    let mut buffer = Vec::with_capacity(MAX_TEXT_PREVIEW_BYTES.min(total_size as usize) + 1);
    file.take((MAX_TEXT_PREVIEW_BYTES + 1) as u64)
        .read_to_end(&mut buffer)
        .map_err(|err| format!("ファイルの読み込みに失敗しました ({}): {err}", path.display()))?;

    let truncated = buffer.len() > MAX_TEXT_PREVIEW_BYTES;
    if truncated {
        buffer.truncate(MAX_TEXT_PREVIEW_BYTES);
    }

    let text = match std::str::from_utf8(&buffer) {
        Ok(valid) => valid.to_string(),
        Err(err) => {
            // 上限バイト数で切り詰めた際にマルチバイト文字の途中で切れた場合は有効境界まで戻す
            if truncated && err.error_len().is_none() {
                let valid_prefix = &buffer[..err.valid_up_to()];
                match std::str::from_utf8(valid_prefix) {
                    Ok(valid) => valid.to_string(),
                    Err(_) => {
                        return Ok(FilePreview::Unsupported {
                            reason: "UTF-8 として読み取れないためプレビューに対応していません"
                                .to_string(),
                            is_dir: false,
                        });
                    }
                }
            } else {
                return Ok(FilePreview::Unsupported {
                    reason: "UTF-8 として読み取れないためプレビューに対応していません".to_string(),
                    is_dir: false,
                });
            }
        }
    };

    if text.contains('\0') {
        return Ok(FilePreview::Unsupported {
            reason: "バイナリファイルのためプレビューに対応していません".to_string(),
            is_dir: false,
        });
    }

    Ok(FilePreview::Text {
        content: text,
        truncated,
        total_size,
    })
}

/// 指定パスのファイル・フォルダのプレビュー情報を読み取り専用で取得する
#[tauri::command]
pub fn read_file_preview(path: String) -> Result<FilePreview, String> {
    let target = expand_path(&path)?;

    let metadata = fs::metadata(&target).map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            format!("指定されたファイルが見つかりません: {}", target.display())
        } else {
            format!(
                "ファイル情報を取得できませんでした ({}): {err}",
                target.display()
            )
        }
    })?;

    if metadata.is_dir() {
        return Ok(FilePreview::Unsupported {
            reason: "フォルダはプレビューに対応していません".to_string(),
            is_dir: true,
        });
    }

    let total_size = metadata.len();

    if let Some(mime) = detect_image_mime(&target) {
        return read_image_preview(&target, mime, total_size);
    }

    if is_pdf_file(&target) {
        return read_pdf_preview(&target, total_size);
    }

    if is_supported_text_file(&target) {
        return read_text_preview(&target, total_size);
    }

    Ok(FilePreview::Unsupported {
        reason: "このファイル形式はプレビューに対応していません".to_string(),
        is_dir: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::path::PathBuf;
    use std::time::UNIX_EPOCH;

    fn create_temp_test_dir(label: &str) -> Result<PathBuf, String> {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir()
            .join("paneglide_phase4_preview_test")
            .join(format!("{}_{}_{}", label, std::process::id(), nanos));
        fs::create_dir_all(&dir)
            .map_err(|err| format!("テスト用ディレクトリの作成に失敗しました: {err}"))?;
        Ok(dir)
    }

    #[test]
    fn encode_base64_matches_rfc4648_vectors() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foob"), "Zm9vYg==");
        assert_eq!(encode_base64(b"fooba"), "Zm9vYmE=");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn read_file_preview_reads_normal_text_file() -> Result<(), String> {
        let dir = create_temp_test_dir("text_normal")?;
        let file_path = dir.join("sample.ts");
        let content = "const greeting: string = 'こんにちは';\n";
        fs::write(&file_path, content).map_err(|err| err.to_string())?;

        let result = read_file_preview(file_path.to_string_lossy().into_owned())?;
        assert_eq!(
            result,
            FilePreview::Text {
                content: content.to_string(),
                truncated: false,
                total_size: content.len() as u64,
            }
        );
        Ok(())
    }

    #[test]
    fn read_file_preview_truncates_large_utf8_text_safely() -> Result<(), String> {
        let dir = create_temp_test_dir("text_large_utf8")?;
        let file_path = dir.join("large.txt");

        // 3バイトの日本語文字を繰り返し、200KB 境界をまたぐようにする
        let unit = "あ";
        let repeat_count = (MAX_TEXT_PREVIEW_BYTES / unit.len()) + 50;
        let full_text = unit.repeat(repeat_count);
        fs::write(&file_path, full_text.as_bytes()).map_err(|err| err.to_string())?;

        let result = read_file_preview(file_path.to_string_lossy().into_owned())?;
        match result {
            FilePreview::Text {
                content,
                truncated,
                total_size,
            } => {
                assert!(truncated);
                assert_eq!(total_size, full_text.len() as u64);
                assert!(content.len() <= MAX_TEXT_PREVIEW_BYTES);
                assert!(content.chars().all(|ch| ch == 'あ'));
            }
            other => return Err(format!("予期しないプレビュー結果: {other:?}")),
        }
        Ok(())
    }

    #[test]
    fn read_file_preview_rejects_invalid_utf8_in_text_extension() -> Result<(), String> {
        let dir = create_temp_test_dir("text_invalid_utf8")?;
        let file_path = dir.join("broken.log");
        let mut file = File::create(&file_path).map_err(|err| err.to_string())?;
        file.write_all(&[0xff, 0xfe, 0x00, 0x80])
            .map_err(|err| err.to_string())?;

        let result = read_file_preview(file_path.to_string_lossy().into_owned())?;
        assert!(matches!(
            result,
            FilePreview::Unsupported { is_dir: false, .. }
        ));
        Ok(())
    }

    #[test]
    fn read_file_preview_reads_image_as_base64_data_url() -> Result<(), String> {
        let dir = create_temp_test_dir("image_svg")?;
        let file_path = dir.join("icon.svg");
        let svg_bytes = b"<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>";
        fs::write(&file_path, svg_bytes).map_err(|err| err.to_string())?;

        let result = read_file_preview(file_path.to_string_lossy().into_owned())?;
        assert_eq!(
            result,
            FilePreview::Image {
                data_url: format!("data:image/svg+xml;base64,{}", encode_base64(svg_bytes)),
                mime_type: "image/svg+xml".to_string(),
                total_size: svg_bytes.len() as u64,
            }
        );
        Ok(())
    }

    #[test]
    fn read_file_preview_rejects_oversized_image() -> Result<(), String> {
        let dir = create_temp_test_dir("image_oversized")?;
        let file_path = dir.join("huge.png");
        let file = File::create(&file_path).map_err(|err| err.to_string())?;
        file.set_len(MAX_IMAGE_PREVIEW_BYTES + 1)
            .map_err(|err| err.to_string())?;

        let result = read_file_preview(file_path.to_string_lossy().into_owned())?;
        assert!(matches!(
            result,
            FilePreview::Unsupported { is_dir: false, .. }
        ));
        Ok(())
    }

    #[test]
    fn read_file_preview_returns_unsupported_for_directory() -> Result<(), String> {
        let dir = create_temp_test_dir("directory")?;
        let sub_dir = dir.join("folder");
        fs::create_dir_all(&sub_dir).map_err(|err| err.to_string())?;

        let result = read_file_preview(sub_dir.to_string_lossy().into_owned())?;
        assert!(matches!(
            result,
            FilePreview::Unsupported { is_dir: true, .. }
        ));
        Ok(())
    }

    #[test]
    fn read_file_preview_returns_unsupported_for_unknown_extension() -> Result<(), String> {
        let dir = create_temp_test_dir("unknown_ext")?;
        let file_path = dir.join("archive.zip");
        fs::write(&file_path, b"PK\x03\x04").map_err(|err| err.to_string())?;

        let result = read_file_preview(file_path.to_string_lossy().into_owned())?;
        assert!(matches!(
            result,
            FilePreview::Unsupported { is_dir: false, .. }
        ));
        Ok(())
    }

    #[test]
    fn read_file_preview_reads_pdf_as_base64() -> Result<(), String> {
        let dir = create_temp_test_dir("pdf_normal")?;
        let file_path = dir.join("document.PDF");
        let pdf_bytes = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF";
        fs::write(&file_path, pdf_bytes).map_err(|err| err.to_string())?;

        let result = read_file_preview(file_path.to_string_lossy().into_owned())?;
        assert_eq!(
            result,
            FilePreview::Pdf {
                data_base64: encode_base64(pdf_bytes),
                total_size: pdf_bytes.len() as u64,
            }
        );
        Ok(())
    }

    #[test]
    fn read_file_preview_rejects_oversized_pdf() -> Result<(), String> {
        let dir = create_temp_test_dir("pdf_oversized")?;
        let file_path = dir.join("huge.pdf");
        let file = File::create(&file_path).map_err(|err| err.to_string())?;
        file.set_len(MAX_PDF_PREVIEW_BYTES + 1)
            .map_err(|err| err.to_string())?;

        let result = read_file_preview(file_path.to_string_lossy().into_owned())?;
        assert!(matches!(
            result,
            FilePreview::Unsupported { is_dir: false, .. }
        ));
        Ok(())
    }

    #[test]
    fn read_file_preview_reads_extended_image_formats() -> Result<(), String> {
        let dir = create_temp_test_dir("extended_images")?;
        let cases = [
            ("photo.HEIC", "image/heic", b"heic-dummy".as_slice()),
            ("sample.heif", "image/heif", b"heif-dummy".as_slice()),
            ("scan.TIFF", "image/tiff", b"tiff-dummy".as_slice()),
            ("image.tif", "image/tiff", b"tif-dummy".as_slice()),
            ("modern.AVIF", "image/avif", b"avif-dummy".as_slice()),
            ("favicon.ICO", "image/x-icon", b"ico-dummy".as_slice()),
        ];

        for (file_name, expected_mime, content) in cases {
            let file_path = dir.join(file_name);
            fs::write(&file_path, content).map_err(|err| err.to_string())?;

            let result = read_file_preview(file_path.to_string_lossy().into_owned())?;
            assert_eq!(
                result,
                FilePreview::Image {
                    data_url: format!("data:{expected_mime};base64,{}", encode_base64(content)),
                    mime_type: expected_mime.to_string(),
                    total_size: content.len() as u64,
                }
            );
        }

        Ok(())
    }
}
