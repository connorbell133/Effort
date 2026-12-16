// What a typed font family does to the Appearance font settings (EFT-294). One rule for every value: an empty field is
// the default font; a value the device can use is applied and saved; any other value is refused with its reason, and
// the font in use (the last one applied) stays. Pure: the device's font probes are passed in, so it is tested without
// a DOM.

/** The longest font family list the field takes (its input's maxLength). */
export const FONT_FAMILY_MAX = 200;

export type FontFamilyVerdict =
  | { readonly kind: "default" }
  | { readonly kind: "apply"; readonly value: string }
  | { readonly kind: "refused"; readonly reason: string };

export interface FontProbes {
  /** Whether the device renders `family` with a font of its own, not a fallback. */
  readonly available: (family: string) => boolean;
  /** Whether `family` draws every glyph at the same width. */
  readonly monospace: (family: string) => boolean;
}

/** `text` as the user typed it, shortened for a message. */
const shown = (text: string) => (text.length > 40 ? `${text.slice(0, 40)}…` : text);

/**
 * The verdict on `input`: a comma-separated list of family names, as CSS font-family takes them. Characters that end a
 * CSS declaration or block (; { } \) and control characters are refused before the device is asked; quotes may wrap a
 * whole name only.
 */
export function fontFamilyVerdict(input: string, requireMonospace: boolean, probes: FontProbes): FontFamilyVerdict {
  const value = input.trim();
  if (!value) return { kind: "default" };
  if (value.length > FONT_FAMILY_MAX) return { kind: "refused", reason: `${FONT_FAMILY_MAX} characters at most.` };
  const bad = [...new Set(value.match(/[;{}\\<>\u0000-\u001f\u007f]/g) ?? [])];
  if (bad.length)
    return {
      kind: "refused",
      reason: `Font names can't contain ${bad.map((c) => (/[\u0000-\u001f\u007f]/.test(c) ? "control characters" : `“${c}”`)).join(" or ")}.`,
    };
  const names = value.split(",").map((name) => name.trim());
  if (names.some((name) => !name)) return { kind: "refused", reason: "A name is missing between two commas." };
  if (names.some((name) => /["']/.test(name.replace(/^(["'])(.*)\1$/, "$2"))))
    return { kind: "refused", reason: "Quotes may only wrap a whole font name, as in \"My Font\"." };
  if (!probes.available(value))
    return { kind: "refused", reason: `${shown(value)} is not installed on this device.` };
  if (requireMonospace && !probes.monospace(value))
    return { kind: "refused", reason: `${shown(value)} is not a monospaced font.` };
  return { kind: "apply", value };
}
