import { ArrowRight } from "lucide-react";
import { useId } from "react";
import type { CSSProperties, ReactNode } from "react";
import { PropVenturasMark, PropVenturasWordmark } from "../brand/prop-venturas-brand.js";
import type { LandingAction, LandingImage } from "./types.js";

export interface TradingHeroHeadline {
  /** Lines rendered in bone, each on its own row. */
  readonly lines: readonly string[];
  /** Final line rendered in Signal orange. */
  readonly accent: string;
}

export interface TradingHeroCard {
  /** Letter-spaced lines top-right of the card. Default: ["Trade like", "a king"]. */
  readonly tagline?: readonly string[];
  /** Horizontal dimension callout under the card. Default "53.98 MM". */
  readonly measureWidth?: string;
  /** Vertical dimension callout beside the card. Default "85.60 MM". */
  readonly measureHeight?: string;
}

export interface TradingHeroProps {
  /** Optional header (for example <LandingNav/>) laid across both columns. */
  readonly header?: ReactNode;
  readonly headline: TradingHeroHeadline;
  readonly description: ReactNode;
  readonly primaryAction: LandingAction;
  readonly secondaryAction?: LandingAction;
  /** Asset classes shown under the divider, for example ["Forex", "Gold", "Indices", "Crypto"]. */
  readonly ticker: readonly string[];
  /** Orange duotone towers photo (right panel). */
  readonly towers: LandingImage;
  /** Black and white king photo (floating card). */
  readonly king: LandingImage;
  readonly card?: TradingHeroCard;
  /**
   * Delay before the reveal starts, in ms. Use `BRAND_LOADER_REVEAL_DELAY_MS` (750) when a
   * BrandLoader runs first so the blur-in is already under way as the loader fades; 0 otherwise
   * (reduced motion, or the loader was skipped for this session).
   */
  readonly revealDelayMs?: number;
  readonly className?: string;
}

const DEFAULT_TAGLINE = ["Trade like", "a king"] as const;

function imageProps(image: LandingImage, fallbackAlt = "") {
  return {
    alt: image.alt ?? fallbackAlt,
    decoding: "async" as const,
    src: image.src,
    ...(image.srcSet ? { srcSet: image.srcSet } : {}),
    ...(image.sizes ? { sizes: image.sizes } : {}),
    ...(image.width ? { width: image.width } : {}),
    ...(image.height ? { height: image.height } : {}),
    ...(image.objectPosition ? { style: { objectPosition: image.objectPosition } } : {}),
  };
}

function index(i: number): CSSProperties {
  return { "--pv-i": i } as CSSProperties;
}

/**
 * Split trading hero: Ink copy column (62%) and a Signal duotone photo panel (38%) with a
 * floating dimension-callout card. Presentational and SSR-safe (no window access); the reveal
 * is pure CSS (blur-in stagger, panel wipe, card rise) and is disabled under
 * prefers-reduced-motion. The towers image is the likely LCP element and is eager/high priority.
 */
export function TradingHero({
  card,
  className,
  description,
  header,
  headline,
  king,
  primaryAction,
  revealDelayMs = 0,
  secondaryAction,
  ticker,
  towers,
}: TradingHeroProps) {
  const headingId = `pv-hero-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const tagline = card?.tagline ?? DEFAULT_TAGLINE;
  const style = { "--pv-reveal-delay": `${revealDelayMs}ms` } as CSSProperties;

  return (
    <section
      aria-labelledby={headingId}
      className={className ? `pv-hero ${className}` : "pv-hero"}
      style={style}
    >
      {header ? <div className="pv-hero__header">{header}</div> : null}

      <div className="pv-hero__copy">
        <div className="pv-hero__body">
          <h1 className="pv-hero__headline" id={headingId}>
            {headline.lines.map((line, i) => (
              <span className="pv-hero__line pv-reveal" key={line} style={index(i)}>
                {line}{" "}
              </span>
            ))}
            <span
              className="pv-hero__line pv-hero__line--accent pv-reveal"
              style={index(headline.lines.length)}
            >
              {headline.accent}
            </span>
          </h1>
          <div className="pv-hero__description pv-reveal" style={index(headline.lines.length + 1)}>
            {description}
          </div>
          <div className="pv-hero__actions pv-reveal" style={index(headline.lines.length + 2)}>
            {primaryAction.render({
              className: "pv-cta pv-cta--primary",
              children: (
                <>
                  <span className="pv-cta__label">{primaryAction.label}</span>
                  <span aria-hidden="true" className="pv-cta__chip">
                    <ArrowRight className="pv-cta__arrow" strokeWidth={2} />
                  </span>
                </>
              ),
            })}
            {secondaryAction
              ? secondaryAction.render({
                  className: "pv-cta pv-cta--link",
                  children: secondaryAction.label,
                })
              : null}
          </div>
        </div>
        <ul
          aria-label="Markets"
          className="pv-hero__ticker pv-reveal"
          style={index(headline.lines.length + 3)}
        >
          {ticker.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </div>

      <div className="pv-hero__panel">
        <img
          {...imageProps(towers)}
          className="pv-hero__towers"
          fetchPriority="high"
          loading="eager"
        />
        <div className="pv-hero__stage">
          <div aria-hidden="true" className="pv-measure">
            <span className="pv-measure__corner pv-measure__corner--tl" />
            <span className="pv-measure__corner pv-measure__corner--tr" />
            <span className="pv-measure__corner pv-measure__corner--bl" />
            <span className="pv-measure__corner pv-measure__corner--br" />
            <span className="pv-measure__line pv-measure__line--v">
              <span className="pv-measure__label">{card?.measureHeight ?? "85.60 MM"}</span>
            </span>
            <span className="pv-measure__line pv-measure__line--h">
              <span className="pv-measure__label">{card?.measureWidth ?? "53.98 MM"}</span>
            </span>
          </div>
          <figure className="pv-card" aria-label="Prop Venturas — trade like a king">
            <div className="pv-card__top">
              <PropVenturasMark className="pv-card__mark" decorative size="sm" />
              <p className="pv-card__tagline">
                {tagline.map((line) => (
                  <span key={line}>{line}</span>
                ))}
              </p>
            </div>
            <div className="pv-card__figure">
              <img
                {...imageProps(king)}
                className="pv-card__king"
                loading="eager"
                sizes={king.sizes ?? "(min-width: 960px) 20vw, 60vw"}
              />
            </div>
            <PropVenturasWordmark className="pv-card__wordmark" decorative size="xs" />
          </figure>
        </div>
      </div>
    </section>
  );
}
