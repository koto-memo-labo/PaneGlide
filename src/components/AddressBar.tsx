import {
  FocusEvent,
  FormEvent,
  KeyboardEvent,
  MouseEvent,
  RefObject,
  useEffect,
  useRef,
  useState,
} from "react";

interface AddressBarProps {
  activeTabId: string;
  currentPath: string;
  resetSeq: number;
  canGoBack: boolean;
  canGoForward: boolean;
  canGoUp: boolean;
  isContextTarget: boolean;
  isCreateFolderDisabled: boolean;
  onBack: () => void;
  onForward: () => void;
  onUp: () => void;
  onNavigate: (path: string) => void;
  onAddressContextMenu: (event: MouseEvent<HTMLInputElement>) => void;
  onCreateNewFolder: () => void;
  inputRef: RefObject<HTMLInputElement | null>;
}

/** 戻る・進む・上へボタンと直接入力対応アドレスバーを表示するコンポーネント */
export function AddressBar({
  activeTabId,
  currentPath,
  resetSeq,
  canGoBack,
  canGoForward,
  canGoUp,
  isContextTarget,
  isCreateFolderDisabled,
  onBack,
  onForward,
  onUp,
  onNavigate,
  onAddressContextMenu,
  onCreateNewFolder,
  inputRef,
}: AddressBarProps) {
  const [inputValue, setInputValue] = useState(currentPath);
  const selectOnMouseUpRef = useRef(false);

  useEffect(() => {
    setInputValue(currentPath);
  }, [currentPath, activeTabId, resetSeq]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = inputValue.trim();
    if (trimmed.length === 0) {
      setInputValue(currentPath);
      inputRef.current?.blur();
      return;
    }
    onNavigate(trimmed);
    inputRef.current?.blur();
  };

  const handleMouseDown = (event: MouseEvent<HTMLInputElement>) => {
    // 未フォーカス状態からの左クリック時のみ、直後の初回 mouseup で全選択を維持する
    selectOnMouseUpRef.current =
      event.button === 0 && document.activeElement !== event.currentTarget;
  };

  const handleFocus = (event: FocusEvent<HTMLInputElement>) => {
    event.currentTarget.select();
  };

  const handleMouseUp = (event: MouseEvent<HTMLInputElement>) => {
    if (selectOnMouseUpRef.current) {
      event.preventDefault();
      event.currentTarget.select();
      selectOnMouseUpRef.current = false;
    }
  };

  const handleBlur = () => {
    selectOnMouseUpRef.current = false;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    selectOnMouseUpRef.current = false;
    if (event.key === "Escape") {
      event.preventDefault();
      setInputValue(currentPath);
      inputRef.current?.blur();
    }
  };

  return (
    <header
      className="toolbar"
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="nav-buttons">
        <button
          type="button"
          className="nav-button"
          onClick={onBack}
          disabled={!canGoBack}
          title="戻る"
          aria-label="戻る"
        >
          ←
        </button>
        <button
          type="button"
          className="nav-button"
          onClick={onForward}
          disabled={!canGoForward}
          title="進む"
          aria-label="進む"
        >
          →
        </button>
        <button
          type="button"
          className="nav-button"
          onClick={onUp}
          disabled={!canGoUp}
          title="上の階層へ (Backspace)"
          aria-label="上の階層へ"
        >
          ↑
        </button>
      </div>

      <div className="toolbar-separator" aria-hidden="true" />

      <button
        type="button"
        className="nav-button toolbar-action-button"
        onClick={onCreateNewFolder}
        disabled={isCreateFolderDisabled}
        title="新しいフォルダ (⌘⇧N)"
        aria-label="新しいフォルダ"
      >
        <svg
          className="toolbar-action-icon"
          viewBox="0 0 16 16"
          width="15"
          height="15"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M1.75 4.25C1.75 3.56 2.31 3 3 3H6.15C6.5 3 6.83 3.15 7.06 3.41L7.85 4.25H13C13.69 4.25 14.25 4.81 14.25 5.5V11.75C14.25 12.44 13.69 13 13 13H3C2.31 13 1.75 12.44 1.75 11.75V4.25Z"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <path
            d="M8 6.75V10.75M6 8.75H10"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      </button>

      <form className="address-form" onSubmit={handleSubmit}>
        <input
          ref={inputRef}
          type="text"
          className={`address-input${isContextTarget ? " context-target" : ""}`}
          value={inputValue}
          onChange={(event) => setInputValue(event.target.value)}
          onMouseDown={handleMouseDown}
          onFocus={handleFocus}
          onMouseUp={handleMouseUp}
          onBlur={handleBlur}
          onKeyDown={handleKeyDown}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onAddressContextMenu(event);
          }}
          placeholder="パスを入力して Enter (Cmd + L)"
          aria-label="現在のパス"
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          writingsuggestions="false"
        />
      </form>
    </header>
  );
}
