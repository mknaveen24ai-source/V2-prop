export interface TransparencyReportEntity {
  readonly id: string;
  readonly periodStart: Date;
  readonly periodEnd: Date;
  readonly totalPayoutsAmount: string;
  readonly totalPassedChallenges: number;
  readonly totalActiveTraders: number;
  readonly publishedAt: Date;
}
