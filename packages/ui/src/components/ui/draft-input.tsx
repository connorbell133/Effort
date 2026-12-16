import { useCommitOnBlur } from "../../hooks/useCommitOnBlur";
import { Input, type InputProps } from "./input";

export type DraftInputProps = Omit<InputProps, "value" | "onChange" | "defaultValue"> & {
  readonly value: string;
  readonly onCommit: (next: string) => void;
  readonly normalizeDraft?: (previous: string, next: string) => string;
  /** The saved value when it changed elsewhere while this field holds a draft; null when it did not or the draft closed. */
  readonly onSavedChange?: (saved: string | null) => void;
};

/** Commit drafts without settings-wide rerenders or server round trips per keystroke. */
export function DraftInput({ value, onCommit, normalizeDraft, onSavedChange, ...rest }: DraftInputProps) {
  const bag = useCommitOnBlur(value, onCommit, normalizeDraft, onSavedChange);
  return <Input {...rest} {...bag} />;
}
