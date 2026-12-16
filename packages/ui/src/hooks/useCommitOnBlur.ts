import { type ChangeEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";

/**
 * An input that commits on blur or Enter. While a draft is open, `value` is still the saved value: when another client
 * saves the same setting to something other than the draft, `onSavedChange` is told the new saved value (null once
 * that is no longer so), so the field can say so (EFT-307).
 *
 * A focused field with no edit follows a value saved elsewhere and never writes it back. While the saved value has
 * changed elsewhere under an edit, only an explicit choice settles the draft (EFT-331): Enter writes it
 * over the newer value, Escape takes the newer value. Leaving the field writes nothing and keeps the draft and the
 * notice, so a Tab or a click elsewhere can never overwrite a value the person has not chosen to replace. Should the
 * conflict clear while the field is not focused (the saved value goes back to the one the draft was based on), the
 * draft is committed as leaving the field would have done.
 */
export function useCommitOnBlur(
  value: string,
  onCommit: (next: string) => void,
  normalizeDraft?: (previous: string, next: string) => string,
  onSavedChange?: (saved: string | null) => void,
) {
  const [draft, setDraft] = useState<string | null>(null);
  const valueOnFocus = useRef(value);
  const focused = useRef(false);
  // Only an edit can conflict: a field focused but not changed simply follows a value saved elsewhere.
  const edited = draft !== null && draft !== valueOnFocus.current;
  const elsewhere = edited && draft !== value && value !== valueOnFocus.current ? value : null;
  useEffect(() => { onSavedChange?.(elsewhere); }, [elsewhere]);
  useEffect(() => {
    if (draft === null || edited || value === valueOnFocus.current) return;
    valueOnFocus.current = value;
    setDraft(value);
  }, [value, draft, edited]);

  // A draft left behind during a conflict, whose conflict has since cleared.
  const settle = draft !== null && elsewhere === null && !focused.current;
  useEffect(() => {
    if (!settle || draft === null) return;
    setDraft(null);
    if (draft !== valueOnFocus.current && draft !== value) onCommit(draft);
  }, [settle]);

  return {
    value: draft ?? value,
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      const next = event.target.value;
      setDraft(normalizeDraft ? normalizeDraft(draft ?? value, next) : next);
    },
    onFocus: () => {
      focused.current = true;
      // Coming back to a draft kept through a conflict keeps it, and what it was based on.
      if (draft !== null) return;
      valueOnFocus.current = value;
      setDraft(value);
    },
    onBlur: () => {
      focused.current = false;
      if (elsewhere !== null) return;
      const next = draft ?? value;
      setDraft(null);
      if (next !== valueOnFocus.current && next !== value) {
        onCommit(next);
      }
    },
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter") {
        event.preventDefault();
        if (elsewhere !== null && draft !== null) {
          // The person chose to write their edit over the value saved elsewhere.
          const next = draft;
          valueOnFocus.current = value;
          setDraft(null);
          onCommit(next);
        }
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
