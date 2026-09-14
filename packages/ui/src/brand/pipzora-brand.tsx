import { cn } from "../lib/utils.js";

export type PipzoraBrandSize = "xs" | "sm" | "md" | "lg" | "xl" | "2xl";

interface PipzoraBrandElementProps {
  readonly className?: string;
  readonly decorative?: boolean;
  readonly size?: PipzoraBrandSize;
}

interface PipzoraBrandProps extends PipzoraBrandElementProps {
  readonly variant?: "mark" | "wordmark" | "lockup";
}

const markSizeClasses: Record<PipzoraBrandSize, string> = {
  xs: "h-4",
  sm: "h-5",
  md: "h-6",
  lg: "h-8",
  xl: "h-10",
  "2xl": "h-12",
};

const wordmarkSizeClasses: Record<PipzoraBrandSize, string> = {
  xs: "text-sm",
  sm: "text-lg",
  md: "text-[1.375rem]",
  lg: "text-[2rem]",
  xl: "text-[2.75rem]",
  "2xl": "text-[3.5rem]",
};

const taglineSizeClasses: Record<PipzoraBrandSize, string> = {
  xs: "text-[0.4375rem]",
  sm: "text-[0.5rem]",
  md: "text-[0.5625rem]",
  lg: "text-[0.625rem]",
  xl: "text-[0.6875rem]",
  "2xl": "text-xs",
};

function accessibilityProps(decorative: boolean, label: string) {
  return decorative
    ? ({ "aria-hidden": true } as const)
    : ({ "aria-label": label, role: "img" } as const);
}

export function PipzoraMark({
  className,
  decorative = false,
  size = "md",
}: PipzoraBrandElementProps) {
  return (
    <svg
      {...accessibilityProps(decorative, "PIPZORA mark")}
      className={cn("w-auto shrink-0 text-foreground", markSizeClasses[size], className)}
      data-pipzora-brand="mark"
      focusable="false"
      height="40"
      viewBox="0 0 48 40"
      width="48"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        d="M3 4h14.5C26 4 31 8.2 31 15.5S26 27 17.5 27H12v9H3V4Zm9 8v7h5c3.2 0 5-1.2 5-3.5S20.2 12 17 12h-5Z"
        fill="currentColor"
      />
      <path d="M24 4h21v8L34 28h11v8H23v-8l11-16H24V4Z" fill="var(--brand)" />
    </svg>
  );
}

export function PipzoraWordmark({
  className,
  decorative = false,
  size = "md",
}: PipzoraBrandElementProps) {
  return (
    <span
      {...accessibilityProps(decorative, "PIPZORA")}
      className={cn(
        "inline-flex items-baseline whitespace-nowrap font-sans font-black tracking-[-0.075em] text-foreground",
        wordmarkSizeClasses[size],
        "leading-none",
        className,
      )}
      data-pipzora-brand="wordmark"
    >
      <span aria-hidden="true">PIP</span>
      <span aria-hidden="true" className="text-brand">
        Z
      </span>
      <span aria-hidden="true">ORA</span>
    </span>
  );
}

export function PipzoraBrand({
  className = "",
  decorative = false,
  size = "md",
  variant = "wordmark",
}: PipzoraBrandProps) {
  if (variant === "mark") {
    return <PipzoraMark className={className} decorative={decorative} size={size} />;
  }

  if (variant === "wordmark") {
    return <PipzoraWordmark className={className} decorative={decorative} size={size} />;
  }

  return (
    <span
      {...accessibilityProps(decorative, "PIPZORA — Fund Traders Further")}
      className={cn("inline-flex flex-col items-start gap-1.5 text-foreground", className)}
      data-pipzora-brand="lockup"
    >
      <PipzoraWordmark decorative size={size} />
      <span
        aria-hidden="true"
        className={cn(
          "whitespace-nowrap font-sans font-bold uppercase tracking-[0.24em] text-foreground-secondary",
          taglineSizeClasses[size],
          "leading-none",
        )}
      >
        FUND TRADERS FURTHER
      </span>
    </span>
  );
}
