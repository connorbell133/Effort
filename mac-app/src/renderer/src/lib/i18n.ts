import type { ReactNode } from "react";

// Stands in for gt-react, which the copied components were written against. English only:
// gt`Copied ${{ n }}` interpolates each `{ name: value }` placeholder's value.
type Tag = (strings: TemplateStringsArray, ...values: Array<Record<string, unknown>>) => string;
const tag: Tag = (strings, ...values) =>
  strings.reduce((out, s, i) => out + s + (i < values.length ? String(Object.values(values[i]!)[0]) : ""), "");
type Gt = Tag & ((options: { context: string }) => Tag);
const gt: Gt = ((first: TemplateStringsArray | { context: string }, ...rest: Array<Record<string, unknown>>) =>
  "raw" in first ? tag(first, ...rest) : tag) as Gt;

export type Msg = string;
/** msg("text"), msg`text ${{ n }}` or msg({ context })`text`. */
export const msg = ((first: string | TemplateStringsArray | { context: string }, ...rest: Array<Record<string, unknown>>) =>
  typeof first === "string" ? first : (gt as (...a: unknown[]) => unknown)(first, ...rest)) as Gt & ((text: string) => Msg);
export const m = (text: Msg): string => text;
export const useGT = (): Gt => gt;
export const useMessages = () => m;
export const T = ({ children }: { children?: ReactNode }) => children;
export const Var = ({ children }: { children?: ReactNode }) => children;
