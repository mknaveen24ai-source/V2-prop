import { CheckIcon, TargetIcon } from "lucide-react";
import { formatDecimalForDisplay } from "../lib/decimal-display";

export function ChallengeTargetGauge({
  currentNetProfit,
  requiredNetProfit,
  reached,
}: {
  readonly currentNetProfit: string;
  readonly requiredNetProfit: string;
  readonly reached: boolean;
}) {
  // Decimal-to-number conversion is confined to decorative SVG coordinates.
  // All account amounts and rule status remain the original server values.
  const current = Number(currentNetProfit);
  const required = Number(requiredNetProfit);
  const ratio =
    Number.isFinite(current) && Number.isFinite(required) && required > 0
      ? Math.max(0, Math.min(1, current / required))
      : null;
  const Icon = reached ? CheckIcon : TargetIcon;

  return (
    <figure className="flex min-w-0 flex-col items-center justify-center gap-3 rounded-xl bg-accent/40 p-5">
      <div className="relative flex size-40 items-center justify-center">
        <svg
          viewBox="0 0 160 160"
          aria-hidden="true"
          className="absolute inset-0 size-full -rotate-90"
        >
          <circle cx="80" cy="80" r="65" fill="none" stroke="var(--border)" strokeWidth="9" />
          {ratio === null ? null : (
            <circle
              cx="80"
              cy="80"
              r="65"
              fill="none"
              stroke="var(--brand)"
              strokeWidth="9"
              strokeLinecap="round"
              pathLength="100"
              strokeDasharray={`${ratio * 100} 100`}
            />
          )}
        </svg>
        <div className="flex max-w-28 flex-col items-center gap-2 text-center">
          <Icon aria-hidden="true" className="size-6 text-primary" />
          <span className="text-sm font-semibold">
            {reached ? "Target reached" : "In progress"}
          </span>
        </div>
      </div>
      <figcaption className="text-center">
        <span className="block text-caption text-muted-foreground">Realized profit / target</span>
        <span className="numeric mt-1 block text-sm font-semibold">
          {formatDecimalForDisplay(currentNetProfit)} / {formatDecimalForDisplay(requiredNetProfit)}
        </span>
      </figcaption>
    </figure>
  );
}
