import type {
  CompetitionId,
  UserId,
  AccountId,
  ISODateString,
} from "@propfirm/shared";

export interface CompetitionDto {
  readonly id: CompetitionId;
  readonly title: string;
  readonly description: string;
  readonly prizePool: string;
  readonly startsAt: ISODateString;
  readonly endsAt: ISODateString;
  readonly status: "UPCOMING" | "ACTIVE" | "COMPLETED";
}

export interface CompetitionLeaderboardEntryDto {
  readonly rank: number;
  readonly userId: UserId;
  readonly accountId: AccountId;
  readonly returnPercentage: number;
  readonly equity: string;
}
