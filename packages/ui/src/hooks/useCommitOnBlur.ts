import { type ChangeEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";

/**
 * An input that commits on blur or Enter. While a draft is open, `value` is still the saved value: when another client
 * saves the same setting, `onSavedChange` is told the new saved value (null once the draft closes), so the field can
 * say so before the person's edit replaces it (EFT-307). With no draft open the input simply shows the new value.
 */
export function useCommitOnBlur(
  value: string,
  onCommit: (next: string) => void,
  normalizeDraft?: (previous: string, next: string) => string,
  onSavedChange?: (saved: string | null) => void,
) {
  const [draft, setDraft] = useState<string | null>(null);
  const valueOnFocus = useRef(value);
  const open = draft !== null;
  const elsewhere = open && value !== valueOnFocus.current ? value : null;
  useEffect(() => { onSavedChange?.(elsewhere); }, [elsewhere]);

  return {
    value: draft ?? value,
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      const next = event.target.value;
      setDraft(normalizeDraft ? normalizeDraft(draft ?? value, next) : next);
    },
    onFocus: () => {
      valueOnFocus.current = value;
      setDraft(value);
    },
    onBlur: () => {
      const next = draft ?? value;
      setDraft(null);
      // A draft opened on a value saved elsewhere since still commits when it differs from what is saved now: the
      // field said the saved value changed, so this is the person's choice, not a silent overwrite.
      if (next !== valueOnFocus.current && next !== value) {
        onCommit(next);
      }
    },
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter") {
        event.preventDefault();
        (event.target as HTMLInputElement).blur();
      } else if (event.key === "Escape" && draft !== null && (draft !== value || elsewhere !== null)) {
        // Escape throws the edit away and writes nothing, taking the saved value (also one saved elsewhere meanwhile).
        // Only this first Escape is held back from the dialog around the field (Settings): with nothing left to
        // discard, the next one closes it as usual.
        event.preventDefault();
        event.stopPropagation();
        valueOnFocus.current = value;
        setDraft(value);
      }
    },
  };
}
