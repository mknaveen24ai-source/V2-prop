import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { MONOGRAM_CUT, MONOGRAM_PATH, MONOGRAM_VIEW_BOX } from "../brand/wordmark-glyphs.js";

/** Total life of the loader in milliseconds. Must match `--pv-loader-ms` in landing.css. */
export const BRAND_LOADER_DURATION_MS = 1300;

/**
 * Recommended `TradingHero` `revealDelayMs` when a BrandLoader runs first. The loader is fully
 * opaque until about 76% of its life (~990 ms) and then fades, so starting the blur-in at 750 ms
 * means the headline is already part-way revealed when the overlay clears, instead of the page
 * sitting empty for a full second. Use 0 when the loader is skipped (reduced motion, `once`).
 */
export const BRAND_LOADER_REVEAL_DELAY_MS = 750;

/** sessionStorage key set once the loader has played in this browser session. */
export const BRAND_LOADER_SESSION_KEY = "pv-brand-loader-shown";

export interface BrandLoaderProps {
  readonly className?: string;
  /**
   * Called at most once, on finish or skip, once the loader has been removed from the
   * DOM. The latest callback is used; changing it between renders never restarts the loader.
   */
  readonly onDone?: () => void;
  /**
   * `"session"` (default): play once per browser session, so client-side route changes and
   * remounts do not replay it. `false`: play on every mount. The flag is only read and written
   * inside an effect (never during render), so SSR output is unaffected; the overlay is part of
   * the server markup and is removed before first paint when it is skipped.
   */
  readonly once?: "session" | false;
}

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function alreadyPlayedThisSession(): boolean {
  try {
    return window.sessionStorage.getItem(BRAND_LOADER_SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

function markPlayedThisSession(): void {
  try {
    window.sessionStorage.setItem(BRAND_LOADER_SESSION_KEY, "1");
  } catch {
    // Storage can be blocked (private mode, disabled cookies); the loader then just replays.
  }
}

/**
 * Branded first-paint loader: the P monogram fades in, the horizon cut sweeps across in Signal
 * orange, then the overlay fades out. The whole sequence is CSS (at most 1.3 s) so it also
 * finishes without JavaScript; the effect only removes the node afterwards. The overlay is
 * aria-hidden, never receives pointer events and sits on top of content that is already rendered
 * underneath, so SSR/SEO output and focus order are unaffected. Under prefers-reduced-motion, or
 * when it already played this session (see `once`), it is removed before first paint.
 * Pair with `revealDelayMs={BRAND_LOADER_REVEAL_DELAY_MS}` on the hero while it plays.
 */
export function BrandLoader({ className, onDone, once = "session" }: BrandLoaderProps) {
  const [done, setDone] = useState(false);
  const maskId = `pv-loader-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const onDoneRef = useRef(onDone);
  const finishedRef = useRef(false);

  useIsomorphicLayoutEffect(() => {
    onDoneRef.current = onDone;
  });

  // Runs once on mount: a new `onDone`/`once` identity must never restart the timer.
  useIsomorphicLayoutEffect(() => {
    function finish() {
      if (finishedRef.current) {
        return;
      }
      finishedRef.current = true;
      if (once === "session") {
        markPlayedThisSession();
      }
      setDone(true);
      onDoneRef.current?.();
    }

    if (prefersReducedMotion() || (once === "session" && alreadyPlayedThisSession())) {
      finish();
      return undefined;
    }
    const timer = window.setTimeout(finish, BRAND_LOADER_DURATION_MS + 60);
    return () => {
      window.clearTimeout(timer);
    };
  }, []);

  if (done) {
    return null;
  }

  return (
    <div
      aria-hidden="true"
      className={className ? `pv-loader ${className}` : "pv-loader"}
      data-pv-loader=""
    >
      <svg
        className="pv-loader__mark"
        focusable="false"
        viewBox={MONOGRAM_VIEW_BOX}
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <mask
            height="120"
            id={maskId}
            maskUnits="userSpaceOnUse"
            width="120"
            x={MONOGRAM_CUT.x}
            y="-10"
          >
            <rect fill="#fff" height="120" width="120" x={MONOGRAM_CUT.x} y="-10" />
            <rect
              fill="#000"
              height={MONOGRAM_CUT.height}
              width={MONOGRAM_CUT.width}
              x={MONOGRAM_CUT.x}
              y={MONOGRAM_CUT.y}
            />
          </mask>
        </defs>
        <path className="pv-loader__body" d={MONOGRAM_PATH} mask={`url(#${maskId})`} />
        <rect
          className="pv-loader__sweep"
          height={MONOGRAM_CUT.height}
          width="93"
          x="-4"
          y={MONOGRAM_CUT.y}
        />
      </svg>
    </div>
  );
}
