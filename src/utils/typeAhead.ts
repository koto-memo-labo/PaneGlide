import { FileEntry } from "../types/file";
import { TypeAheadSearchParams, TypeAheadSearchResult } from "../types/pane";

export const TYPE_AHEAD_RESET_MS = 800;

/** NFC 正規化と小文字化により大文字・小文字および NFD ファイル名差を吸収する */
export function normalizeTypeAheadText(text: string): string {
  return text.normalize("NFC").toLowerCase();
}

/** IME 変換中または変換確定途中のキーボードイベントか判定する */
export function isImeComposingKeyEvent(event: KeyboardEvent): boolean {
  return event.isComposing || event.key === "Process" || event.keyCode === 229;
}

/** タイプアヘッド検索の対象となる印字可能な単一文字入力か判定する */
export function isTypeAheadPrintableKey(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) {
    return false;
  }
  if (isImeComposingKeyEvent(event)) {
    return false;
  }
  // Space キーはクイックプレビュー優先のため対象外とする
  if (event.key === " " || event.code === "Space") {
    return false;
  }
  if (event.key.length !== 1) {
    return false;
  }
  const code = event.key.charCodeAt(0);
  if (code < 0x20 || code === 0x7f) {
    return false;
  }
  return true;
}

/** タイプアヘッドバッファをリセットすべきキー操作か判定する */
export function isTypeAheadResetKey(event: KeyboardEvent): boolean {
  if (isImeComposingKeyEvent(event)) {
    return false;
  }
  if (
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.key === "Meta" ||
    event.key === "Control" ||
    event.key === "Alt"
  ) {
    return true;
  }
  if (event.key === " " || event.code === "Space") {
    return true;
  }
  return (
    event.key === "Escape" ||
    event.key === "ArrowUp" ||
    event.key === "ArrowDown" ||
    event.key === "ArrowLeft" ||
    event.key === "ArrowRight" ||
    event.key === "Enter" ||
    event.key === "Backspace" ||
    event.key === "Delete" ||
    event.key === "F2" ||
    event.key === "Tab"
  );
}

/** バッファ内がすべて同一文字の繰り返しになっているか判定する */
function isRepeatedSameChar(buffer: string, normalizedChar: string): boolean {
  if (
    normalizedChar.length === 0 ||
    buffer.length <= normalizedChar.length ||
    buffer.length % normalizedChar.length !== 0
  ) {
    return false;
  }
  return buffer === normalizedChar.repeat(buffer.length / normalizedChar.length);
}

/** 指定インデックスを起点として一覧の末尾→先頭へ循環しながら前方一致項目を検索する */
function findPrefixMatch(
  entries: readonly FileEntry[],
  normalizedQuery: string,
  startIndex: number,
): FileEntry | null {
  if (entries.length === 0 || normalizedQuery.length === 0) {
    return null;
  }
  const normalizedStart =
    ((startIndex % entries.length) + entries.length) % entries.length;
  for (let offset = 0; offset < entries.length; offset += 1) {
    const entry = entries[(normalizedStart + offset) % entries.length];
    if (normalizeTypeAheadText(entry.name).startsWith(normalizedQuery)) {
      return entry;
    }
  }
  return null;
}

/** タイプアヘッド入力の次バッファと選択移動先パスを解決する */
export function resolveTypeAheadMatch({
  entries,
  focusedPath,
  previousBuffer,
  key,
}: TypeAheadSearchParams): TypeAheadSearchResult {
  const normalizedChar = normalizeTypeAheadText(key);
  if (entries.length === 0 || normalizedChar.length === 0) {
    return { nextBuffer: "", matchedPath: null };
  }

  const currentIndex =
    focusedPath !== null
      ? entries.findIndex((entry) => entry.path === focusedPath)
      : -1;
  const nextBuffer = previousBuffer + normalizedChar;

  // 新規 1 文字打鍵時は、現在フォーカス項目の次から循環検索する（未選択時は先頭から）
  if (previousBuffer.length === 0) {
    const startIndex = currentIndex >= 0 ? (currentIndex + 1) % entries.length : 0;
    const matched = findPrefixMatch(entries, normalizedChar, startIndex);
    return {
      nextBuffer: matched !== null ? nextBuffer : "",
      matchedPath: matched?.path ?? null,
    };
  }

  // 同一文字連打時は連結文字列での順方向検索を優先し、一致がなければ単一文字で次候補へ循環する
  if (isRepeatedSameChar(nextBuffer, normalizedChar)) {
    const concatStartIndex = currentIndex >= 0 ? currentIndex : 0;
    const concatMatched = findPrefixMatch(entries, nextBuffer, concatStartIndex);
    if (concatMatched !== null) {
      return {
        nextBuffer,
        matchedPath: concatMatched.path,
      };
    }
    const cycleStartIndex =
      currentIndex >= 0 ? (currentIndex + 1) % entries.length : 0;
    const singleMatched = findPrefixMatch(entries, normalizedChar, cycleStartIndex);
    return {
      nextBuffer: singleMatched !== null ? nextBuffer : "",
      matchedPath: singleMatched?.path ?? null,
    };
  }

  // 2 文字目以降の連続入力は現在位置を含めて順方向検索し、一致し続ける項目はその場に留める
  const forwardStartIndex = currentIndex >= 0 ? currentIndex : 0;
  const matched = findPrefixMatch(entries, nextBuffer, forwardStartIndex);
  if (matched !== null) {
    return {
      nextBuffer,
      matchedPath: matched.path,
    };
  }

  // 連結文字列で一致しない場合は今回打鍵した単一文字で次候補から循環フォールバック検索する
  const fallbackStartIndex =
    currentIndex >= 0 ? (currentIndex + 1) % entries.length : 0;
  const fallbackMatched = findPrefixMatch(
    entries,
    normalizedChar,
    fallbackStartIndex,
  );
  if (fallbackMatched !== null) {
    return {
      nextBuffer: normalizedChar,
      matchedPath: fallbackMatched.path,
    };
  }

  return {
    nextBuffer: "",
    matchedPath: null,
  };
}
