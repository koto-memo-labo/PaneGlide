/** 連続スラッシュおよび末尾スラッシュを除去してパスを正規化する */
export function normalizePath(rawPath: string): string {
  if (rawPath.length === 0) {
    return "";
  }
  const collapsed = rawPath.replace(/\/+/g, "/");
  if (collapsed === "/") {
    return "/";
  }
  return collapsed.replace(/\/+$/, "");
}

/** 正規化パスから親ディレクトリパスを取り出す */
export function getParentDir(rawPath: string): string {
  const normalized = normalizePath(rawPath);
  if (normalized.length === 0 || normalized === "/") {
    return "/";
  }
  const lastSlash = normalized.lastIndexOf("/");
  if (lastSlash <= 0) {
    return "/";
  }
  return normalized.slice(0, lastSlash);
}

/** 正規化パスから末尾のエントリ名を取り出す */
export function getBaseName(rawPath: string): string {
  const normalized = normalizePath(rawPath);
  if (normalized === "/" || normalized.length === 0) {
    return normalized || "/";
  }
  const lastSlash = normalized.lastIndexOf("/");
  return lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
}

/** パス区切りを考慮して、対象パスが基準パス自身またはその配下であるか厳密に判定する */
export function isSameOrDescendantPath(
  basePath: string,
  targetPath: string,
): boolean {
  const normalizedBase = normalizePath(basePath);
  const normalizedTarget = normalizePath(targetPath);
  if (normalizedBase.length === 0 || normalizedTarget.length === 0) {
    return false;
  }
  if (normalizedBase === normalizedTarget) {
    return true;
  }
  if (normalizedBase === "/") {
    return normalizedTarget.startsWith("/");
  }
  return normalizedTarget.startsWith(`${normalizedBase}/`);
}

/** 基準パスと一致またはその配下にあるパスのプレフィックスを新しいパスへ置換する */
export function replacePathPrefix(
  targetPath: string,
  oldPrefix: string,
  newPrefix: string,
): string {
  if (!isSameOrDescendantPath(oldPrefix, targetPath)) {
    return targetPath;
  }

  const normalizedTarget = normalizePath(targetPath);
  const normalizedOld = normalizePath(oldPrefix);
  const normalizedNew = normalizePath(newPrefix);

  if (normalizedTarget === normalizedOld) {
    return normalizedNew;
  }

  const suffix =
    normalizedOld === "/"
      ? normalizedTarget
      : normalizedTarget.slice(normalizedOld.length);
  if (normalizedNew === "/") {
    return suffix.startsWith("/") ? suffix : `/${suffix}`;
  }
  return `${normalizedNew}${suffix.startsWith("/") ? suffix : `/${suffix}`}`;
}

/** 削除対象フォルダから親・ホーム・ルートへ順に辿る退避先候補パス一覧を生成する */
export function buildFallbackParentCandidates(
  targetPath: string,
  homePath: string,
): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (candidate: string) => {
    const normalized = normalizePath(candidate);
    if (normalized.length === 0 || seen.has(normalized)) {
      return;
    }
    seen.add(normalized);
    candidates.push(normalized);
  };

  let current = normalizePath(targetPath);
  if (current.length > 0 && current !== "/") {
    let parent = getParentDir(current);
    while (true) {
      pushUnique(parent);
      if (parent === "/") {
        break;
      }
      current = parent;
      parent = getParentDir(current);
    }
  }

  if (homePath.length > 0) {
    pushUnique(homePath);
  }
  pushUnique("/");

  return candidates;
}
