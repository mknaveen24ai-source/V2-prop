import type { RiskEventDto } from "@propfirm/contracts";

export interface IViolationHandler {
  handleViolation(event: RiskEventDto): Promise<void>;
}

export class ViolationHandler implements IViolationHandler {
  public async handleViolation(_event: RiskEventDto): Promise<void> {}
}
