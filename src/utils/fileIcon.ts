import { FileIconKind } from "../types/file";

export type { FileIconKind } from "../types/file";

/** 拡張子なし・ドット始まりの代表コード／設定ファイル名（小文字） */
const CODE_FILENAMES: ReadonlySet<string> = new Set([
  "readme",
  "license",
  "makefile",
  "dockerfile",
  ".gitignore",
  ".gitattributes",
  ".dockerignore",
  ".editorconfig",
  ".npmrc",
  ".prettierrc",
  ".eslintrc",
  ".env",
]);

/** 小文字拡張子（ドット付き）からアイコン種別への対応表 */
const EXTENSION_TO_ICON_KIND: Readonly<Record<string, FileIconKind>> = {
  // 画像
  ".png": "image",
  ".jpg": "image",
  ".jpeg": "image",
  ".gif": "image",
  ".webp": "image",
  ".svg": "image",
  ".heic": "image",
  ".heif": "image",
  ".bmp": "image",
  ".tif": "image",
  ".tiff": "image",
  ".avif": "image",
  ".ico": "image",

  // PDF
  ".pdf": "pdf",

  // テキスト
  ".txt": "text",
  ".md": "text",
  ".markdown": "text",
  ".rtf": "text",
  ".log": "text",

  // コード・設定
  ".ts": "code",
  ".tsx": "code",
  ".js": "code",
  ".jsx": "code",
  ".mjs": "code",
  ".cjs": "code",
  ".rs": "code",
  ".py": "code",
  ".go": "code",
  ".swift": "code",
  ".c": "code",
  ".cpp": "code",
  ".h": "code",
  ".hpp": "code",
  ".java": "code",
  ".kt": "code",
  ".rb": "code",
  ".php": "code",
  ".html": "code",
  ".htm": "code",
  ".css": "code",
  ".scss": "code",
  ".json": "code",
  ".toml": "code",
  ".yml": "code",
  ".yaml": "code",
  ".xml": "code",
  ".sh": "code",
  ".zsh": "code",
  ".bash": "code",
  ".sql": "code",
  ".env": "code",

  // スプレッドシート
  ".xlsx": "spreadsheet",
  ".xls": "spreadsheet",
  ".csv": "spreadsheet",
  ".tsv": "spreadsheet",
  ".numbers": "spreadsheet",

  // ドキュメント
  ".doc": "document",
  ".docx": "document",
  ".pages": "document",
  ".odt": "document",

  // プレゼンテーション
  ".ppt": "presentation",
  ".pptx": "presentation",
  ".key": "presentation",
  ".odp": "presentation",

  // アーカイブ・パッケージ
  ".zip": "archive",
  ".tar": "archive",
  ".gz": "archive",
  ".tgz": "archive",
  ".bz2": "archive",
  ".xz": "archive",
  ".7z": "archive",
  ".rar": "archive",
  ".dmg": "archive",
  ".pkg": "archive",

  // 動画
  ".mp4": "video",
  ".mov": "video",
  ".mkv": "video",
  ".avi": "video",
  ".webm": "video",
  ".m4v": "video",
  ".wmv": "video",

  // 音声
  ".mp3": "audio",
  ".wav": "audio",
  ".m4a": "audio",
  ".flac": "audio",
  ".aac": "audio",
  ".ogg": "audio",
  ".wma": "audio",
};

/** ファイル名とディレクトリフラグからアイコン種別を判定する */
export function resolveFileIconKind(
  name: string,
  isDir: boolean,
): FileIconKind {
  if (isDir) {
    return "folder";
  }

  const lowerName = name.toLowerCase();
  if (CODE_FILENAMES.has(lowerName) || lowerName.startsWith(".env.")) {
    return "code";
  }

  const lastDot = lowerName.lastIndexOf(".");
  if (lastDot > 0 && lastDot < lowerName.length - 1) {
    const ext = lowerName.slice(lastDot);
    const matched = EXTENSION_TO_ICON_KIND[ext];
    if (matched !== undefined) {
      return matched;
    }
  }

  return "generic";
}

/** macOS のアプリケーションバンドル（.app ディレクトリ）かどうかを判定する */
export function isAppBundle(name: string, isDir: boolean): boolean {
  return isDir && name.length > 4 && name.toLowerCase().endsWith(".app");
}
