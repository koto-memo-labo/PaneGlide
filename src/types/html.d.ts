import "react";

declare module "react" {
  interface HTMLAttributes<T> {
    /** HTML 標準の writingsuggestions 属性（WebKit での文章補完・予測変換を抑止する） */
    writingsuggestions?: "true" | "false" | "";
  }
}
