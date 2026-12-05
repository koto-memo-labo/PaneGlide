import { COLUMN_KEYS, clampColumnWidth } from "../hooks/useColumnWidths";
import { ColumnKey, ColumnWidths, FileEntry } from "../types/file";
import { formatFileSize, formatModified, getFileKind } from "./format";

/** 詳細表示テーブルの列ラベル定義 */
export const COLUMN_LABELS: Record<ColumnKey, string> = {
  name: "名前",
  modified: "更新日時",
  kind: "種類",
  size: "サイズ",
};

const DEFAULT_HEADER_FONT =
  'normal normal 600 12px -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Segoe UI", sans-serif';
const DEFAULT_CELL_FONT =
  'normal normal 400 13px -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Segoe UI", sans-serif';
const HEADER_ALLOWANCE_PX = 8;
const CELL_ALLOWANCE_PX = 8;

let cachedMeasureContext: CanvasRenderingContext2D | null | undefined;

function getMeasureContext(): CanvasRenderingContext2D | null {
  if (cachedMeasureContext !== undefined) {
    return cachedMeasureContext;
  }
  if (typeof document === "undefined") {
    cachedMeasureContext = null;
    return null;
  }
  try {
    const canvas = document.createElement("canvas");
    cachedMeasureContext = canvas.getContext("2d");
  } catch {
    cachedMeasureContext = null;
  }
  return cachedMeasureContext;
}

function getComputedFont(element: Element | null, fallbackFont: string): string {
  if (element === null || typeof window === "undefined") {
    return fallbackFont;
  }
  const style = window.getComputedStyle(element);
  const fontSize = style.fontSize;
  const fontFamily = style.fontFamily;
  if (!fontSize || !fontFamily) {
    return style.font || fallbackFont;
  }
  const fontStyle = style.fontStyle || "normal";
  const fontVariant = style.fontVariant || "normal";
  const fontWeight = style.fontWeight || "normal";
  return `${fontStyle} ${fontVariant} ${fontWeight} ${fontSize} ${fontFamily}`;
}

function parsePixels(raw: string | undefined, fallback: number): number {
  if (!raw) {
    return fallback;
  }
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function getHorizontalBoxExtras(
  element: Element | null,
  fallbackPadding: number,
  fallbackBorder: number,
): number {
  if (element === null || typeof window === "undefined") {
    return fallbackPadding + fallbackBorder;
  }
  const style = window.getComputedStyle(element);
  const paddingLeft = parsePixels(style.paddingLeft, fallbackPadding / 2);
  const paddingRight = parsePixels(style.paddingRight, fallbackPadding / 2);
  const borderLeft = parsePixels(style.borderLeftWidth, 0);
  const borderRight = parsePixels(style.borderRightWidth, fallbackBorder);
  return paddingLeft + paddingRight + borderLeft + borderRight;
}

function measureTextWidth(
  ctx: CanvasRenderingContext2D | null,
  text: string,
  font: string,
): number {
  if (text.length === 0) {
    return 0;
  }
  if (ctx !== null) {
    ctx.font = font;
    return ctx.measureText(text).width;
  }
  // Canvas コンテキストが利用できない環境向けの安全な概算フォールバック
  let estimatedWidth = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    estimatedWidth += code <= 0x7f ? 7.5 : 13.5;
  }
  return estimatedWidth;
}

function getCellDisplayText(column: ColumnKey, entry: FileEntry): string {
  switch (column) {
    case "name":
      return entry.name;
    case "modified":
      return formatModified(entry.modified);
    case "kind":
      return getFileKind(entry);
    case "size":
      return formatFileSize(entry.size, entry.is_dir);
  }
}

/**
 * 指定列のヘッダーおよび現在表示中の全データ行を計測し、
 * 内容がちょうど収まる列幅（制約範囲でクランプ済み）を算出する
 */
export function measureAutoFitColumnWidth(
  tableElement: HTMLTableElement | null,
  column: ColumnKey,
  entries: readonly FileEntry[],
): number {
  const ctx = getMeasureContext();

  const th = tableElement?.querySelector(`thead th.col-${column}`) ?? null;
  const headerContent = th?.querySelector(".column-header-content") ?? null;
  const headerLabel = th?.querySelector(".column-header-label") ?? th;
  const headerFont = getComputedFont(headerLabel, DEFAULT_HEADER_FONT);
  const headerExtras = getHorizontalBoxExtras(th, 20, 1);
  const headerGap =
    headerContent !== null && typeof window !== "undefined"
      ? parsePixels(
          window.getComputedStyle(headerContent).columnGap ||
            window.getComputedStyle(headerContent).gap,
          4,
        )
      : 4;
  const labelWidth = measureTextWidth(ctx, COLUMN_LABELS[column], headerFont);
  const sortArrowWidth = Math.max(
    measureTextWidth(ctx, " ▲", headerFont),
    measureTextWidth(ctx, " ▼", headerFont),
  );
  const headerWidth = Math.ceil(
    labelWidth +
      headerGap +
      sortArrowWidth +
      headerExtras +
      HEADER_ALLOWANCE_PX,
  );

  if (entries.length === 0) {
    return clampColumnWidth(column, headerWidth);
  }

  const sampleCell =
    tableElement?.querySelector(`tbody tr.file-row td.col-${column}`) ?? null;
  const sampleTextTarget =
    column === "name"
      ? (sampleCell?.querySelector(".entry-name") ?? sampleCell)
      : (sampleCell?.querySelector(".cell-text") ?? sampleCell);
  const cellFont = getComputedFont(
    sampleTextTarget ?? tableElement,
    DEFAULT_CELL_FONT,
  );
  const cellExtras = getHorizontalBoxExtras(sampleCell, 20, 0);

  let prefixWidth = 0;
  if (column === "name") {
    const nameInner =
      sampleCell?.querySelector(".entry-name-hit") ??
      sampleCell?.querySelector(".name-cell-inner") ??
      null;
    const iconEl = sampleCell?.querySelector(".entry-icon") ?? null;
    const measuredIconWidth =
      iconEl !== null ? iconEl.getBoundingClientRect().width : 0;
    const iconWidth = measuredIconWidth > 0 ? measuredIconWidth : 16;
    const nameGap =
      nameInner !== null && typeof window !== "undefined"
        ? parsePixels(
            window.getComputedStyle(nameInner).columnGap ||
              window.getComputedStyle(nameInner).gap,
            6,
          )
        : 6;
    prefixWidth = iconWidth + nameGap;
  }

  let maxTextWidth = 0;
  for (const entry of entries) {
    const text = getCellDisplayText(column, entry);
    if (text.length === 0) {
      continue;
    }
    const width = measureTextWidth(ctx, text, cellFont);
    if (width > maxTextWidth) {
      maxTextWidth = width;
    }
  }

  const cellWidth =
    maxTextWidth > 0
      ? Math.ceil(maxTextWidth + prefixWidth + cellExtras + CELL_ALLOWANCE_PX)
      : 0;

  return clampColumnWidth(column, Math.max(headerWidth, cellWidth));
}

/** すべての列についてオートフィット幅を算出して返す */
export function measureAutoFitAllColumnWidths(
  tableElement: HTMLTableElement | null,
  entries: readonly FileEntry[],
): ColumnWidths {
  const result = {} as ColumnWidths;
  for (const column of COLUMN_KEYS) {
    result[column] = measureAutoFitColumnWidth(tableElement, column, entries);
  }
  return result;
}
