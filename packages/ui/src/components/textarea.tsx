import type * as React from "react";
import { cn } from "../lib/utils.js";

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "min-h-28 w-full resize-y rounded-md border border-border-strong bg-input px-3 py-2.5 text-base leading-6 text-foreground outline-none transition-[color,background-color,border-color] duration-150 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger aria-invalid:ring-2 aria-invalid:ring-danger/30 sm:text-sm",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
