import { useId } from "react";
import { cn } from "../lib/utils.js";
import {
  MONOGRAM_ASPECT,
  MONOGRAM_CUT,
  MONOGRAM_PATH,
  MONOGRAM_VIEW_BOX,
  WORDMARK_ASPECT,
  WORDMARK_CUT,
  WORDMARK_GLYPHS,
  WORDMARK_S,
  WORDMARK_VIEW_BOX,
} from "./wordmark-glyphs.js";

export type PropVenturasBrandSize = "xs" | "sm" | "md" | "lg" | "xl" | "2xl";
export type PropVenturasMarkTone = "foreground" | "signal";

interface PropVenturasBrandElementProps {
  readonly className?: string;
  readonly decorative?: boolean;
  readonly size?: PropVenturasBrandSize;
}

interface PropVenturasMarkProps extends PropVenturasBrandElementProps {
  /** `foreground` (default) paints with currentColor; `signal` paints the brand Signal orange. */
  readonly tone?: PropVenturasMarkTone;
}

interface PropVenturasWordmarkProps extends PropVenturasBrandElementProps {
  /**
   * Force the compact master (no horizon cut) regardless of size. The cut is otherwise used from
   * `lg` (24 px cap height) upward, but apps that scale the wordmark with CSS (for example a
   * larger `size` on desktop that is shrunk by a container query) can end up rendering the cut
   * version below 24 px cap height. Below 640px viewports, use `size="md"` or `compact`.
   */
  readonly compact?: boolean;
}

interface PropVenturasBrandProps extends PropVenturasMarkProps {
  readonly variant?: "mark" | "wordmark" | "lockup";
  /** Wordmark and lockup only: force the compact (no-cut) master. See `PropVenturasWordmark`. */
  readonly compact?: boolean;
}

/** Monogram heights in rem. */
const markHeightRem: Record<PropVenturasBrandSize, number> = {
  xs: 1,
  sm: 1.25,
  md: 1.5,
  lg: 2,
  xl: 2.5,
  "2xl": 3,
};

/**
 * Wordmark SVG heights in rem. The viewBox is 115 units tall for a 100-unit cap height, so the
 * cap height is svgHeight / 1.15. The brand kit allows the horizon cut from 24 px cap height
 * (lg and up); below that the compact master (no cut) is used.
 */
const wordmarkHeightRem: Record<PropVenturasBrandSize, number> = {
  xs: 0.875,
  sm: 1.125,
  md: 1.375,
  lg: 2.125,
  xl: 2.75,
  "2xl": 3.5,
};

const CUT_MIN_CAP_PX = 24;

function usesHorizonCut(size: PropVenturasBrandSize): boolean {
  return (wordmarkHeightRem[size] * 16) / 1.15 >= CUT_MIN_CAP_PX;
}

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

/** useId output contains colons, which are awkward inside url(#...) references. */
function useMaskId(prefix: string): string {
  return `${prefix}-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
}

export function PropVenturasMark({
  className,
  decorative = false,
  size = "md",
  tone = "foreground",
}: PropVenturasMarkProps) {
  const maskId = useMaskId("pv-mark");
  const heightRem = markHeightRem[size];
  return (
    <svg
      {...accessibilityProps(decorative, "Prop Venturas mark")}
      className={cn("shrink-0", tone === "foreground" && "text-foreground", className)}
      data-prop-venturas-brand="mark"
      focusable="false"
      height={heightRem * 16}
      style={{ height: `${heightRem}rem`, width: "auto" }}
      viewBox={MONOGRAM_VIEW_BOX}
      width={Math.round(heightRem * 16 * MONOGRAM_ASPECT)}
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <mask
          height="120"
          id={maskId}
          maskUnits="userSpaceOnUse"
          width="120"
          x={MONOGRAM_CUT.x}
          y={-10}
        >
          <rect fill="#fff" height="120" width="120" x={MONOGRAM_CUT.x} y={-10} />
          <rect
            fill="#000"
            height={MONOGRAM_CUT.height}
            width={MONOGRAM_CUT.width}
            x={MONOGRAM_CUT.x}
            y={MONOGRAM_CUT.y}
          />
        </mask>
      </defs>
      <path
        d={MONOGRAM_PATH}
        fill={tone === "signal" ? "var(--pv-signal, #FF4D1A)" : "currentColor"}
        mask={`url(#${maskId})`}
      />
    </svg>
  );
}

export function PropVenturasWordmark({
  className,
  compact = false,
  decorative = false,
  size = "md",
}: PropVenturasWordmarkProps) {
  const maskId = useMaskId("pv-word");
  const heightRem = wordmarkHeightRem[size];
  const cut = !compact && usesHorizonCut(size);
  const glyphs = (
    <>
      {WORDMARK_GLYPHS.map((glyph) => (
        <path
          d={cut ? glyph.d : (glyph.compactD ?? glyph.d)}
          fill="currentColor"
          key={glyph.x}
          transform={`translate(${glyph.x} 0)`}
        />
      ))}
      <path
        d={WORDMARK_S.d}
        fill="none"
        stroke="currentColor"
        strokeWidth={WORDMARK_S.strokeWidth}
        transform={`translate(${WORDMARK_S.x} 0)`}
      />
    </>
  );
  return (
    <span
      {...accessibilityProps(decorative, "Prop Venturas")}
      className={cn("inline-flex items-center whitespace-nowrap text-foreground", className)}
      data-prop-venturas-brand="wordmark"
    >
      {/* Brand name as text for search/readers of the DOM; the visible letters are vector paths. */}
      <span className="sr-only">Prop Venturas</span>
      <svg
        aria-hidden="true"
        focusable="false"
        height={heightRem * 16}
        style={{ height: `${heightRem}rem`, width: "auto" }}
        viewBox={WORDMARK_VIEW_BOX}
        width={Math.round(heightRem * 16 * WORDMARK_ASPECT)}
        xmlns="http://www.w3.org/2000/svg"
      >
        {cut ? (
          <>
            <defs>
              <mask
                height="115"
                id={maskId}
                maskUnits="userSpaceOnUse"
                width={WORDMARK_CUT.width}
                x={WORDMARK_CUT.x}
                y="-7.5"
              >
                <rect
                  fill="#fff"
                  height="115"
                  width={WORDMARK_CUT.width}
                  x={WORDMARK_CUT.x}
                  y="-7.5"
                />
                <rect
                  fill="#000"
                  height={WORDMARK_CUT.height}
                  width={WORDMARK_CUT.width}
                  x={WORDMARK_CUT.x}
                  y={WORDMARK_CUT.y}
                />
              </mask>
            </defs>
            <g mask={`url(#${maskId})`}>{glyphs}</g>
          </>
        ) : (
          <g>{glyphs}</g>
        )}
      </svg>
    </span>
  );
}

export function PropVenturasBrand({
  className = "",
  compact = false,
  decorative = false,
  size = "md",
  tone = "foreground",
  variant = "wordmark",
}: PropVenturasBrandProps) {
  if (variant === "mark") {
    return (
      <PropVenturasMark className={className} decorative={decorative} size={size} tone={tone} />
    );
  }

  if (variant === "wordmark") {
    return (
      <PropVenturasWordmark
        className={className}
        compact={compact}
        decorative={decorative}
        size={size}
      />
    );
  }

  return (
    <span
      {...accessibilityProps(decorative, "Prop Venturas — Fund Traders Further")}
      className={cn("inline-flex flex-col items-start gap-1.5 text-foreground", className)}
      data-prop-venturas-brand="lockup"
    >
      <PropVenturasWordmark compact={compact} decorative size={size} />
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
