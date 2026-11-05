export interface ChallengeListInput {
  readonly userId: string;
  readonly status?: string;
  readonly model?: string;
  readonly phase?: number;
  readonly from?: Date;
  readonly to?: Date;
  readonly displayId?: string;
}

export interface ChallengeReadPort {
  list(input: ChallengeListInput): Promise<readonly Readonly<Record<string, unknown>>[]>;
  detail(userId: string, challengeId: string): Promise<Readonly<Record<string, unknown>>>;
  phases(
    userId: string,
    challengeId: string,
  ): Promise<readonly Readonly<Record<string, unknown>>[]>;
  phase(userId: string, phaseId: string): Promise<Readonly<Record<string, unknown>>>;
  progress(userId: string, phaseId: string): Promise<Readonly<Record<string, unknown>>>;
}

export class ChallengeReadUseCases {
  constructor(private readonly reads: ChallengeReadPort) {}

  list(input: ChallengeListInput) {
    return this.reads.list(input);
  }

  detail(userId: string, challengeId: string) {
    return this.reads.detail(userId, challengeId);
  }

  phases(userId: string, challengeId: string) {
    return this.reads.phases(userId, challengeId);
  }

  phase(userId: string, phaseId: string) {
    return this.reads.phase(userId, phaseId);
  }

  progress(userId: string, phaseId: string) {
    return this.reads.progress(userId, phaseId);
  }
}
