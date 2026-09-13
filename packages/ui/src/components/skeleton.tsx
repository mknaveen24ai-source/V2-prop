import type * as React from "react";
import { cn } from "../lib/utils.js";

function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      aria-hidden="true"
      data-slot="skeleton"
      className={cn("rounded-md bg-accent", className)}
      {...props}
    />
  );
}

export { Skeleton };
