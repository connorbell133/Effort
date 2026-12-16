// Compile-time only: a method the browser gateway does not offer must be optional in the UI's Bridge type. Then
// TypeScript makes every component check `api.x` before calling it, and the browser's honest `api` (packages/ui
// lib/bridge.ts) leaves it undefined, so the UI hides or explains the feature instead of failing on use (EFT-279).
import type { BrowserUnsupportedMethod } from "@effort/gateway";
import type { Bridge } from "@effort/ui/bridge";

/** The Bridge methods declared as always present. */
type AlwaysPresent = { [K in keyof Bridge]-?: object extends Pick<Bridge, K> ? never : K }[keyof Bridge];
type DeclaredPresentButNotRouted = Extract<AlwaysPresent, BrowserUnsupportedMethod>;

// A type error here names a method to make optional in packages/ui/src/shared/effort.ts (and to check at its call sites).
export const browserUnsupportedAreOptional: [DeclaredPresentButNotRouted] extends [never] ? true : DeclaredPresentButNotRouted = true;
