import { Link } from "react-router-dom";
import { PipzoraBrand, type PipzoraBrandSize } from "@propfirm/ui/brand";
import { cn } from "@propfirm/ui/lib/utils";

interface BrandProps {
  readonly className?: string;
  readonly size?: PipzoraBrandSize;
  readonly variant?: "mark" | "wordmark" | "lockup";
}

export function Brand({ className, size = "sm", variant = "wordmark" }: BrandProps) {
  return (
    <Link
      to="/"
      aria-label="PIPZORA home"
      className={cn(
        "inline-flex min-h-11 min-w-11 items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        className,
      )}
    >
      <PipzoraBrand decorative size={size} variant={variant} />
    </Link>
  );
}
