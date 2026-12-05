/** ファイルプレビュー取得コマンドの戻り値（Rust側 FilePreview と一致） */
export type FilePreview =
  | {
      kind: "text";
      content: string;
      truncated: boolean;
      total_size: number;
    }
  | {
      kind: "image";
      data_url: string;
      mime_type: string;
      total_size: number;
    }
  | {
      kind: "pdf";
      data_base64: string;
      total_size: number;
    }
  | {
      kind: "unsupported";
      reason: string;
      is_dir: boolean;
    };
