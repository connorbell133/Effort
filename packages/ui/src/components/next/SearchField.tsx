// The one search field: a raised well with the strong field line, which only it and the composer carry.
import { cn } from "../../lib/utils";
import { Icon } from "./Icon";

export function SearchField({ className, placeholder = "Search", ...props }: Omit<React.ComponentProps<"input">, "type">) {
  return (
    <label
      className={cn(
        "flex h-8 items-center gap-(--space-gap) rounded-card bg-raised px-2.5 inset-ring inset-ring-field-line has-focus-visible:inset-ring-2 has-focus-visible:inset-ring-text",
        className,
      )}
    >
      <Icon name="search" className="text-mark" />
      <input
        type="search"
        placeholder={placeholder}
        aria-label={props["aria-label"] ?? placeholder}
        className="min-w-0 flex-1 bg-transparent text-menu leading-4.5 text-text outline-none placeholder:text-quiet [&::-webkit-search-cancel-button]:appearance-none"
        {...props}
      />
    </label>
  );
}
