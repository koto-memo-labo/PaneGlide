import { invoke } from "@tauri-apps/api/core";
import { DirectoryListing } from "../types/file";
import { buildFallbackParentCandidates } from "./path";

/** エラーメッセージが対象ディレクトリの消失・非ディレクトリを示すか判定する */
export function isMissingDirectoryError(error: unknown): boolean {
  const message = String(error);
  return (
    message.includes("指定されたパスが存在しません") ||
    message.includes("指定されたパスはフォルダではありません")
  );
}

/** 消失・移動されたディレクトリから安全に退避できる存在する最も近い親フォルダの一覧を取得する */
export async function resolveFallbackParentListing(
  targetPath: string,
  homePath: string,
): Promise<DirectoryListing | null> {
  const candidates = buildFallbackParentCandidates(targetPath, homePath);
  for (const candidate of candidates) {
    try {
      return await invoke<DirectoryListing>("list_directory", {
        path: candidate,
      });
    } catch {
      // 到達できない親候補はスキップし、次の親・ホーム・ルートへフォールバックする
    }
  }
  return null;
}

/** 消失・移動されたディレクトリから安全に退避できる存在する最も近い親フォルダのパスを決定する */
export async function resolveFallbackParentDir(
  targetPath: string,
  homePath: string,
): Promise<string> {
  const listing = await resolveFallbackParentListing(targetPath, homePath);
  if (listing !== null) {
    return listing.current_path;
  }
  return homePath.length > 0 ? homePath : "/";
}
