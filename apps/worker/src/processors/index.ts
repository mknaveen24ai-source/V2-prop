export interface JobContext<TData> {
  readonly jobId: string;
  readonly data: TData;
  readonly attempts: number;
}

export interface IJobProcessor<TData, TResult> {
  process(job: JobContext<TData>): Promise<TResult>;
}

export class ChallengeEvaluationProcessor implements IJobProcessor<
  { accountId: string },
  boolean
> {
  public async process(
    _job: JobContext<{ accountId: string }>,
  ): Promise<boolean> {
    return true;
  }
}

export class RiskReconciliationProcessor implements IJobProcessor<
  { checkAll: boolean },
  boolean
> {
  public async process(
    _job: JobContext<{ checkAll: boolean }>,
  ): Promise<boolean> {
    return true;
  }
}

export class NotificationProcessor implements IJobProcessor<
  { recipientId: string; template: string },
  boolean
> {
  public async process(
    _job: JobContext<{ recipientId: string; template: string }>,
  ): Promise<boolean> {
    return true;
  }
}
