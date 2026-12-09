import { isAppUrl } from "./links.ts";
export function trustedCredentialFrame(sender: unknown, main: unknown, url: string, expected: string): boolean {
  return sender != null && sender === main && isAppUrl(url, expected);
}
