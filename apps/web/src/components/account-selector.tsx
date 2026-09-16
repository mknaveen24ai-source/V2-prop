import { ChevronDownIcon } from "lucide-react";
import type { ChangeEvent } from "react";
import type { TraderChallengeSummary } from "../lib/trader-api";

function modelLabel(model: TraderChallengeSummary["model"]): string {
  if (model === "ONE_STEP") return "One-step";
  if (model === "TWO_STEP") return "Two-step";
  return "Three-step";
}

function contextLabel(challenge: TraderChallengeSummary): string {
  return challenge.displayId ?? `${modelLabel(challenge.model)} · Phase ${challenge.currentPhase}`;
}

interface AccountSelectorProps {
  readonly challenges: readonly TraderChallengeSummary[];
  readonly selectedChallengeId: string;
  readonly onSelect: (challengeId: string) => void;
}

export function AccountSelector({
  challenges,
  selectedChallengeId,
  onSelect,
}: AccountSelectorProps) {
  const selected = challenges.find((challenge) => challenge.id === selectedChallengeId);
  if (selected === undefined) return null;

  if (challenges.length === 1) {
    return (
      <div
        aria-label="Current account context"
        className="flex min-w-0 items-center gap-3 rounded-md border border-border bg-background-secondary px-3 py-2"
      >
        <span className="hidden text-caption font-medium text-muted-foreground sm:inline">
          Account context
        </span>
        <bdi
          className="max-w-56 truncate text-sm font-semibold text-foreground"
          title={contextLabel(selected)}
        >
          {contextLabel(selected)}
        </bdi>
      </div>
    );
  }

  function handleChange(event: ChangeEvent<HTMLSelectElement>): void {
    onSelect(event.currentTarget.value);
  }

  return (
    <label className="flex min-w-0 items-center gap-3">
      <span className="hidden text-caption font-medium text-muted-foreground md:inline">
        Account context
      </span>
      <span className="relative block min-w-0">
        <select
          aria-label="Account context"
          value={selectedChallengeId}
          onChange={handleChange}
          className="h-11 w-full max-w-72 appearance-none truncate rounded-md border border-border-strong bg-input py-2 pl-3 pr-10 text-base font-semibold text-foreground outline-none transition-[border-color] duration-150 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring sm:min-w-56 sm:text-sm"
        >
          {challenges.map((challenge) => (
            <option key={challenge.id} value={challenge.id}>
              {contextLabel(challenge)}
            </option>
          ))}
        </select>
        <ChevronDownIcon
          aria-hidden="true"
          className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
        />
      </span>
    </label>
  );
}
