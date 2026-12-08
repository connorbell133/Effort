import * as React from "react";

// Replaces t3code's hook, which also copied HTML and PNG flavours through its own runtime. Text only.
export function useCopyToClipboard(_options?: { target?: unknown; timeout?: number }) {
  const [isCopied, setIsCopied] = React.useState(false);
  const timer = React.useRef<ReturnType<typeof setTimeout>>(undefined);
  React.useEffect(() => () => clearTimeout(timer.current), []);
  const copyToClipboard = (value: string) =>
    navigator.clipboard.writeText(value).then(() => {
      setIsCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setIsCopied(false), _options?.timeout ?? 2000);
    }, console.error);
  return { copyToClipboard, isCopied };
}
