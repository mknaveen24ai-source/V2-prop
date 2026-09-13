import { Link } from "react-router-dom";
import { cn } from "@propfirm/ui/lib/utils";

interface BrandProps {
  readonly className?: string;
  readonly compact?: boolean;
}

export function Brand({ className, compact = false }: BrandProps) {
  return (
    <Link
      to="/"
      aria-label="PropFirm home"
      className={cn(
        "inline-flex min-h-11 items-center gap-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        className,
      )}
    >
      <span className="brand-mark" aria-hidden="true" />
      {compact ? null : (
        <span className="flex items-baseline gap-1.5 text-sm font-semibold tracking-[-0.02em]">
          PropFirm
          <span className="text-xs font-medium text-muted-foreground">V2</span>
        </span>
      )}
    </Link>
  );
}
