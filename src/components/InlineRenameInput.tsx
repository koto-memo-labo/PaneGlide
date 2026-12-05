import { KeyboardEvent, useEffect, useRef, useState } from "react";

interface InlineRenameInputProps {
  initialName: string;
  isDir: boolean;
  onCommit: (newName: string) => void;
  onCancel: () => void;
}

/** ファイル・フォルダのインラインリネーム用入力コンポーネント */
export function InlineRenameInput({
  initialName,
  isDir,
  onCommit,
  onCancel,
}: InlineRenameInputProps) {
  const [value, setValue] = useState(initialName);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const doneRef = useRef(false);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) {
      return;
    }
    input.focus({ preventScroll: true });

    if (isDir) {
      input.select();
      return;
    }

    const lastDot = initialName.lastIndexOf(".");
    if (lastDot > 0 && lastDot < initialName.length - 1) {
      input.setSelectionRange(0, lastDot);
    } else {
      input.select();
    }
  }, [initialName, isDir]);

  const handleCommit = () => {
    if (doneRef.current) {
      return;
    }
    doneRef.current = true;
    onCommit(value);
  };

  const handleCancel = () => {
    if (doneRef.current) {
      return;
    }
    doneRef.current = true;
    onCancel();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();

    if (event.nativeEvent.isComposing) {
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      handleCommit();
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      handleCancel();
    }
  };

  return (
    <input
      ref={inputRef}
      type="text"
      className="rename-input"
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={handleKeyDown}
      onBlur={handleCommit}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
      aria-label="新しい名前"
      spellCheck={false}
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize="off"
      writingsuggestions="false"
    />
  );
}
