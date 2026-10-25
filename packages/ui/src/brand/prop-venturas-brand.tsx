import { cn } from "../lib/utils.js";

export type PropVenturasBrandSize = "xs" | "sm" | "md" | "lg" | "xl" | "2xl";

interface PropVenturasBrandElementProps {
  readonly className?: string;
  readonly decorative?: boolean;
  readonly size?: PropVenturasBrandSize;
}

interface PropVenturasBrandProps extends PropVenturasBrandElementProps {
  readonly variant?: "mark" | "wordmark" | "lockup";
}

const markSizeClasses: Record<PropVenturasBrandSize, string> = {
  xs: "h-4",
  sm: "h-5",
  md: "h-6",
  lg: "h-8",
  xl: "h-10",
  "2xl": "h-12",
};

const wordmarkSizeClasses: Record<PropVenturasBrandSize, string> = {
  xs: "text-sm",
  sm: "text-lg",
  md: "text-[1.375rem]",
  lg: "text-[2rem]",
  xl: "text-[2.75rem]",
  "2xl": "text-[3.5rem]",
};

const taglineSizeClasses: Record<PropVenturasBrandSize, string> = {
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

export function PropVenturasMark({
  className,
  decorative = false,
  size = "md",
}: PropVenturasBrandElementProps) {
  return (
    <svg
      {...accessibilityProps(decorative, "Prop Venturas mark")}
      className={cn("w-auto shrink-0 text-foreground", markSizeClasses[size], className)}
      data-prop-venturas-brand="mark"
      focusable="false"
      height="40"
      viewBox="0 0 56 40"
      width="56"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        d="M3 4h13c8 0 12.5 4.2 12.5 11.5S24 27 16 27h-5v9H3V4Zm8 8v7h4.5c3 0 4.5-1.2 4.5-3.5S18.5 12 15.5 12H11Z"
        fill="currentColor"
      />
      <path d="M28 4h8l5 21 5-21h8L45 36h-8L28 4Z" fill="var(--brand)" />
    </svg>
  );
}

export function PropVenturasWordmark({
  className,
  decorative = false,
  size = "md",
}: PropVenturasBrandElementProps) {
  return (
    <span
      {...accessibilityProps(decorative, "Prop Venturas")}
      className={cn(
        "inline-flex items-baseline whitespace-nowrap font-sans font-black tracking-[-0.075em] text-foreground",
        wordmarkSizeClasses[size],
        "leading-none",
        className,
      )}
      data-prop-venturas-brand="wordmark"
    >
      <span aria-hidden="true">Prop&nbsp;</span>
      <span aria-hidden="true" className="text-brand">
        Venturas
      </span>
    </span>
  );
}

export function PropVenturasBrand({
  className = "",
  decorative = false,
  size = "md",
  variant = "wordmark",
}: PropVenturasBrandProps) {
  if (variant === "mark") {
    return <PropVenturasMark className={className} decorative={decorative} size={size} />;
  }

  if (variant === "wordmark") {
    return <PropVenturasWordmark className={className} decorative={decorative} size={size} />;
  }

  return (
    <span
      {...accessibilityProps(decorative, "Prop Venturas — Fund Traders Further")}
      className={cn("inline-flex flex-col items-start gap-1.5 text-foreground", className)}
      data-prop-venturas-brand="lockup"
    >
      <PropVenturasWordmark decorative size={size} />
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
