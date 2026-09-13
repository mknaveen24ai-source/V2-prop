import type { HTMLAttributes } from "react";
import { cn } from "@propfirm/ui/lib/utils";

export function ContentContainer({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("mx-auto w-full max-w-[90rem] px-4 sm:px-6 lg:px-8", className)}
      {...props}
    />
  );
}
