import { ActiveDragState } from "../types/dnd";

interface DragGhostProps {
  dragState: ActiveDragState;
}

/** ドラッグ中にカーソルへ追従する軽量ゴースト表示コンポーネント */
export function DragGhost({ dragState }: DragGhostProps) {
  const { items, mode, clientX, clientY, dropTarget } = dragState;
  const isSingle = items.length === 1;
  const icon = isSingle ? (items[0].isDir ? "📁" : "📄") : "🗂️";
  const label = isSingle ? items[0].name : `${items.length} 件の項目`;
  const isInvalid = dropTarget === null;
  const isCopy = mode === "copy";

  return (
    <div
      className={`drag-ghost${isInvalid ? " is-invalid" : ""}`}
      style={{
        transform: `translate3d(${clientX + 14}px, ${clientY + 14}px, 0)`,
      }}
      aria-hidden="true"
    >
      <span className="drag-ghost-icon">{icon}</span>
      <span className="drag-ghost-label">{label}</span>
      {isInvalid ? (
        <span className="drag-ghost-badge invalid">
          <svg
            className="drag-ghost-prohibited"
            viewBox="0 0 14 14"
            width="12"
            height="12"
            fill="none"
            aria-hidden="true"
          >
            <circle cx="7" cy="7" r="5.25" stroke="currentColor" strokeWidth="1.5" />
            <line
              x1="3.3"
              y1="10.7"
              x2="10.7"
              y2="3.3"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
          <span>不可</span>
        </span>
      ) : (
        <span className={`drag-ghost-badge ${isCopy ? "copy" : "move"}`}>
          {isCopy ? (
            <>
              <span className="drag-ghost-plus">+</span>
              <span>コピー</span>
            </>
          ) : (
            <span>移動</span>
          )}
        </span>
      )}
    </div>
  );
}
