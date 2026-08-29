export interface ScheduledTask {
  readonly name: string;
  readonly cronExpression: string;
  readonly handler: () => Promise<void>;
}

export class CronScheduler {
  private readonly tasks: ScheduledTask[] = [];

  public schedule(task: ScheduledTask): void {
    this.tasks.push(task);
  }

  public getScheduledTasks(): readonly ScheduledTask[] {
    return this.tasks;
  }
}
