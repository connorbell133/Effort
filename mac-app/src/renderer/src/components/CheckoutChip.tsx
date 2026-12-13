// A block's checkout, as a chip: the checkout's folder name, its branch, and whether the block is the writer there or a
// helper (outlined, as on the checkout map). Nothing for a block outside any checkout.
import { FolderGit2Icon } from "lucide-react";

import type { Block, Checkout } from "../../../../../engine/node/src/shared/effort";
import { blockChip } from "../../../../../engine/node/src/shared/checkoutMap";
import { cn } from "~/lib/utils";

export function CheckoutChip({ block, checkouts, className }: { block: Block; checkouts?: Checkout[]; className?: string }) {
  const chip = blockChip(block, checkouts);
  if (!chip) return null;
  const words = [chip.name, chip.branch, chip.role].filter(Boolean).join(" · ");
  return (
    <span
      title={`${chip.path}${chip.branch ? ` on ${chip.branch}` : ""}${chip.role ? `, ${chip.role}` : ""}`}
      aria-label={`Checkout ${words}`}
      data-checkout-chip
      className={cn(
        "inline-flex min-w-0 max-w-full shrink items-center gap-1 rounded-sm px-1 text-xs text-muted-foreground",
        chip.role === "helper" ? "border border-dashed border-border" : "bg-muted/60",
        className,
      )}
    >
      <FolderGit2Icon aria-hidden className="size-3 shrink-0" />
      <span className="truncate font-mono">{chip.name}</span>
      {chip.branch && chip.branch !== chip.name ? <span className="truncate opacity-80">{chip.branch}</span> : null}
      {chip.role ? <span className="shrink-0">{chip.role}</span> : null}
    </span>
  );
}
