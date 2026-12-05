import { FileEntry, SortConfig } from "../types/file";

/** エントリの種類ラベルを返す */
export function getFileKind(entry: FileEntry): string {
  if (entry.is_dir) {
    return "フォルダ";
  }

  const lastDot = entry.name.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === entry.name.length - 1) {
    return "ファイル";
  }

  const ext = entry.name.slice(lastDot + 1).toUpperCase();
  return `${ext} ファイル`;
}

/** バイト数を人間が読みやすい単位にフォーマットする */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unitIndex = 0;

  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unitIndex]}`;
}

/** 一覧テーブルのサイズ表示（フォルダは空文字） */
export function formatFileSize(size: number, isDir: boolean): string {
  if (isDir) {
    return "";
  }
  return formatBytes(size);
}

/** ステータスバー用の合計サイズ表示 */
export function formatTotalSize(size: number): string {
  return formatBytes(size);
}

/** UNIX秒タイムスタンプを YYYY/MM/DD HH:mm 形式にフォーマットする */
export function formatModified(timestamp: number | null): string {
  if (timestamp === null) {
    return "";
  }

  const date = new Date(timestamp * 1000);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");

  return `${year}/${month}/${day} ${hours}:${minutes}`;
}

/**
 * フォルダを常に上・ファイルを常に下に配置したうえで、
 * 指定された列と方向でソートした新しい配列を返す
 */
export function sortEntries(
  entries: FileEntry[],
  sort: SortConfig,
): FileEntry[] {
  const factor = sort.direction === "asc" ? 1 : -1;
  const collator = new Intl.Collator("ja", {
    numeric: true,
    sensitivity: "base",
  });

  return [...entries].sort((a, b) => {
    if (a.is_dir !== b.is_dir) {
      return a.is_dir ? -1 : 1;
    }

    let result = 0;
    switch (sort.field) {
      case "name":
        result = collator.compare(a.name, b.name);
        break;
      case "modified": {
        const modA = a.modified ?? 0;
        const modB = b.modified ?? 0;
        result = modA - modB;
        break;
      }
      case "kind":
        result = collator.compare(getFileKind(a), getFileKind(b));
        break;
      case "size":
        result = a.size - b.size;
        break;
    }

    if (result !== 0) {
      return result * factor;
    }
    return collator.compare(a.name, b.name);
  });
}
