import { type CxOptions, cx } from "class-variance-authority";
import { extendTailwindMerge } from "tailwind-merge";

// Register extra font sizes so tailwind-merge does not treat text-2xs as a color, and the extra radii as radii.
const twMerge = extendTailwindMerge({
  extend: { theme: { text: ["2xs", "3xs", "4xs", "5xs", "fact", "menu", "row", "effort", "title"], radius: ["row", "card", "panel"] } },
});

export function cn(...inputs: CxOptions) {
  return twMerge(cx(inputs));
}

export const isMacPlatform = (platform: string) => /mac|iphone|ipad|ipod/i.test(platform);
export const isWindowsPlatform = (platform: string) => /^win(dows)?/i.test(platform);
