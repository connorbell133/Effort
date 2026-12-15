/** The shell command in a code block: one per line, a leading `! ` or `$ ` (how agents suggest them) dropped. */
export function shellCommand(code: string): string {
  return code
    .replace(/\n$/, "")
    .split("\n")
    .map((l) => l.replace(/^\s*[!$]\s+/, ""))
    .join("\n")
    .trim();
}

const SHELL_LANGUAGES = ["sh", "bash", "zsh", "shell", "console", "shellsession", "fish"];

/** A code block worth a Run button: a shell language, or every line a `! cmd` / `$ cmd`. */
export function runnable(code: string, language: string): boolean {
  const lines = code.replace(/\n$/, "").split("\n").filter((l) => l.trim());
  if (!lines.length) return false;
  return SHELL_LANGUAGES.includes(language.toLowerCase()) || lines.every((l) => /^\s*[!$]\s+\S/.test(l));
}
