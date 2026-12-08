// Code highlighting for chat code blocks, loaded on the first one (ChatMarkdown imports this module lazily).
// t3code highlights through @pierre/diffs (Shiki plus WASM lexers); here plain Shiki with its JavaScript regex engine
// (no WASM) and the same Pierre themes, both at once: the page's .dark class picks the colors (index.css).
import pierreDark from "@pierre/theme/pierre-dark";
import pierreLight from "@pierre/theme/pierre-light";
import { createHighlighterCore, type HighlighterCore, type ThemeRegistrationRaw } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { bundledLanguages, type BundledLanguage } from "shiki/langs";

let highlighter: Promise<HighlighterCore> | null = null;

/** Highlighted HTML, with --shiki-light / --shiki-dark on every token; a language Shiki does not know is plain text. */
export async function highlight(code: string, language: string): Promise<string> {
  // Pierre's themes are VS Code themes, which Shiki takes as they are.
  const themes = [pierreLight, pierreDark] as unknown as ThemeRegistrationRaw[];
  highlighter ??= createHighlighterCore({ themes, langs: [], engine: createJavaScriptRegexEngine() });
  const h = await highlighter;
  const lang = language.toLowerCase();
  const known = Object.hasOwn(bundledLanguages, lang);
  if (known && !h.getLoadedLanguages().includes(lang)) await h.loadLanguage(bundledLanguages[lang as BundledLanguage]);
  return h.codeToHtml(code, {
    lang: known ? lang : "text",
    themes: { light: "pierre-light", dark: "pierre-dark" },
    defaultColor: false,
  });
}
