import { ExternalDropIndicatorInfo } from "../types/dnd";

interface ExternalDropIndicatorProps {
  indicator: ExternalDropIndicatorInfo;
  placement: "pane" | "sidebar";
}

/** 外部アプリからのドロップ先ホバー時・コピー進行中を示す軽量バッジ */
export function ExternalDropIndicator({
  indicator,
  placement,
}: ExternalDropIndicatorProps) {
  if (indicator.status === "copying") {
    return (
      <div
        className={`external-drop-indicator external-drop-indicator-${placement} is-copying`}
        aria-hidden="true"
      >
        <span className="external-drop-indicator-spinner" />
        <span className="external-drop-indicator-text">
          <span className="external-drop-indicator-suffix">
            コピー中…（{indicator.count}件）
          </span>
        </span>
      </div>
    );
  }

  return (
    <div
      className={`external-drop-indicator external-drop-indicator-${placement}`}
      aria-hidden="true"
    >
      <span className="external-drop-indicator-plus">+</span>
      <span className="external-drop-indicator-text">
        <span className="external-drop-indicator-prefix">「</span>
        <span className="external-drop-indicator-name">{indicator.label}</span>
        <span className="external-drop-indicator-suffix">
          」へコピー（{indicator.count}件）
        </span>
      </span>
    </div>
  );
}
