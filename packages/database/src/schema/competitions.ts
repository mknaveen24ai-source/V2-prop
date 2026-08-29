import type { CompetitionId } from "@propfirm/shared";

export interface CompetitionEntity {
  readonly id: CompetitionId;
  readonly title: string;
  readonly description: string;
  readonly prizePool: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly status: string;
  readonly createdAt: Date;
}
