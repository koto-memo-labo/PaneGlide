import { useCallback, useRef, useState } from "react";

const STORAGE_KEY = "paneglide:show-hidden-files:v1";

/** localStorage から隠しファイル表示設定を安全に読み込む（不正値は false へフォールバック） */
function loadShowHiddenFiles(): boolean {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) {
      return false;
    }
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "boolean" ? parsed : false;
  } catch {
    return false;
  }
}

/** localStorage へ隠しファイル表示設定を安全に保存する */
function saveShowHiddenFiles(value: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // ストレージ制限や無効環境でもアプリを継続させる
  }
}

/** 隠しファイル・フォルダの表示／非表示状態と永続化を管理するフック */
export function useShowHiddenFiles() {
  const [showHidden, setShowHidden] = useState<boolean>(() =>
    loadShowHiddenFiles(),
  );
  const showHiddenRef = useRef<boolean>(showHidden);
  showHiddenRef.current = showHidden;

  const toggleShowHidden = useCallback(() => {
    const next = !showHiddenRef.current;
    showHiddenRef.current = next;
    setShowHidden(next);
    saveShowHiddenFiles(next);
  }, []);

  return {
    showHidden,
    toggleShowHidden,
  };
}
